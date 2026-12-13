import '../test-guard';
import { describe, test, expect, beforeEach, afterEach } from 'bun:test';
import { db } from '../db';

const { default: app } = await import('../routes/settings');

// Settings write validation (#233): writes are checked against the known-key
// allowlist, and URL-shaped keys must parse as http(s) — their values become
// fetch targets that receive stored credentials.

const TEST_KEYS = [
  'timezone',
  'openaiUrl',
  'openaiApiKey',
  'ankiTransport',
  'ankiNoteFormats',
  'targetLanguage',
  'enabledLanguages',
  'sttSource',
  'sttProtocol',
  'sttUrl',
  'sttApiKey',
  'podcastEngine',
  'podcastGoogleVoice',
  'podcastElevenVoices',
  'podcastMode',
  'podcastPhraseWords',
  'podcastRecap',
  'podcastSlowTempo',
  'podcastExplainBelow',
];

function clear() {
  db.prepare(`DELETE FROM settings WHERE key IN (${TEST_KEYS.map(() => '?').join(', ')})`).run(
    ...TEST_KEYS,
  );
}

function putBulk(body: unknown) {
  return app.request('/', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function putKey(key: string, value: unknown) {
  return app.request(`/${key}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ value }),
  });
}

function storedValue(key: string): string | undefined {
  const row = db
    .prepare("SELECT value FROM settings WHERE userId = 'local' AND key = ?")
    .get(key) as { value: string } | undefined;
  return row?.value;
}

describe('settings write validation (#233)', () => {
  beforeEach(clear);
  afterEach(clear);

  test('known keys write (bulk and per-key)', async () => {
    expect((await putBulk({ timezone: 'Australia/Sydney' })).status).toBe(200);
    expect(storedValue('timezone')).toBe(JSON.stringify('Australia/Sydney'));

    expect((await putKey('timezone', 'Europe/Berlin')).status).toBe(200);
    expect(storedValue('timezone')).toBe(JSON.stringify('Europe/Berlin'));
  });

  test('unknown key → 400 (per-key)', async () => {
    const res = await putKey('totallyMadeUp', 'x');
    expect(res.status).toBe(400);
    expect(storedValue('totallyMadeUp')).toBeUndefined();
  });

  test('unknown key → 400 and nothing from the batch is applied (bulk)', async () => {
    const res = await putBulk({ timezone: 'Australia/Sydney', totallyMadeUp: 'x' });
    expect(res.status).toBe(400);
    // Validate-before-write: the valid key in the same batch must not land.
    expect(storedValue('timezone')).toBeUndefined();
    expect(storedValue('totallyMadeUp')).toBeUndefined();
  });

  test('ankiTransport accepts only the three transports (#241)', async () => {
    expect((await putKey('ankiTransport', 'addon')).status).toBe(200);
    expect(storedValue('ankiTransport')).toBe(JSON.stringify('addon'));
    expect((await putKey('ankiTransport', 'server')).status).toBe(200);
    expect(storedValue('ankiTransport')).toBe(JSON.stringify('server'));
    expect((await putKey('ankiTransport', 'ankiconnect')).status).toBe(200);

    expect((await putKey('ankiTransport', 'carrier-pigeon')).status).toBe(400);
    expect((await putKey('ankiTransport', 42)).status).toBe(400);
    expect(storedValue('ankiTransport')).toBe(JSON.stringify('ankiconnect'));
  });

  test('ankiNoteFormats accepts per-language note formats with known field values', async () => {
    const formats = {
      ru: {
        word: {
          modelName: 'Mining',
          fields: { Expression: 'word', Audio: 'audio', SentenceAudio: 'sentenceAudio' },
        },
        sentence: { modelName: 'Cloze', fields: { Text: 'sentenceCloze' } },
      },
    };
    expect((await putKey('ankiNoteFormats', formats)).status).toBe(200);
    expect(storedValue('ankiNoteFormats')).toBe(JSON.stringify(formats));

    const bad = [
      'Mining',
      { klingon: { word: { modelName: 'M', fields: {} } } },
      { ru: { reverse: { modelName: 'M', fields: {} } } },
      { ru: { word: { modelName: 42, fields: {} } } },
      { ru: { word: { modelName: 'M', fields: { Expression: 'furigana' } } } },
    ];
    for (const value of bad) {
      expect((await putKey('ankiNoteFormats', value)).status).toBe(400);
    }
    expect(storedValue('ankiNoteFormats')).toBe(JSON.stringify(formats));
  });

  test('URL keys reject non-http(s) values', async () => {
    expect((await putKey('openaiUrl', 'not a url')).status).toBe(400);
    expect((await putKey('openaiUrl', 'javascript:alert(1)')).status).toBe(400);
    expect((await putKey('openaiUrl', 'ftp://example.com')).status).toBe(400);
    expect((await putKey('openaiUrl', 42)).status).toBe(400);
    expect(storedValue('openaiUrl')).toBeUndefined();
  });

  test('URL keys accept http(s), and empty string clears the endpoint', async () => {
    expect((await putKey('openaiUrl', 'http://localhost:1234/v1')).status).toBe(200);
    expect(storedValue('openaiUrl')).toBe(JSON.stringify('http://localhost:1234/v1'));

    expect((await putKey('openaiUrl', 'https://api.example.com/v1')).status).toBe(200);
    expect((await putKey('openaiUrl', '')).status).toBe(200);
    expect(storedValue('openaiUrl')).toBe(JSON.stringify(''));
  });

  test('sensitive keys stay writable and are masked on read', async () => {
    expect((await putKey('openaiApiKey', 'sk-test-not-real')).status).toBe(200);

    const single = await app.request('/openaiApiKey');
    expect(await single.json()).toBe(true);

    const bulk = await app.request('/');
    const all = (await bulk.json()) as Record<string, unknown>;
    expect(all.openaiApiKey).toBe(true);
  });

  test('speech recognition source and protocol accept only their values', async () => {
    expect((await putKey('sttSource', 'custom')).status).toBe(200);
    expect((await putKey('sttSource', 'asr')).status).toBe(200);
    expect((await putKey('sttSource', 'whisper')).status).toBe(400);
    expect(storedValue('sttSource')).toBe(JSON.stringify('asr'));

    expect((await putKey('sttProtocol', 'realtime')).status).toBe(200);
    expect((await putKey('sttProtocol', 'http')).status).toBe(200);
    expect((await putKey('sttProtocol', 'grpc')).status).toBe(400);
    expect((await putKey('sttProtocol', 1)).status).toBe(400);
    expect(storedValue('sttProtocol')).toBe(JSON.stringify('http'));
  });

  test('podcast preferences accept only their values', async () => {
    expect((await putKey('podcastEngine', 'elevenlabs')).status).toBe(200);
    expect((await putKey('podcastEngine', 'piper')).status).toBe(400);
    expect((await putKey('podcastExplainBelow', 'level1')).status).toBe(200);
    expect((await putKey('podcastExplainBelow', 'level2')).status).toBe(400);
    expect((await putKey('podcastSlowTempo', 0.8)).status).toBe(200);
    expect((await putKey('podcastSlowTempo', 0.4)).status).toBe(400);
    expect((await putKey('podcastSlowTempo', '0.8')).status).toBe(400);
    expect((await putKey('podcastGoogleVoice', 'Charon')).status).toBe(200);
    expect((await putKey('podcastGoogleVoice', 'x'.repeat(40))).status).toBe(400);
    expect(storedValue('podcastSlowTempo')).toBe(JSON.stringify(0.8));
  });

  test('phrase mode and its phrase size', async () => {
    expect((await putKey('podcastMode', 'phrase')).status).toBe(200);
    expect((await putKey('podcastPhraseWords', 2)).status).toBe(200);
    expect((await putKey('podcastPhraseWords', 8)).status).toBe(200);
    expect(storedValue('podcastPhraseWords')).toBe('8');
    expect((await putKey('podcastPhraseWords', 1)).status).toBe(400);
    expect((await putKey('podcastPhraseWords', 9)).status).toBe(400);
    expect((await putKey('podcastPhraseWords', 3.5)).status).toBe(400);
    expect((await putKey('podcastPhraseWords', '4')).status).toBe(400);
  });

  test('the paragraph recap switch takes true or false only', async () => {
    expect((await putKey('podcastRecap', true)).status).toBe(200);
    expect(storedValue('podcastRecap')).toBe('true');
    expect((await putKey('podcastRecap', false)).status).toBe(200);
    expect((await putKey('podcastRecap', 'true')).status).toBe(400);
    expect((await putKey('podcastRecap', 1)).status).toBe(400);
  });

  test('ElevenLabs voices map language codes to voice IDs', async () => {
    const voices = { el: 'JBFqnCBsd6RMkjVDRZzb', ru: 'pNInz6obpgDQGcFmaJgB' };
    expect((await putKey('podcastElevenVoices', voices)).status).toBe(200);
    expect(storedValue('podcastElevenVoices')).toBe(JSON.stringify(voices));
    expect((await putKey('podcastElevenVoices', {})).status).toBe(200);
    expect((await putKey('podcastElevenVoices', { xx: 'abc' })).status).toBe(400);
    expect((await putKey('podcastElevenVoices', { el: '' })).status).toBe(400);
    expect((await putKey('podcastElevenVoices', { el: '../voices' })).status).toBe(400);
    expect((await putKey('podcastElevenVoices', { el: 'x'.repeat(33) })).status).toBe(400);
    const nine = Object.fromEntries(
      ['af', 'de', 'el', 'es', 'fi', 'it', 'pl', 'ru', 'sv'].map((code) => [code, 'abc']),
    );
    expect((await putKey('podcastElevenVoices', nine)).status).toBe(400);
    expect((await putKey('podcastElevenVoices', ['el'])).status).toBe(400);
  });

  test('the speech recognition endpoint is a URL key and its key is masked', async () => {
    expect((await putKey('sttUrl', 'ws://localhost:8000')).status).toBe(400);
    expect((await putKey('sttUrl', 'http://localhost:8000')).status).toBe(200);

    expect((await putKey('sttApiKey', 'stt-secret')).status).toBe(200);
    expect(await (await app.request('/sttApiKey')).json()).toBe(true);
  });
});

describe('opted-in languages (#442)', () => {
  beforeEach(clear);
  afterEach(clear);

  test('enabledLanguages accepts a list of supported languages', async () => {
    expect((await putKey('enabledLanguages', ['de', 'af'])).status).toBe(200);
    expect(storedValue('enabledLanguages')).toBe(JSON.stringify(['de', 'af']));
  });

  test('enabledLanguages rejects an empty list, an unknown pack and a non-array', async () => {
    const reason = async (value: unknown) =>
      ((await (await putKey('enabledLanguages', value)).json()) as { error: string }).error;

    expect(await reason([])).toBe('enabledLanguages must list at least one language');
    expect(await reason(['af', 'xx'])).toBe('enabledLanguages must list supported languages only');
    expect(await reason('af')).toBe('enabledLanguages must be an array of language codes');
    expect(storedValue('enabledLanguages')).toBeUndefined();
  });

  test('enabledLanguages rejects a repeated language', async () => {
    const res = await putKey('enabledLanguages', ['af', 'af']);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBe(
      'enabledLanguages must not repeat a language',
    );
    expect(storedValue('enabledLanguages')).toBeUndefined();
  });

  test('switching language opts the account into it', async () => {
    expect((await putKey('targetLanguage', 'de')).status).toBe(200);
    expect(storedValue('enabledLanguages')).toBe(JSON.stringify(['de']));

    expect((await putKey('targetLanguage', 'af')).status).toBe(200);
    expect(storedValue('enabledLanguages')).toBe(JSON.stringify(['af', 'de']));
  });

  test('switching to an opted-in language leaves the list alone', async () => {
    await putKey('enabledLanguages', ['af', 'de']);
    expect((await putKey('targetLanguage', 'de')).status).toBe(200);
    expect(storedValue('enabledLanguages')).toBe(JSON.stringify(['af', 'de']));
  });

  test('a bulk write of both keys keeps the new language listed', async () => {
    expect((await putBulk({ enabledLanguages: ['af'], targetLanguage: 'fr' })).status).toBe(200);
    expect(storedValue('enabledLanguages')).toBe(JSON.stringify(['af', 'fr']));
  });

  test('a write of another key does not touch the list', async () => {
    expect((await putKey('timezone', 'Australia/Sydney')).status).toBe(200);
    expect(storedValue('enabledLanguages')).toBeUndefined();
  });
});
