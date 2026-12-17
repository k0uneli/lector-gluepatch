import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  getReadingNewPercent,
  loadQuizDraft,
  saveQuizDraft,
  startReadingQuiz,
  submitReadingQuiz,
  getReadingWords,
  ReadingChallengeError,
  READING_NEW_PERCENT_KEY,
  READING_WORDS_KEY,
  startReadingChallenge,
} from '../reading-challenge';

let store: Map<string, string>;

beforeEach(() => {
  store = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('reading challenge settings', () => {
  test('default to 200 words and 5% new', () => {
    expect(getReadingWords()).toBe(200);
    expect(getReadingNewPercent()).toBe(5);
  });

  test('read stored values', () => {
    store.set(READING_WORDS_KEY, '450');
    store.set(READING_NEW_PERCENT_KEY, '0');
    expect(getReadingWords()).toBe(450);
    expect(getReadingNewPercent()).toBe(0);
  });

  test.each(['50', '601', '250.5', 'long', ''])('ignore a stored length of %p', (value) => {
    store.set(READING_WORDS_KEY, value);
    expect(getReadingWords()).toBe(200);
  });

  test.each(['-1', '21', 'lots'])('ignore a stored share of %p', (value) => {
    store.set(READING_NEW_PERCENT_KEY, value);
    expect(getReadingNewPercent()).toBe(5);
  });
});

describe('reading challenge requests', () => {
  test('send the settings and the active language', async () => {
    const fetchMock = vi.fn(async () => Response.json({ day: '2026-10-31', challenge: null }));
    vi.stubGlobal('fetch', fetchMock);

    await startReadingChallenge(300, 10);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/api\/reading-challenge\/today\?language=\w+$/);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ words: 300, newPercent: 10 });
  });

  test('turn an error response into a ReadingChallengeError with its code', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json(
          { error: 'Mark at least 30 words', code: 'NOT_ENOUGH_VOCAB' },
          { status: 400 },
        ),
      ),
    );

    const error = await startReadingChallenge(200, 5).catch((e) => e);
    expect(error).toBeInstanceOf(ReadingChallengeError);
    expect(error).toMatchObject({ message: 'Mark at least 30 words', code: 'NOT_ENOUGH_VOCAB' });
  });
});

describe('reading quiz requests', () => {
  test('start and answer the quiz on its own paths', async () => {
    const fetchMock = vi.fn(async () => Response.json({ day: '2026-10-31', challenge: null }));
    vi.stubGlobal('fetch', fetchMock);

    await startReadingQuiz();
    await submitReadingQuiz(['ja', '']);

    const [startUrl, startInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(startUrl).toMatch(/\/api\/reading-challenge\/today\/quiz\?language=\w+$/);
    expect(startInit.method).toBe('POST');
    const [answerUrl, answerInit] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(answerUrl).toMatch(/\/api\/reading-challenge\/today\/quiz\/answers\?language=\w+$/);
    expect(JSON.parse(String(answerInit.body))).toEqual({ answers: ['ja', ''] });
  });
});

describe('reading quiz drafts', () => {
  test('round-trip per language and day, and clear', () => {
    saveQuizDraft('af', '2026-10-31', ['een', '']);
    expect(loadQuizDraft('af', '2026-10-31', 2)).toEqual(['een', '']);
    expect(loadQuizDraft('af', '2026-11-01', 2)).toEqual(['', '']);
    expect(loadQuizDraft('nl', '2026-10-31', 2)).toEqual(['', '']);
    saveQuizDraft('af', '2026-10-31', null);
    expect(loadQuizDraft('af', '2026-10-31', 2)).toEqual(['', '']);
  });

  test.each(['not json', '["one"]', '[1, 2]', '{}'])('ignore a stored draft of %p', (value) => {
    store.set('lector-reading-quiz-draft-af-2026-10-31', value);
    expect(loadQuizDraft('af', '2026-10-31', 2)).toEqual(['', '']);
  });
});
