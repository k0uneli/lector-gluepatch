import '../test-guard';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { db } from '../db';
import { makeEntitlements, NO_STORAGE_LIMITS, type PlanLimits } from '../lib/entitlements';
import type { CompletionOptions, LLMProvider } from '../lib/llm';
import {
  LINES_PER_BATCH,
  makeLessonTranslationRoutes,
  parseBatchReply,
} from './lesson-translations';

const TS = '2026-01-01T00:00:00Z';

const LIMITS: PlanLimits = {
  ...NO_STORAGE_LIMITS,
  phraseSelectionWords: null,
  journalWordsPerMonth: null,
  maxCollections: null,
  maxLessons: null,
  llmRequestsPerMonth: 5_000,
  ttsCharsPerMonth: null,
  wordGlossesPerMonth: null,
  phraseTranslationsPerDay: null,
  contextTranslationsPerDay: null,
  audioTranscriptionMinutesPerMonth: null,
};

function makeEngine(llmRequestsPerMonth: number | null = 5_000) {
  const limits = { ...LIMITS, llmRequestsPerMonth };
  return makeEntitlements({
    enforced: true,
    freeTierEnabled: true,
    exemptEmails: new Set(),
    prices: [],
    planLimits: { free: limits, cloud: limits, plus: limits },
    resolveEmail: () => null,
    isByok: () => false,
    compedPlan: () => 'cloud',
    now: () => new Date('2026-07-15T12:00:00Z'),
  });
}

/** Answers each numbered line with "EN:<line>". */
class FakeProvider implements LLMProvider {
  name = 'fake';
  model = 'fake-model';
  calls: CompletionOptions[] = [];
  fail = false;

  async complete(options: CompletionOptions): Promise<string> {
    this.calls.push(options);
    if (this.fail) throw new Error('provider down');
    const prompt = options.messages[0].content;
    const section = prompt.split('Lines to translate:\n')[1].split('\n\nReturn ONLY')[0];
    const translations: Record<string, string> = {};
    for (const line of section.split('\n')) {
      const match = /^(\d+)\. (.*)$/.exec(line);
      if (match) translations[match[1]] = `EN:${match[2]}`;
    }
    return JSON.stringify({ translations });
  }

  async *stream(): AsyncGenerator<string> {
    yield '';
  }

  async healthCheck() {
    return { ok: true };
  }
}

function makeApp(engine = makeEngine()) {
  const provider = new FakeProvider();
  const app = makeLessonTranslationRoutes({ engine, providerForUser: () => provider });
  return { app, provider, engine };
}

function reset() {
  db.prepare("DELETE FROM transcript_segments WHERE userId = 'local'").run();
  db.prepare("DELETE FROM lessons WHERE userId = 'local'").run();
  db.prepare("DELETE FROM usage_counters WHERE userId = 'local'").run();
}

function seedYouTube(texts: string[]) {
  const segments = texts.map((text, i) => ({ start: i, end: i + 1, text }));
  db.prepare(
    `INSERT INTO lessons
      (id, collectionId, title, textContent, language, sourceType, sourceMeta, segments, createdAt, lastReadAt, userId)
     VALUES ('yt-1', NULL, 'Video', '', 'af', 'youtube', '{}', ?, ?, ?, 'local')`,
  ).run(JSON.stringify(segments), TS, TS);
}

function seedAudio(rows: Array<{ text: string; lang?: string }>) {
  db.prepare(
    `INSERT INTO lessons
      (id, collectionId, title, textContent, language, transcriptionStatus, createdAt, lastReadAt, userId)
     VALUES ('audio-1', NULL, 'Audio', '', 'af', 'done', ?, ?, 'local')`,
  ).run(TS, TS);
  const insert = db.prepare(
    `INSERT INTO transcript_segments (userId, lessonId, idx, startMs, endMs, text, lang)
     VALUES ('local', 'audio-1', ?, ?, ?, ?, ?)`,
  );
  rows.forEach((row, i) => insert.run(i, i * 1000, i * 1000 + 900, row.text, row.lang ?? null));
}

const post = (app: ReturnType<typeof makeApp>['app'], id: string) =>
  app.request(`/${id}/translations?language=af`, { method: 'POST' });

describe('lesson transcript translations', () => {
  beforeEach(reset);
  afterEach(reset);

  test('GET reports every line missing before anything is translated', async () => {
    seedYouTube(['Goeie more', 'Hoe gaan dit']);
    const { app, provider } = makeApp();

    const res = await app.request('/yt-1/translations?language=af');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ translations: [null, null], remaining: 2 });
    expect(provider.calls).toHaveLength(0);
  });

  test('POST translates a YouTube transcript and stores it for GET', async () => {
    seedYouTube(['Goeie more', 'Hoe gaan dit']);
    const { app, provider } = makeApp();

    const res = await post(app, 'yt-1');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      translations: ['EN:Goeie more', 'EN:Hoe gaan dit'],
      remaining: 0,
    });
    expect(provider.calls[0].task).toBe('transcript-translation');
    expect(provider.calls[0].messages[0].content).toContain('Afrikaans');

    const stored = await app.request('/yt-1/translations?language=af');
    expect(await stored.json()).toEqual({
      translations: ['EN:Goeie more', 'EN:Hoe gaan dit'],
      remaining: 0,
    });
  });

  test('POST skips narration lines of an audio lesson', async () => {
    seedAudio([{ text: 'Een' }, { text: 'Narration', lang: 'en' }, { text: 'Twee' }]);
    const { app } = makeApp();

    const res = await post(app, 'audio-1');

    expect(await res.json()).toEqual({
      translations: ['EN:Een', null, 'EN:Twee'],
      remaining: 0,
    });
  });

  test('a long transcript is translated over several calls, one batch per LLM request', async () => {
    const texts = Array.from({ length: LINES_PER_BATCH * 4 }, (_, i) => `Reël ${i}`);
    seedYouTube(texts);
    const { app, provider, engine } = makeApp();

    const first = (await (await post(app, 'yt-1')).json()) as { remaining: number };
    expect(first.remaining).toBe(LINES_PER_BATCH);
    expect(provider.calls).toHaveLength(3);
    expect(engine.getUsage('local', 'llmRequestsPerMonth')).toBe(3);

    const second = (await (await post(app, 'yt-1')).json()) as {
      remaining: number;
      translations: string[];
    };
    expect(second.remaining).toBe(0);
    expect(second.translations.at(-1)).toBe(`EN:Reël ${LINES_PER_BATCH * 4 - 1}`);
    expect(provider.calls).toHaveLength(4);
  });

  test('a changed source line loses its old translation', async () => {
    seedAudio([{ text: 'Een' }, { text: 'Twee' }]);
    const { app } = makeApp();
    await post(app, 'audio-1');

    db.prepare(
      "UPDATE transcript_segments SET text = 'Drie' WHERE lessonId = 'audio-1' AND idx = 1",
    ).run();

    const res = await app.request('/audio-1/translations?language=af');
    expect(await res.json()).toEqual({ translations: ['EN:Een', null], remaining: 1 });
  });

  test('a provider failure refunds the request and stores nothing', async () => {
    seedYouTube(['Goeie more']);
    const { app, provider, engine } = makeApp();
    provider.fail = true;

    const res = await post(app, 'yt-1');

    expect(res.status).toBe(502);
    expect(engine.getUsage('local', 'llmRequestsPerMonth')).toBe(0);
    expect(db.prepare("SELECT segmentTranslations FROM lessons WHERE id = 'yt-1'").get()).toEqual({
      segmentTranslations: null,
    });
  });

  test('a plan without LLM requests gets a plan limit before any provider call', async () => {
    seedYouTube(['Goeie more']);
    const { app, provider } = makeApp(makeEngine(0));

    const res = await post(app, 'yt-1');

    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({
      error: 'plan_limit',
      metric: 'llmRequestsPerMonth',
    });
    expect(provider.calls).toHaveLength(0);
  });

  test('an unknown lesson is a 404', async () => {
    const { app } = makeApp();
    expect((await app.request('/nope/translations?language=af')).status).toBe(404);
    expect((await post(app, 'nope')).status).toBe(404);
  });
});

describe('parseBatchReply', () => {
  test('reads a keyed object, an array, and drops blanks', () => {
    expect(parseBatchReply({ translations: { '1': ' a ', '3': 'c' } }, 3)).toEqual([
      'a',
      null,
      'c',
    ]);
    expect(parseBatchReply({ translations: ['a', ''] }, 2)).toEqual(['a', null]);
    expect(parseBatchReply('nonsense', 1)).toEqual([null]);
  });
});
