/**
 * Single source of truth for the settings-table key policy (#233).
 *
 * SENSITIVE_KEYS are credentials: the settings GET routes mask them as `true`,
 * and the learning-data takeout (`GET /api/data`) omits them entirely. The
 * REDACTION_SENTINEL remains part of restore compatibility for older backups
 * that represented a secret setting without carrying its live value.
 *
 * KNOWN_SETTING_KEYS is every key the app actually writes (settings UI, setup,
 * CLI, boot migrations in db.ts). Settings writes reject anything else — an
 * arbitrary key/value store whose values feed fetch targets and Bearer headers
 * is a footgun otherwise.
 *
 * URL_SETTING_KEYS must parse as http(s): their values become request targets
 * that receive stored credentials (llm/index.ts sends openaiApiKey as a
 * `Authorization: Bearer` header to openaiUrl), so a poisoned URL exfiltrates
 * the key on the next LLM call.
 */
import { isValidLanguageCode, LANGUAGES } from './languages';

export const SENSITIVE_KEYS = new Set([
  'anthropicApiKey',
  'claudeOauthToken',
  'lmstudioApiKey',
  'openaiApiKey',
  'sttApiKey',
]);

export const REDACTION_SENTINEL = '__REDACTED__';
export const MAX_SETTING_VALUE_BYTES = 64 * 1024;

/**
 * Per-key value ceilings for keys whose shape bounds them far below
 * MAX_SETTING_VALUE_BYTES. The free-tier restore witness
 * (lib/free-takeout-budget.ts) charges the envelope one ceiling per known key,
 * so a key that can only ever hold a few bytes must say so.
 */
/** ElevenLabs voice IDs are 20 characters. */
const MAX_ELEVEN_VOICE_ID_LENGTH = 32;
export const MAX_ELEVEN_VOICES = 8;
export const PODCAST_MIN_PHRASE_WORDS = 2;
export const PODCAST_MAX_PHRASE_WORDS = 8;

const SETTING_VALUE_BYTE_LIMITS: Record<string, number> = {
  // A list of registry codes with no repeats, so the whole registry is the most
  // it can hold.
  enabledLanguages: Buffer.byteLength(JSON.stringify(Object.keys(LANGUAGES)), 'utf8'),
  sttSource: Buffer.byteLength(JSON.stringify('custom'), 'utf8'),
  sttProtocol: Buffer.byteLength(JSON.stringify('realtime'), 'utf8'),
  // Well above real endpoints, model ids and bearer keys.
  sttUrl: 1024,
  sttModel: 256,
  sttApiKey: 2048,
  ankiNoteFormats: 6 * 1024,
  podcastEngine: Buffer.byteLength(JSON.stringify('elevenlabs'), 'utf8'),
  // Chirp 3 HD persona names are one short word.
  podcastGoogleVoice: 24,
  podcastElevenVoices: Buffer.byteLength(
    JSON.stringify(
      Object.fromEntries(
        Object.keys(LANGUAGES)
          .sort((a, b) => b.length - a.length)
          .slice(0, MAX_ELEVEN_VOICES)
          .map((code) => [code, 'x'.repeat(MAX_ELEVEN_VOICE_ID_LENGTH)]),
      ),
    ),
    'utf8',
  ),
  podcastSlowTempo: 8,
  podcastExplainBelow: Buffer.byteLength(JSON.stringify('level3'), 'utf8'),
  podcastMode: Buffer.byteLength(JSON.stringify('original'), 'utf8'),
  podcastPhraseWords: String(PODCAST_MAX_PHRASE_WORDS).length,
  podcastRecap: 'false'.length,
};

export function settingValueByteLimit(key: string): number {
  return SETTING_VALUE_BYTE_LIMITS[key] ?? MAX_SETTING_VALUE_BYTES;
}

export const URL_SETTING_KEYS = new Set([
  'openaiUrl',
  'ankiConnectUrl',
  'apfelUrl',
  'lmstudioUrl',
  'sttUrl',
]);

export const KNOWN_SETTING_KEYS = new Set([
  // Core
  'targetLanguage',
  'enabledLanguages',
  'timezone',
  // LLM provider config (Settings → AI, setup)
  'llmProvider',
  'openaiPreset',
  'openaiUrl',
  'openaiModel',
  'openaiApiKey',
  'anthropicApiKey',
  'claudeOauthToken',
  'anthropicAuthMode',
  // Anki
  'ankiConnectUrl',
  // Anki transport (#241): 'ankiconnect' (browser→AnkiConnect, the selfhost default),
  // 'server' (browser→POST /api/anki→ANKI_CONNECT_URL) or 'addon' (queue + Lector Sync addon).
  'ankiTransport',
  // Per-language note type + field mapping for AnkiConnect exports.
  'ankiNoteFormats',
  // Voice cloze speech recognition: 'asr' reuses the audio-import ASR env,
  // 'custom' reads the sttUrl/sttProtocol/sttModel/sttApiKey keys.
  'sttSource',
  'sttProtocol',
  'sttUrl',
  'sttModel',
  'sttApiKey',
  // Podcast preferences. Engine endpoints and keys come from the server env.
  'podcastEngine',
  'podcastGoogleVoice',
  // Language code → ElevenLabs voice ID; a missing language uses ELEVENLABS_VOICE_ID.
  'podcastElevenVoices',
  'podcastSlowTempo',
  'podcastExplainBelow',
  // 'original' explains each sentence; 'simple' reads it, its English, then it again;
  // 'phrase' does the same for each phrase of about podcastPhraseWords words.
  'podcastMode',
  'podcastPhraseWords',
  // Simple and phrase modes: also read each whole paragraph, then its English.
  'podcastRecap',
  // Legacy provider keys — no longer written by the UI, but db.ts boot
  // migrations still read them and older DBs/CLI flows may round-trip them.
  'ollamaModel',
  'apfelUrl',
  'apfelModel',
  'lmstudioUrl',
  'lmstudioModel',
  'lmstudioApiKey',
]);

/**
 * Validate one settings write. Returns an error message, or null when the
 * write is acceptable. An empty string is allowed for URL keys — it means
 * "unset the endpoint" (the settings UI writes '' to clear a field).
 */
const ANKI_TRANSPORTS = new Set(['ankiconnect', 'server', 'addon']);
const ANKI_CARD_KINDS = new Set(['word', 'sentence']);
// Mirrors AnkiFieldSource in src/lib/anki-formats.ts.
const ANKI_FIELD_SOURCES = new Set([
  'word',
  'sentence',
  'sentenceCloze',
  'definition',
  'definition2',
  'image',
  'audio',
  'sentenceAudio',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateAnkiNoteFormats(value: unknown): string | null {
  const invalid = 'ankiNoteFormats must map languages to word/sentence note formats';
  if (!isPlainObject(value)) return invalid;
  for (const [language, perLanguage] of Object.entries(value)) {
    if (!isValidLanguageCode(language) || !isPlainObject(perLanguage)) return invalid;
    for (const [kind, format] of Object.entries(perLanguage)) {
      if (!ANKI_CARD_KINDS.has(kind) || !isPlainObject(format)) return invalid;
      if (typeof format.modelName !== 'string' || !isPlainObject(format.fields)) return invalid;
      for (const source of Object.values(format.fields)) {
        if (typeof source !== 'string' || !ANKI_FIELD_SOURCES.has(source)) return invalid;
      }
    }
  }
  return null;
}
const ELEVEN_VOICE_ID = new RegExp(`^[A-Za-z0-9]{1,${MAX_ELEVEN_VOICE_ID_LENGTH}}$`);

function validateElevenVoices(value: unknown): string | null {
  const invalid = 'podcastElevenVoices must map languages to ElevenLabs voice IDs';
  if (!isPlainObject(value)) return invalid;
  if (Object.keys(value).length > MAX_ELEVEN_VOICES) {
    return `podcastElevenVoices holds at most ${MAX_ELEVEN_VOICES} languages`;
  }
  for (const [language, voiceId] of Object.entries(value)) {
    if (!isValidLanguageCode(language)) return invalid;
    if (typeof voiceId !== 'string' || !ELEVEN_VOICE_ID.test(voiceId)) return invalid;
  }
  return null;
}

export const STT_SOURCES = ['asr', 'custom'] as const;
export const STT_PROTOCOLS = ['http', 'realtime'] as const;
export const PODCAST_ENGINES = ['google', 'local', 'elevenlabs'] as const;
/** Words below this state get explained. 'level3' explains new, level1 and level2 words. */
export const PODCAST_EXPLAIN_LEVELS = ['level1', 'level3', 'known'] as const;
export const PODCAST_MODES = ['original', 'simple', 'phrase'] as const;
/** ffmpeg's atempo filter takes 0.5 and up; faster than 1 defeats the slow read. */
export const PODCAST_MIN_SLOW_TEMPO = 0.5;
export const PODCAST_MAX_SLOW_TEMPO = 1;
const STT_ENUMS: Record<string, ReadonlySet<string>> = {
  sttSource: new Set<string>(STT_SOURCES),
  sttProtocol: new Set<string>(STT_PROTOCOLS),
  podcastEngine: new Set<string>(PODCAST_ENGINES),
  podcastExplainBelow: new Set<string>(PODCAST_EXPLAIN_LEVELS),
  podcastMode: new Set<string>(PODCAST_MODES),
};

export function validateSettingWrite(key: string, value: unknown): string | null {
  if (!KNOWN_SETTING_KEYS.has(key)) return `Unknown setting key: ${key}`;
  let serialized: string | undefined;
  try {
    serialized = JSON.stringify(value);
  } catch {
    return `${key} must be JSON-serializable`;
  }
  if (serialized === undefined) return `${key} must be JSON-serializable`;
  const byteLimit = settingValueByteLimit(key);
  if (Buffer.byteLength(serialized, 'utf8') > byteLimit) {
    return `${key} exceeds the ${byteLimit}-byte setting limit`;
  }
  if (key === 'targetLanguage' && (typeof value !== 'string' || !isValidLanguageCode(value))) {
    return 'targetLanguage must be a supported language';
  }
  if (key === 'enabledLanguages') {
    if (!Array.isArray(value)) return 'enabledLanguages must be an array of language codes';
    if (value.length === 0) return 'enabledLanguages must list at least one language';
    if (value.some((code) => typeof code !== 'string' || !isValidLanguageCode(code))) {
      return 'enabledLanguages must list supported languages only';
    }
    // No repeats: the byte ceiling above is the registry, and a repeated code
    // would let the value grow past it.
    if (new Set(value).size !== value.length) {
      return 'enabledLanguages must not repeat a language';
    }
  }
  if (key === 'ankiTransport' && value !== '' && value !== null) {
    if (typeof value !== 'string' || !ANKI_TRANSPORTS.has(value)) {
      return "ankiTransport must be 'ankiconnect', 'server' or 'addon'";
    }
  }
  if (key === 'ankiNoteFormats' && value !== null) {
    const err = validateAnkiNoteFormats(value);
    if (err) return err;
  }
  if (key === 'podcastElevenVoices' && value !== null) {
    const err = validateElevenVoices(value);
    if (err) return err;
  }
  const sttValues = STT_ENUMS[key];
  if (sttValues && value !== '' && value !== null) {
    if (typeof value !== 'string' || !sttValues.has(value)) {
      return `${key} must be one of: ${[...sttValues].join(', ')}`;
    }
  }
  if (key === 'podcastSlowTempo' && value !== '' && value !== null) {
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < PODCAST_MIN_SLOW_TEMPO ||
      value > PODCAST_MAX_SLOW_TEMPO
    ) {
      return `podcastSlowTempo must be a number from ${PODCAST_MIN_SLOW_TEMPO} to ${PODCAST_MAX_SLOW_TEMPO}`;
    }
  }
  if (key === 'podcastPhraseWords' && value !== '' && value !== null) {
    if (
      typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < PODCAST_MIN_PHRASE_WORDS ||
      value > PODCAST_MAX_PHRASE_WORDS
    ) {
      return `podcastPhraseWords must be a whole number from ${PODCAST_MIN_PHRASE_WORDS} to ${PODCAST_MAX_PHRASE_WORDS}`;
    }
  }
  if (key === 'podcastRecap' && value !== null && typeof value !== 'boolean') {
    return 'podcastRecap must be true or false';
  }
  if (URL_SETTING_KEYS.has(key) && value !== '' && value !== null) {
    if (typeof value !== 'string') return `${key} must be a string URL`;
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      return `${key} must be a valid http(s) URL`;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return `${key} must be a valid http(s) URL`;
    }
  }
  return null;
}
