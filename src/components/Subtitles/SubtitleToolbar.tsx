'use client';

import { Captions, Languages, ListVideo, Loader2, Maximize, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { SubtitlePrefs, TranscriptTranslationState } from './hooks';
import { TRANSCRIPT_LANGUAGE_LABELS, TRANSCRIPT_LANGUAGES } from './utils';

interface SubtitleToolbarProps {
  prefs: SubtitlePrefs;
  translation: TranscriptTranslationState;
  /** Shows the in-player caption toggles. Off for audio, which has no picture. */
  playerToggles?: boolean;
  onFullscreen?: () => void;
  className?: string;
}

function toggleClass(on: boolean) {
  return cn('font-semibold', on ? 'bg-muted text-foreground' : 'text-muted-foreground/70');
}

export default function SubtitleToolbar({
  prefs,
  translation,
  playerToggles = false,
  onFullscreen,
  className,
}: SubtitleToolbarProps) {
  const { translating, error, remaining, translations, retry } = translation;
  const done = translations.filter((line) => line !== null).length;

  return (
    <div
      className={cn('flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs', className)}
      data-testid="subtitle-toolbar"
    >
      {playerToggles && (
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="xs"
            onClick={() => prefs.setShowOriginal(!prefs.showOriginal)}
            aria-pressed={prefs.showOriginal}
            title="Subtitles in the lesson language"
            data-testid="subtitle-toggle-original"
            className={toggleClass(prefs.showOriginal)}
          >
            <Captions />
            CC
          </Button>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => prefs.setShowEnglish(!prefs.showEnglish)}
            aria-pressed={prefs.showEnglish}
            title="AI-translated English subtitles"
            data-testid="subtitle-toggle-english"
            className={toggleClass(prefs.showEnglish)}
          >
            <Languages />
            EN
          </Button>
          {onFullscreen && (
            <Button
              variant="ghost"
              size="icon-xs"
              onClick={onFullscreen}
              title="Fullscreen with subtitles"
              aria-label="Fullscreen with subtitles"
              data-testid="subtitle-fullscreen"
              className="text-muted-foreground"
            >
              <Maximize />
            </Button>
          )}
        </div>
      )}

      <div
        className="flex items-center gap-0.5 rounded-lg bg-muted p-0.5"
        role="group"
        aria-label="Transcript language"
      >
        {TRANSCRIPT_LANGUAGES.map((language) => (
          <button
            key={language}
            type="button"
            onClick={() => prefs.setTranscriptLanguage(language)}
            aria-pressed={prefs.transcriptLanguage === language}
            data-testid={`transcript-language-${language}`}
            className={cn(
              'rounded-md px-2.5 py-1 font-medium transition-colors',
              prefs.transcriptLanguage === language
                ? 'bg-background text-foreground shadow-sm'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {TRANSCRIPT_LANGUAGE_LABELS[language]}
          </button>
        ))}
      </div>

      <Button
        variant="ghost"
        size="xs"
        onClick={() => prefs.setFollowPlayback(!prefs.followPlayback)}
        aria-pressed={prefs.followPlayback}
        title="Scroll the transcript along with playback"
        data-testid="transcript-follow"
        className={toggleClass(prefs.followPlayback)}
      >
        <ListVideo />
        Follow
      </Button>

      {translating && (
        <span
          className="flex items-center gap-1 text-muted-foreground"
          data-testid="translation-progress"
        >
          <Loader2 className="h-3 w-3 animate-spin" />
          Translating {done} / {done + remaining}
        </span>
      )}
      {!translating && error && (
        <span
          className="flex items-center gap-1.5 text-destructive"
          data-testid="translation-error"
        >
          {error}
          <Button variant="ghost" size="xs" onClick={retry} data-testid="translation-retry">
            <RotateCw />
            Retry
          </Button>
        </span>
      )}
    </div>
  );
}
