'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { LoaderCircle, Play } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { lectorMode } from '@/lib/api-base';
import { getAllSettings, setSetting } from '@/lib/data-layer';
import { LANGUAGES } from '@/lib/languages';
import {
  getPodcasts,
  PODCAST_ENGINE_LABELS,
  PODCAST_ENGINES,
  testPodcastEngine,
  type EngineStatus,
  type PodcastEngineId,
  type PodcastExplainBelow,
  type PodcastMode,
} from '@/lib/podcast';
import type { LanguageCode } from '@/types/language';
import { useActiveLanguage, useEnabledLanguages } from '@/utils/hooks';

/** Mirrors DEFAULT_GOOGLE_PERSONA and DEFAULT_SLOW_TEMPO in api/src/lib/podcast/settings.ts. */
const DEFAULT_PERSONA = 'Aoede';
const DEFAULT_TEMPO = 0.75;
/** Mirrors DEFAULT_PHRASE_WORDS and PODCAST_MIN/MAX_PHRASE_WORDS on the server. */
const DEFAULT_PHRASE_WORDS = 4;
const MIN_PHRASE_WORDS = 2;
const MAX_PHRASE_WORDS = 8;

const EXPLAIN_OPTIONS: Array<{ value: PodcastExplainBelow; label: string }> = [
  { value: 'level1', label: 'Only new words' },
  { value: 'level3', label: 'New words and words at learning level 1 or 2' },
  { value: 'known', label: 'Every word not marked known' },
];

const MODE_OPTIONS: Array<{ value: PodcastMode; label: string; description: string }> = [
  {
    value: 'original',
    label: 'Original mode',
    description:
      'Each sentence is read slowly and explained in English. Each paragraph ends with a normal-speed reading and its English translation.',
  },
  {
    value: 'simple',
    label: 'Simple mode',
    description:
      'Each sentence is read slowly, then in English, then again at normal speed. Nothing is explained.',
  },
  {
    value: 'phrase',
    label: 'Phrase mode',
    description:
      'Each sentence is read a few words at a time: each phrase slowly, then in English, then again at normal speed.',
  },
];

const ENGINE_SETUP: Record<PodcastEngineId, string> = {
  google:
    'Uses GOOGLE_CLOUD_API_KEY, the key read-aloud uses. Chirp 3 HD voices sound the most natural; a language without one falls back to its standard voice.',
  local:
    'An OpenAI-compatible speech server, for example chatterbox-tts-api on your own GPU. Set PODCAST_TTS_URL, PODCAST_TTS_VOICE (the target-language voice) and PODCAST_TTS_ENGLISH_VOICE on the server. In either name, {lang} becomes the book’s language code.',
  elevenlabs:
    'Set ELEVENLABS_API_KEY on the server. ELEVENLABS_MODEL picks the model; the default is eleven_multilingual_v2.',
};

const inputClass =
  'w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:border-ring focus:ring-1 focus:ring-ring focus:outline-none';

const first = (value: number | readonly number[]) => (Array.isArray(value) ? value[0] : value);

function voiceMap(value: unknown): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  );
}

async function playSamples(samples: Array<{ contentType: string; audioContent: string }>) {
  for (const sample of samples) {
    const audio = new Audio(`data:${sample.contentType};base64,${sample.audioContent}`);
    await new Promise<void>((resolve) => {
      audio.onended = () => resolve();
      audio.onerror = () => resolve();
      void audio.play().catch(() => resolve());
    });
  }
}

export default function PodcastSettings() {
  const [engines, setEngines] = useState<Record<PodcastEngineId, EngineStatus> | null>(null);
  const [engine, setEngine] = useState<PodcastEngineId | null>(null);
  const [persona, setPersona] = useState(DEFAULT_PERSONA);
  const [elevenVoices, setElevenVoices] = useState<Record<string, string>>({});
  const activeLang = useActiveLanguage();
  const enabledLanguages = useEnabledLanguages();
  const languages = useMemo<LanguageCode[]>(
    () =>
      enabledLanguages.includes(activeLang.code)
        ? enabledLanguages
        : [activeLang.code, ...enabledLanguages],
    [enabledLanguages, activeLang.code],
  );
  const [tempo, setTempo] = useState(DEFAULT_TEMPO);
  const [explainBelow, setExplainBelow] = useState<PodcastExplainBelow>('level3');
  const [mode, setMode] = useState<PodcastMode>('original');
  const [phraseWords, setPhraseWords] = useState(DEFAULT_PHRASE_WORDS);
  const phraseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [recap, setRecap] = useState(false);
  const [testing, setTesting] = useState<PodcastEngineId | null>(null);
  const tempoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const load = async () => {
      const [settings, overview] = await Promise.all([
        getAllSettings().catch(() => ({}) as Record<string, unknown>),
        getPodcasts().catch(() => null),
      ]);
      if (overview) {
        setEngines(overview.engines);
        setEngine(overview.defaultEngine);
      }
      if (typeof settings.podcastGoogleVoice === 'string') setPersona(settings.podcastGoogleVoice);
      setElevenVoices(voiceMap(settings.podcastElevenVoices));
      if (typeof settings.podcastSlowTempo === 'number') setTempo(settings.podcastSlowTempo);
      if (MODE_OPTIONS.some((option) => option.value === settings.podcastMode)) {
        setMode(settings.podcastMode as PodcastMode);
      }
      setRecap(settings.podcastRecap === true);
      if (typeof settings.podcastPhraseWords === 'number') {
        setPhraseWords(settings.podcastPhraseWords);
      }
      if (
        settings.podcastExplainBelow === 'level1' ||
        settings.podcastExplainBelow === 'level3' ||
        settings.podcastExplainBelow === 'known'
      ) {
        setExplainBelow(settings.podcastExplainBelow);
      }
    };
    void load();
  }, []);

  const save = (key: string, value: unknown) => {
    setSetting(key, value).catch((error) =>
      toast.error(error instanceof Error ? error.message : 'Failed to save setting'),
    );
  };

  const chooseEngine = (next: PodcastEngineId) => {
    setEngine(next);
    save('podcastEngine', next);
  };

  const saveElevenVoices = async () => {
    const trimmed = Object.fromEntries(
      Object.entries(elevenVoices)
        .map(([code, id]) => [code, id.trim()])
        .filter(([, id]) => id),
    );
    try {
      await setSetting('podcastElevenVoices', trimmed);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to save setting');
      return;
    }
    const overview = await getPodcasts().catch(() => null);
    if (overview) {
      setEngines(overview.engines);
      setEngine((current) => current ?? overview.defaultEngine);
    }
  };

  const test = async (id: PodcastEngineId) => {
    setTesting(id);
    try {
      await playSamples(await testPodcastEngine(id));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The voice test failed');
    } finally {
      setTesting(null);
    }
  };

  return (
    <section className="panel space-y-5 p-6" data-testid="podcast-settings">
      <div>
        <h2 className="text-lg font-semibold text-foreground">Podcast</h2>
        <p className="text-sm text-muted-foreground">
          How the Podcast tab reads chapters to you. The script uses the AI provider above.
        </p>
      </div>

      <div>
        <p id="podcast-mode-label" className="mb-2 text-sm font-medium text-foreground">
          Episode style
        </p>
        <div
          role="radiogroup"
          aria-labelledby="podcast-mode-label"
          className="inline-flex gap-0.5 rounded-lg bg-muted p-0.5"
        >
          {MODE_OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={mode === option.value}
              onClick={() => {
                setMode(option.value);
                save('podcastMode', option.value);
              }}
              data-testid={`podcast-mode-${option.value}`}
              className={`rounded-md px-3 py-1.5 text-sm font-medium transition-colors ${
                mode === option.value
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {option.label}
            </button>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted-foreground" data-testid="podcast-mode-description">
          {MODE_OPTIONS.find((option) => option.value === mode)?.description} Applies to new
          episodes.
        </p>
      </div>

      {mode !== 'original' && (
        <div className="flex items-start justify-between gap-4">
          <div>
            <label htmlFor="podcast-recap" className="text-sm font-medium text-foreground">
              Read each paragraph whole at the end
            </label>
            <p className="text-xs text-muted-foreground">
              After the last sentence of a paragraph, the whole paragraph is read at normal speed,
              then its English translation.
              {mode === 'simple' && ' A paragraph of one sentence is not read again.'} Changes apply
              to new paragraphs.
            </p>
          </div>
          <Switch
            id="podcast-recap"
            checked={recap}
            onCheckedChange={(checked) => {
              setRecap(checked);
              save('podcastRecap', checked);
            }}
            data-testid="podcast-recap"
          />
        </div>
      )}

      <div className="space-y-3">
        <p className="text-sm font-medium text-foreground">Voice engine</p>
        {PODCAST_ENGINES.filter((id) => lectorMode() === 'selfhost' || id === 'google').map(
          (id) => {
            const status = engines?.[id];
            return (
              <div
                key={id}
                className="rounded-xl border border-border p-3"
                data-testid={`podcast-settings-${id}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-sm font-medium text-foreground">
                    <input
                      type="radio"
                      name="podcast-engine"
                      checked={engine === id}
                      disabled={!status?.configured}
                      onChange={() => chooseEngine(id)}
                      data-testid={`podcast-settings-engine-${id}`}
                    />
                    {PODCAST_ENGINE_LABELS[id]}
                  </label>
                  <div className="flex items-center gap-2">
                    <span
                      className="text-xs text-muted-foreground"
                      data-testid={`podcast-settings-status-${id}`}
                    >
                      {status ? (status.configured ? 'Ready' : status.reason) : 'Checking…'}
                    </span>
                    {status?.configured && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => void test(id)}
                        disabled={testing !== null}
                        data-testid={`podcast-settings-test-${id}`}
                      >
                        {testing === id ? <LoaderCircle className="animate-spin" /> : <Play />}
                        Test voice
                      </Button>
                    )}
                  </div>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">{ENGINE_SETUP[id]}</p>
                {id === 'google' && (
                  <div className="mt-3">
                    <label
                      htmlFor="podcast-google-voice"
                      className="mb-1 block text-xs font-medium text-foreground"
                    >
                      Chirp 3 HD voice
                    </label>
                    <input
                      id="podcast-google-voice"
                      type="text"
                      value={persona}
                      maxLength={20}
                      onChange={(e) => setPersona(e.target.value)}
                      onBlur={() => save('podcastGoogleVoice', persona.trim())}
                      placeholder="Leave empty for the standard voices"
                      className={inputClass}
                      data-testid="podcast-google-voice"
                    />
                    <p className="mt-1 text-xs text-muted-foreground">
                      A voice name such as Aoede, Charon, Kore or Puck. The same voice reads English
                      and the target language.
                    </p>
                  </div>
                )}
                {id === 'elevenlabs' && (
                  <div className="mt-3 space-y-2" data-testid="podcast-eleven-voices">
                    <p className="text-xs font-medium text-foreground">Voice ID per language</p>
                    {languages.map((code) => (
                      <div key={code} className="flex items-center gap-2">
                        <label
                          htmlFor={`podcast-eleven-voice-${code}`}
                          className="w-28 shrink-0 text-xs text-foreground"
                        >
                          {LANGUAGES[code]?.name ?? code}
                        </label>
                        <input
                          id={`podcast-eleven-voice-${code}`}
                          type="text"
                          value={elevenVoices[code] ?? ''}
                          maxLength={32}
                          onChange={(e) =>
                            setElevenVoices((current) => ({ ...current, [code]: e.target.value }))
                          }
                          onBlur={() => void saveElevenVoices()}
                          placeholder="ELEVENLABS_VOICE_ID"
                          className={inputClass}
                          data-testid={`podcast-eleven-voice-${code}`}
                        />
                      </div>
                    ))}
                    <p className="text-xs text-muted-foreground">
                      Copy a voice ID from your ElevenLabs voice library. The voice reads English
                      and the language. An empty field uses ELEVENLABS_VOICE_ID from the server.
                    </p>
                  </div>
                )}
              </div>
            );
          },
        )}
      </div>

      <div>
        <div className="flex items-baseline justify-between">
          <label id="podcast-tempo-label" className="text-sm font-medium text-foreground">
            Slow reading speed
          </label>
          <span className="text-sm text-muted-foreground" data-testid="podcast-tempo-value">
            {Math.round(tempo * 100)}%
          </span>
        </div>
        <p className="mb-3 text-xs text-muted-foreground">
          How fast each {mode === 'phrase' ? 'phrase' : 'sentence'} is read the first time.{' '}
          {mode !== 'original'
            ? 'The second reading is at normal speed.'
            : 'The paragraph at the end is read at normal speed.'}{' '}
          Changes apply to new paragraphs.
        </p>
        <Slider
          value={[tempo]}
          min={0.5}
          max={1}
          step={0.05}
          aria-labelledby="podcast-tempo-label"
          data-testid="podcast-tempo-slider"
          onValueChange={(value) => {
            const next = Math.round(first(value) * 100) / 100;
            setTempo(next);
            if (tempoTimer.current) clearTimeout(tempoTimer.current);
            tempoTimer.current = setTimeout(() => save('podcastSlowTempo', next), 400);
          }}
        />
      </div>

      {mode === 'phrase' && (
        <div>
          <div className="flex items-baseline justify-between">
            <label id="podcast-phrase-words-label" className="text-sm font-medium text-foreground">
              Words per phrase
            </label>
            <span
              className="text-sm text-muted-foreground"
              data-testid="podcast-phrase-words-value"
            >
              about {phraseWords}
            </span>
          </div>
          <p className="mb-3 text-xs text-muted-foreground">
            The AI cuts each sentence at natural breaks, so a phrase can have a word or two more or
            fewer. Changes apply to new paragraphs.
          </p>
          <Slider
            value={[phraseWords]}
            min={MIN_PHRASE_WORDS}
            max={MAX_PHRASE_WORDS}
            step={1}
            aria-labelledby="podcast-phrase-words-label"
            data-testid="podcast-phrase-words-slider"
            onValueChange={(value) => {
              const next = Math.round(first(value));
              setPhraseWords(next);
              if (phraseTimer.current) clearTimeout(phraseTimer.current);
              phraseTimer.current = setTimeout(() => save('podcastPhraseWords', next), 400);
            }}
          />
        </div>
      )}

      {mode === 'original' && (
        <div>
          <label
            htmlFor="podcast-explain"
            className="mb-1 block text-sm font-medium text-foreground"
          >
            Words to explain
          </label>
          <select
            id="podcast-explain"
            value={explainBelow}
            onChange={(e) => {
              const next = e.target.value as PodcastExplainBelow;
              setExplainBelow(next);
              save('podcastExplainBelow', next);
            }}
            className={inputClass}
            data-testid="podcast-explain"
          >
            {EXPLAIN_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-muted-foreground">
            The narrator explains a word once per episode. Ignored words are never explained.
          </p>
        </div>
      )}
    </section>
  );
}
