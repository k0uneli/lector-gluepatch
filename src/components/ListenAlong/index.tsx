'use client';

// Listen-along player for audio-backed lessons (#185): the lesson's audio +
// its timestamped transcript segments, with the reader's word-state coloring
// (shared <WordCell>). Two sub-modes over one transport:
//
// - Continuous (default): flowing playback with scrub/seek; the spoken
//   sentence highlights as the audio plays.
// - Shadow: the stepped drill of #39 over the real recording — one sentence
//   plays and auto-pauses so the learner repeats it aloud (honour system),
//   with Repeat / Prev / Next / speed. #39's Split step needs word-level
//   timepoints and ships later.
//
// Tapping any word auto-pauses and opens the translation drawer via the same
// onWordClick contract MarkdownReader uses, so vocab actions work identically.

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ArrowLeft,
  BookOpenText,
  FastForward,
  Pause,
  Play,
  Repeat2,
  Rewind,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import type { AudioTranscriptSegment, Lesson, WordState } from '@/types';
import {
  foldWord,
  getLanguageConfig,
  isValidLanguageCode,
  splitNarration,
  tokenize,
  type LanguageConfig,
} from '@/lib/languages';
import { useActiveLanguage } from '@/utils/hooks';
import {
  computePhraseHighlightSet,
  readableRangeText,
  snapToWordBoundaries,
  splitWords,
} from '@/components/MarkdownReader/utils';
import { usePhraseTouchSelection } from '@/components/MarkdownReader/usePhraseTouchSelection';
import WordCell from '@/components/WordCell';
import AddLineToAnki, { type TranscriptLine } from '@/components/AddLineToAnki';
import type { WordSource } from '@/components/MarkdownReader/types';
import SubtitleToolbar from '@/components/Subtitles/SubtitleToolbar';
import { useSubtitlePrefs, useTranscriptTranslations } from '@/components/Subtitles/hooks';
import { createAudioUnitPlayer, type UnitPlayer } from './drill-player';
import {
  activeSegmentIndex,
  contextSegment,
  formatClock,
  isNarration,
  nextPlaybackRate,
  stepToLessonLine,
} from './utils';

const SKIP_SECONDS = 5;
const NO_PHRASE: string[] = [];
const NO_PHRASE_SET = new Set<number>();

/** Narration text stays plain; its «» spans are lesson-language words. */
function narrationParts(text: string, pack: LanguageConfig): ReturnType<typeof splitWords> {
  return splitNarration(text).flatMap((part) =>
    part.target ? splitWords(part.text, pack) : [{ text: part.text, isWord: false }],
  );
}

export interface ListenAlongProps {
  lesson: Lesson;
  segments: AudioTranscriptSegment[];
  audioUrl: string;
  knownWordsMap: Map<string, WordState>;
  wordPanelOpen?: boolean;
  onWordClick: (word: string, sentence: string, source?: WordSource) => void;
  /** Back to reading mode. */
  onExit: () => void;
  /** When set, each line gets a hover button that sends it to Anki. */
  onAddLine?: (line: TranscriptLine) => Promise<void>;
  /** Shown under the header, e.g. a podcast's generation progress. */
  banner?: ReactNode;
}

type PlayerMode = 'continuous' | 'shadow';

interface ActiveListenWord {
  segmentIdx: number;
  wordIndex: number;
}

export default function ListenAlong({
  lesson,
  segments,
  audioUrl,
  knownWordsMap,
  wordPanelOpen = false,
  onWordClick,
  onExit,
  onAddLine,
  banner,
}: ListenAlongProps) {
  const activeLang = useActiveLanguage();
  // Tokenize by the LESSON's language, same rule as MarkdownReader.
  const pack =
    lesson.language && isValidLanguageCode(lesson.language)
      ? getLanguageConfig(lesson.language)
      : activeLang;

  const subtitlePrefs = useSubtitlePrefs();
  const translation = useTranscriptTranslations(
    lesson.id,
    segments.length,
    subtitlePrefs.transcriptLanguage !== 'original',
  );

  const audioRef = useRef<HTMLAudioElement>(null);
  const unitPlayerRef = useRef<UnitPlayer | null>(null);
  const segmentRefs = useRef<Map<number, HTMLElement>>(new Map());
  const scrollContainerRef = useRef<HTMLDivElement>(null);

  const [mode, setMode] = useState<PlayerMode>('continuous');
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);
  // A podcast that gains paragraphs reloads its audio under a new URL; these
  // carry the playhead and play state across that reload.
  const currentMsRef = useRef(0);
  const isPlayingRef = useRef(false);
  const loadedUrlRef = useRef(audioUrl);
  const resumeRef = useRef<{ ms: number; playing: boolean } | null>(null);
  useLayoutEffect(() => {
    if (loadedUrlRef.current === audioUrl) return;
    loadedUrlRef.current = audioUrl;
    resumeRef.current = { ms: currentMsRef.current, playing: isPlayingRef.current };
  }, [audioUrl]);
  const [rate, setRate] = useState(1);
  const [activeWord, setActiveWord] = useState<ActiveListenWord | null>(null);
  // Shadow's own pointer: which sentence the drill is on. Continuous derives
  // the highlight from the playhead instead.
  const [shadowIdx, setShadowIdx] = useState(0);

  const durationMs =
    lesson.audioDurationMs ?? (segments.length ? segments[segments.length - 1].endMs : 0);
  const playheadIdx = useMemo(() => activeSegmentIndex(segments, currentMs), [segments, currentMs]);
  const activeIdx = mode === 'shadow' ? shadowIdx : playheadIdx;

  const unitPlayer = useCallback((): UnitPlayer | null => {
    if (!audioRef.current) return null;
    if (!unitPlayerRef.current) unitPlayerRef.current = createAudioUnitPlayer(audioRef.current);
    return unitPlayerRef.current;
  }, []);

  useEffect(() => () => unitPlayerRef.current?.dispose(), []);

  // Slowing down must time-stretch, not drop pitch.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.preservesPitch = true;
    audio.playbackRate = rate;
  }, [rate]);

  // Word ring highlight follows the drawer: cleared whenever it's closed,
  // like the reader. Derived, not an effect — no cascading render.
  const effectiveActiveWord = wordPanelOpen ? activeWord : null;
  const [highlightedPhrase, setHighlightedPhrase] = useState<string[]>([]);
  const effectivePhrase = wordPanelOpen ? highlightedPhrase : NO_PHRASE;
  // A mouse drag ends with a click on the row, which must not seek playback.
  const suppressRowClickRef = useRef(false);

  // Keep the active sentence in view while playing — but never while the
  // learner is mid-lookup (#433): tapping a word pauses playback, and that
  // isPlaying flip must not drag the view back under the drawer. Shadow has
  // the same wrinkle without the drawer: it pauses at every unit boundary,
  // and a bare playing→paused flip (word tap, unit end) re-centered too, so
  // shadow only scrolls when the drill actually moves or playback starts.
  const lastCenteredIdx = useRef(-1);
  useEffect(() => {
    const prevIdx = lastCenteredIdx.current;
    lastCenteredIdx.current = activeIdx;
    if (!subtitlePrefs.followPlayback || wordPanelOpen || activeIdx < 0) return;
    if (!isPlaying && (mode === 'continuous' || prevIdx === activeIdx)) return;
    segmentRefs.current.get(activeIdx)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [activeIdx, isPlaying, mode, wordPanelOpen, subtitlePrefs.followPlayback]);

  const playSegment = useCallback(
    (idx: number) => {
      const segment = segments[idx];
      if (!segment) return;
      unitPlayer()?.playUnit(segment.startMs, segment.endMs);
    },
    [segments, unitPlayer],
  );

  const handlePlayPause = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (isPlaying) {
      // Pausing manually also cancels a shadow unit's boundary poll.
      unitPlayer()?.stop();
      return;
    }
    if (mode === 'shadow') {
      playSegment(shadowIdx);
      return;
    }
    void audio.play().catch(() => {});
  }, [isPlaying, mode, playSegment, shadowIdx, unitPlayer]);

  const stepSentence = useCallback(
    (direction: -1 | 1) => {
      if (mode === 'shadow') {
        const next = stepToLessonLine(segments, shadowIdx, direction, pack.code);
        setShadowIdx(next);
        playSegment(next);
        return;
      }
      const audio = audioRef.current;
      if (!audio) return;
      const target = Math.min(segments.length - 1, Math.max(0, playheadIdx + direction));
      const segment = segments[target];
      if (segment) audio.currentTime = segment.startMs / 1000;
    },
    [mode, pack.code, playheadIdx, playSegment, segments, shadowIdx],
  );

  const skipSeconds = useCallback((delta: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = Math.max(0, audio.currentTime + delta);
  }, []);

  const handleModeChange = useCallback(
    (next: PlayerMode) => {
      if (next === mode) return;
      unitPlayer()?.stop();
      if (next === 'shadow') {
        // Start the drill at the sentence the listener is on.
        const start = Math.max(0, playheadIdx);
        setShadowIdx(
          segments[start] && isNarration(segments[start], pack.code)
            ? stepToLessonLine(segments, start, 1, pack.code)
            : start,
        );
      }
      setMode(next);
    },
    [mode, pack.code, playheadIdx, segments, unitPlayer],
  );

  const handleWordTap = useCallback(
    (
      segment: AudioTranscriptSegment,
      wordIndex: number,
      text: string,
      context: AudioTranscriptSegment,
    ) => {
      // Interacting with a word always pauses — the whole point is to stop and
      // look it up without losing the playhead.
      unitPlayer()?.stop();
      // A keep-in-view glide launched at a segment boundary can still be
      // animating; a same-position programmatic scroll aborts it (#433), so
      // the view freezes where the learner tapped instead of sailing on.
      const scroller = scrollContainerRef.current;
      if (scroller) scroller.scrollTo({ top: scroller.scrollTop, behavior: 'auto' });
      setHighlightedPhrase(NO_PHRASE);
      setActiveWord({ segmentIdx: segment.idx, wordIndex });
      onWordClick(text, context.text, {
        sourceUrl: '',
        startMs: context.startMs,
        endMs: context.endMs,
      });
    },
    [onWordClick, unitPlayer],
  );

  const phraseWords = useCallback(
    (text: string): string[] =>
      tokenize(text, pack)
        .filter((token) => token.isWord)
        .map((token) => foldWord(token.text, pack)),
    [pack],
  );

  const lookUpPhrase = useCallback(
    (text: string, element: HTMLElement | null) => {
      const words = phraseWords(text);
      const row = element?.closest<HTMLElement>('[data-segment-idx]');
      const rowIndex = row ? Number(row.dataset.segmentIdx) : -1;
      const segment = rowIndex >= 0 ? contextSegment(segments, rowIndex, pack.code) : undefined;
      if (words.length < 2 || !segment) return;
      window.getSelection()?.removeAllRanges();
      suppressRowClickRef.current = true;
      unitPlayer()?.stop();
      const scroller = scrollContainerRef.current;
      if (scroller) scroller.scrollTo({ top: scroller.scrollTop, behavior: 'auto' });
      setActiveWord(null);
      setHighlightedPhrase(words);
      onWordClick(text, segment.text, {
        sourceUrl: '',
        startMs: segment.startMs,
        endMs: segment.endMs,
      });
    },
    [onWordClick, pack.code, phraseWords, segments, unitPlayer],
  );

  const handleMouseUp = useCallback(() => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return;
    const raw = selection.toString().trim();
    if (!raw || phraseWords(raw).length < 2) return;
    const snapped = snapToWordBoundaries(selection, pack);
    if (snapped) lookUpPhrase(snapped, selection.anchorNode?.parentElement ?? null);
  }, [lookUpPhrase, phraseWords, pack]);

  const handleTouchPhrase = useCallback(
    (first: HTMLElement, last: HTMLElement) => {
      const range = document.createRange();
      range.setStartBefore(first);
      range.setEndAfter(last);
      lookUpPhrase(readableRangeText(range).trim(), first);
    },
    [lookUpPhrase],
  );

  usePhraseTouchSelection(scrollContainerRef, handleTouchPhrase);

  const handleSeek = (valueMs: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = valueMs / 1000;
    setCurrentMs(valueMs);
  };

  const transportButton =
    'flex h-11 w-11 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-40';

  return (
    <div className="flex h-full flex-col bg-card" data-testid="listen-along">
      {/* Header */}
      <header className="flex items-center justify-between border-b border-border px-4 py-2">
        <button
          onClick={onExit}
          data-testid="listen-along-exit"
          className="flex items-center gap-2 rounded-lg px-3 py-2 text-muted-foreground transition-colors hover:bg-accent"
        >
          <ArrowLeft className="h-5 w-5" />
          <span className="hidden sm:inline">Back</span>
        </button>
        <h1 className="mx-2 flex-1 truncate text-center text-sm font-medium text-foreground sm:text-lg">
          {lesson.title}
        </h1>
        <button
          onClick={onExit}
          title="Read as text"
          aria-label="Read as text"
          className="rounded-lg p-2 text-muted-foreground transition-colors hover:bg-accent"
        >
          <BookOpenText className="h-5 w-5" />
        </button>
      </header>
      {banner}
      <div className="border-b border-border px-4 py-2">
        <SubtitleToolbar
          prefs={subtitlePrefs}
          translation={translation}
          className="mx-auto max-w-[38em]"
        />
      </div>

      {/* Segments */}
      <div ref={scrollContainerRef} className="flex-1 overflow-auto">
        <div
          className="mx-auto max-w-[38em] px-4 py-8 sm:px-8"
          style={{ fontFamily: 'var(--font-literata), Georgia, serif' }}
          onMouseDown={() => {
            suppressRowClickRef.current = false;
          }}
          onMouseUp={handleMouseUp}
        >
          {segments.map((segment, idx) => {
            const isActive = idx === activeIdx;
            const narration = isNarration(segment, pack.code);
            const parts = narration
              ? narrationParts(segment.text, pack)
              : splitWords(segment.text, pack);
            const context = narration ? contextSegment(segments, idx, pack.code) : segment;
            const english = narration ? null : (translation.translations[idx] ?? null);
            const englishOnly = subtitlePrefs.transcriptLanguage === 'english' && english !== null;
            const englishBelow = subtitlePrefs.transcriptLanguage === 'both' && english !== null;
            const phraseSet =
              effectivePhrase.length > 0
                ? computePhraseHighlightSet(
                    parts.filter((p) => p.isWord).map((p) => foldWord(p.text, pack)),
                    effectivePhrase,
                    pack,
                  )
                : NO_PHRASE_SET;
            let wordIndex = -1;
            return (
              <div key={segment.idx} className="group flex items-start gap-1">
                <p
                  ref={(el) => {
                    if (el) segmentRefs.current.set(idx, el);
                    else segmentRefs.current.delete(idx);
                  }}
                  data-testid="listen-segment"
                  data-segment-idx={idx}
                  data-active-segment={isActive || undefined}
                  data-narration={narration || undefined}
                  onClick={(event) => {
                    if (suppressRowClickRef.current) {
                      suppressRowClickRef.current = false;
                      return;
                    }
                    // Row tap (not on a word) jumps playback to this sentence.
                    if ((event.target as HTMLElement).closest('[data-testid="reader-word"]'))
                      return;
                    if (mode === 'shadow') {
                      setShadowIdx(idx);
                      playSegment(idx);
                    } else {
                      handleSeek(segment.startMs);
                    }
                  }}
                  className={`my-1 flex-1 cursor-pointer rounded-xl px-3 py-2 transition-colors ${
                    narration
                      ? 'text-base leading-relaxed text-muted-foreground sm:text-lg'
                      : 'text-lg leading-[1.9] sm:text-xl'
                  } ${
                    isActive
                      ? 'bg-[color-mix(in_srgb,var(--clay)_12%,transparent)]'
                      : 'hover:bg-accent/50'
                  }`}
                >
                  {englishOnly && (
                    <span lang="en" dir="ltr" data-testid="transcript-translation">
                      {english}
                    </span>
                  )}
                  {!englishOnly &&
                    parts.map((part, partIndex) => {
                      if (!part.isWord) return <span key={partIndex}>{part.text}</span>;
                      wordIndex += 1;
                      return (
                        <WordCell
                          key={partIndex}
                          text={part.text}
                          state={knownWordsMap.get(foldWord(part.text, pack))}
                          isActive={
                            effectiveActiveWord?.segmentIdx === segment.idx &&
                            effectiveActiveWord.wordIndex === partIndex
                          }
                          isPhraseHighlighted={phraseSet.has(wordIndex)}
                          onActivate={(text) => handleWordTap(segment, partIndex, text, context)}
                        />
                      );
                    })}
                  {englishBelow && (
                    <span
                      lang="en"
                      dir="ltr"
                      data-testid="transcript-translation"
                      className="mt-0.5 block text-[0.8em] leading-normal text-muted-foreground select-none"
                    >
                      {english}
                    </span>
                  )}
                </p>
                {onAddLine && !narration && (
                  <div className="my-1 pt-2">
                    <AddLineToAnki
                      line={{
                        text: segment.text,
                        startMs: segment.startMs,
                        endMs: segment.endMs,
                        context: segments
                          .slice(Math.max(0, idx - 1), idx + 2)
                          .map((s) => s.text)
                          .join(' '),
                      }}
                      onAdd={onAddLine}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Transport */}
      <div className="border-t border-border bg-card px-4 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
        <div className="mx-auto max-w-[38em]">
          {/* Mode toggle + progress */}
          <div className="flex items-center justify-between gap-2 py-1">
            <div className="flex rounded-lg border border-border p-0.5 text-xs">
              {(['continuous', 'shadow'] as const).map((m) => (
                <button
                  key={m}
                  onClick={() => handleModeChange(m)}
                  data-testid={`listen-mode-${m}`}
                  className={`rounded-md px-3 py-1.5 font-medium capitalize transition-colors ${
                    mode === m
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
            <div className="text-xs text-muted-foreground" data-testid="listen-progress">
              {mode === 'shadow'
                ? `Sentence ${Math.min(shadowIdx + 1, segments.length)} of ${segments.length}`
                : `${formatClock(currentMs)} / ${formatClock(durationMs)}`}
            </div>
          </div>

          {/* Scrubber (continuous only) */}
          {mode === 'continuous' && (
            <input
              type="range"
              min={0}
              max={Math.max(durationMs, 1)}
              value={Math.min(currentMs, durationMs)}
              onChange={(event) => handleSeek(Number(event.target.value))}
              aria-label="Seek"
              data-testid="listen-scrubber"
              className="w-full accent-[var(--clay)]"
            />
          )}

          {/* Controls */}
          <div className="flex items-center justify-center gap-1 sm:gap-2">
            <button
              onClick={() => setRate(nextPlaybackRate(rate))}
              title="Playback speed"
              data-testid="listen-speed"
              className="flex h-11 min-w-11 items-center justify-center rounded-lg px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              {rate}×
            </button>
            <button
              onClick={() => stepSentence(-1)}
              title="Previous sentence"
              aria-label="Previous sentence"
              data-testid="listen-prev-sentence"
              className={transportButton}
            >
              <SkipBack className="h-5 w-5" />
            </button>
            {mode === 'continuous' && (
              <button
                onClick={() => skipSeconds(-SKIP_SECONDS)}
                title={`Back ${SKIP_SECONDS} seconds`}
                aria-label={`Back ${SKIP_SECONDS} seconds`}
                className={transportButton}
              >
                <Rewind className="h-5 w-5" />
              </button>
            )}
            <button
              onClick={handlePlayPause}
              title={isPlaying ? 'Pause' : 'Play'}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              data-testid="listen-play-pause"
              className="flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground transition-colors hover:bg-primary/90"
            >
              {isPlaying ? <Pause className="h-6 w-6" /> : <Play className="ml-0.5 h-6 w-6" />}
            </button>
            {mode === 'continuous' ? (
              <button
                onClick={() => skipSeconds(SKIP_SECONDS)}
                title={`Forward ${SKIP_SECONDS} seconds`}
                aria-label={`Forward ${SKIP_SECONDS} seconds`}
                className={transportButton}
              >
                <FastForward className="h-5 w-5" />
              </button>
            ) : (
              <button
                onClick={() => playSegment(shadowIdx)}
                title="Repeat sentence"
                aria-label="Repeat sentence"
                data-testid="listen-repeat"
                className={transportButton}
              >
                <Repeat2 className="h-5 w-5" />
              </button>
            )}
            <button
              onClick={() => stepSentence(1)}
              title="Next sentence"
              aria-label="Next sentence"
              data-testid="listen-next-sentence"
              className={transportButton}
            >
              <SkipForward className="h-5 w-5" />
            </button>
          </div>
        </div>
      </div>

      <audio
        ref={audioRef}
        src={audioUrl}
        preload="metadata"
        onPlay={() => {
          isPlayingRef.current = true;
          setIsPlaying(true);
        }}
        onPause={() => {
          isPlayingRef.current = false;
          setIsPlaying(false);
        }}
        onLoadedMetadata={(event) => {
          const audio = event.currentTarget;
          // Loading a new source resets the rate to the default.
          audio.preservesPitch = true;
          audio.playbackRate = rate;
          const resume = resumeRef.current;
          if (!resume) return;
          resumeRef.current = null;
          audio.currentTime = resume.ms / 1000;
          if (resume.playing) void audio.play().catch(() => setIsPlaying(false));
        }}
        onTimeUpdate={(event) => {
          const ms = Math.round(event.currentTarget.currentTime * 1000);
          currentMsRef.current = ms;
          setCurrentMs(ms);
        }}
        data-testid="listen-audio"
      />
    </div>
  );
}
