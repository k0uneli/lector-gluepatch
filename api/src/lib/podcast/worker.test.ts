import '../../test-guard';
import { beforeEach, describe, expect, test } from 'bun:test';
import fs from 'fs';
import { db, type PodcastEpisodeRow } from '../../db';
import { getLanguageConfig } from '../languages';
import { SAMPLE_RATE, type AudioToolkit } from './audio';
import { PodcastLimitError } from './engines';
import { UnknownWordFinder, type ParagraphScript } from './script';
import type { PodcastSettings } from './settings';
import { createEpisode, deleteEpisode } from './store';
import {
  processNextParagraph,
  type NotesRequest,
  type PhrasesRequest,
  type PodcastWorkerDeps,
  type TranslationsRequest,
} from './worker';

const USER = 'local';
const ru = getLanguageConfig('ru');
const PARAGRAPHS = ['Кот видит дом. Дом большой.', 'Кот спит.'];

const settings: PodcastSettings = {
  engine: 'local',
  googlePersona: '',
  localUrl: 'http://gpu.lan',
  localModel: '',
  localVoice: 'ru',
  localEnglishVoice: 'en',
  localApiKey: '',
  elevenApiKey: '',
  elevenVoiceId: '',
  elevenVoices: {},
  elevenModel: '',
  slowTempo: 0.5,
  explainBelow: 'level3',
  mode: 'original',
  phraseWords: 3,
  paragraphRecap: false,
};

const toolkit: AudioToolkit = {
  async decode(audio, tempo) {
    const ms = (audio.byteLength * 10) / tempo;
    return new Uint8Array(Math.round((ms * SAMPLE_RATE) / 1000) * 2);
  },
  async encode(pcm) {
    return new Uint8Array(Math.floor(pcm.byteLength / 6));
  },
};

let requests: NotesRequest[] = [];
let writeNotes: PodcastWorkerDeps['writeNotes'];
let translationRequests: TranslationsRequest[] = [];
let writeTranslations: PodcastWorkerDeps['writeTranslations'];
let phraseRequests: PhrasesRequest[] = [];
let writePhrases: PodcastWorkerDeps['writePhrases'];

const deps: PodcastWorkerDeps = {
  settings: () => settings,
  writeNotes: (userId, request) => writeNotes(userId, request),
  writeTranslations: (userId, request) => writeTranslations(userId, request),
  writePhrases: (userId, request) => writePhrases(userId, request),
  voice: () => ({ speak: async (text) => new Uint8Array(text.length) }),
  describe: (_userId, word) => `gloss of ${word}`,
  finder: (known, pack) => new UnknownWordFinder(known, pack, () => null),
  toolkit,
};

function notesFor(request: NotesRequest): ParagraphScript {
  return {
    notes: request.sentences.map((s) =>
      s.words.length > 0 ? [{ kind: 'word', say: `«${s.words[0].word}» is explained.` }] : [],
    ),
    translation: request.sentences.length > 1 ? 'The cat sees a house. The house is big.' : null,
  };
}

function episode(): PodcastEpisodeRow {
  return db
    .prepare('SELECT * FROM podcast_episodes WHERE userId = ?')
    .get(USER) as PodcastEpisodeRow;
}

function lesson(id: string) {
  return db.prepare('SELECT * FROM lessons WHERE id = ? AND userId = ?').get(id, USER) as {
    audioPath: string | null;
    audioBytes: number | null;
    audioDurationMs: number | null;
    transcriptionStatus: string | null;
  } | null;
}

function segments(lessonId: string) {
  return db
    .prepare(
      'SELECT idx, startMs, endMs, text, lang FROM transcript_segments WHERE userId = ? AND lessonId = ? ORDER BY idx',
    )
    .all(USER, lessonId) as Array<{
    idx: number;
    startMs: number;
    endMs: number;
    text: string;
    lang: string | null;
  }>;
}

function queueEpisode(paragraphs = PARAGRAPHS, mode: PodcastSettings['mode'] = 'original') {
  const result = createEpisode(USER, {
    source: {
      id: 'chapter-1',
      collectionId: 'book-1',
      title: 'Глава',
      sortOrder: 2,
      language: 'ru',
    },
    collection: { id: 'book-1', title: 'Книга', author: 'Автор', coverUrl: null },
    pack: ru,
    paraFrom: 1,
    paraTo: paragraphs.length,
    paragraphCount: paragraphs.length,
    paragraphs,
    engine: 'local',
    mode,
  });
  if (!result.allowed) throw new Error('episode was not allowed');
  return result.episode;
}

beforeEach(() => {
  for (const table of [
    'podcast_episodes',
    'podcast_shows',
    'transcript_segments',
    'lessons',
    'collections',
    'knownWords',
  ]) {
    db.prepare(`DELETE FROM ${table} WHERE userId = ?`).run(USER);
  }
  db.prepare(
    `INSERT INTO knownWords (userId, word, language, state) VALUES (?, 'дом', 'ru', 'known'), (?, 'видит', 'ru', 'level1')`,
  ).run(USER, USER);
  requests = [];
  writeNotes = async (_userId, request) => {
    requests.push(request);
    return notesFor(request);
  };
  translationRequests = [];
  writeTranslations = async (_userId, request) => {
    translationRequests.push(request);
    return request.sentences.map((sentence) => `EN ${sentence}`);
  };
  phraseRequests = [];
  writePhrases = async (_userId, request) => {
    phraseRequests.push(request);
    return request.sentences.map((sentence) => {
      const words = sentence.split(' ');
      const cut = Math.ceil(words.length / 2);
      return [words.slice(0, cut), words.slice(cut)]
        .filter((part) => part.length > 0)
        .map((part) => ({ text: part.join(' '), translation: `EN ${part.join(' ')}` }));
    });
  };
});

describe('processNextParagraph', () => {
  test('is idle without work', async () => {
    expect(await processNextParagraph(deps)).toEqual({ state: 'idle' });
  });

  test('adds one paragraph per step to the lesson audio and transcript', async () => {
    const queued = queueEpisode();

    const first = await processNextParagraph(deps);
    expect(first).toEqual({ state: 'progress', episodeId: queued.id, paragraph: 1 });
    const afterFirst = lesson(queued.lessonId)!;
    expect(afterFirst.transcriptionStatus).toBe('generating');
    expect(afterFirst.audioPath).toEndWith(`${queued.lessonId}.mp3`);
    expect(fs.statSync(afterFirst.audioPath!).size).toBe(afterFirst.audioBytes!);
    expect(episode()).toMatchObject({ paraDone: 1, status: 'generating', attempts: 0 });

    const firstSegments = segments(queued.lessonId);
    expect(firstSegments.map((s) => [s.lang, s.text])).toEqual([
      ['en', expect.stringContaining('Welcome. In this episode we read «Глава», from «Книга»')],
      ['en', 'Paragraph 1.'],
      [null, 'Кот видит дом.'],
      ['en', '«кот» is explained.'],
      [null, 'Дом большой.'],
      ['en', '«большой» is explained.'],
      ['en', 'Now the whole paragraph.'],
      [null, 'Кот видит дом.'],
      [null, 'Дом большой.'],
      ['en', 'In English.'],
      ['en', 'The cat sees a house. The house is big.'],
    ]);
    expect(requests[0].sentences.map((s) => s.words.map((w) => w.word))).toEqual([
      ['кот', 'видит'],
      ['большой'],
    ]);
    expect(requests[0].sentences[0].words[0].facts).toBe('gloss of кот');
    expect(requests[0].source).toBe('"Глава", from "Книга" by Автор');

    expect(await processNextParagraph(deps)).toEqual({ state: 'done', episodeId: queued.id });
    const done = lesson(queued.lessonId)!;
    expect(done.transcriptionStatus).toBe('done');
    expect(episode()).toMatchObject({ paraDone: 2, status: 'done' });
    expect(episode().completedAt).not.toBeNull();
    const all = segments(queued.lessonId);
    const second = all.slice(firstSegments.length);
    expect(second.map((s) => s.text)).toEqual([
      'Paragraph 2.',
      'Кот спит.',
      '«спит» is explained.',
      'That is the end of this episode. Thank you for listening.',
    ]);
    expect(second[0].startMs).toBeGreaterThanOrEqual(afterFirst.audioDurationMs!);
    expect(all.map((s) => s.idx)).toEqual(all.map((_, i) => i));
    expect(requests[1].previous).toBe(PARAGRAPHS[0]);
    expect(requests[1].sentences[0].words).toEqual([{ word: 'спит', facts: 'gloss of спит' }]);
    expect(await processNextParagraph(deps)).toEqual({ state: 'idle' });
  });

  test('reads a long paragraph in chunks, each with its re-read and translation', async () => {
    const queued = queueEpisode(['Кот спит. Кот ест. Кот видит дом. Дом большой.']);
    await processNextParagraph(deps);
    const texts = segments(queued.lessonId).map((s) => s.text);
    const at = (text: string) => texts.indexOf(text);
    expect(requests.map((r) => r.sentences.map((s) => s.text))).toEqual([
      ['Кот спит.', 'Кот ест.', 'Кот видит дом.'],
      ['Дом большой.'],
    ]);
    expect(requests[1].previous).toBe('Кот спит. Кот ест. Кот видит дом.');
    expect(requests[1].sentences[0].words.map((w) => w.word)).toEqual(['большой']);
    expect(at('Paragraph 1.')).toBeLessThan(at('Now the whole paragraph.'));
    expect(at('Now the whole paragraph.')).toBeLessThan(at('In English.'));
    expect(at('In English.')).toBeLessThan(at('Paragraph 1, continued.'));
    expect(texts.filter((t) => t === 'Paragraph 1, continued.')).toHaveLength(1);
    expect(texts.filter((t) => t.startsWith('Welcome.'))).toHaveLength(1);
    expect(texts.at(-1)).toBe('That is the end of this episode. Thank you for listening.');
  });

  test('cuts off audio a crashed step left behind', async () => {
    const queued = queueEpisode();
    await processNextParagraph(deps);
    const { audioPath, audioBytes } = lesson(queued.lessonId)!;
    fs.appendFileSync(audioPath!, new Uint8Array(500));
    await processNextParagraph(deps);
    const done = lesson(queued.lessonId)!;
    expect(fs.statSync(audioPath!).size).toBe(done.audioBytes!);
    expect(done.audioBytes!).toBeGreaterThan(audioBytes!);
  });

  test('waits before a retry and gives up after three attempts', async () => {
    const queued = queueEpisode();
    writeNotes = async () => {
      throw new Error('model down');
    };
    expect(await processNextParagraph(deps)).toEqual({
      state: 'retrying',
      episodeId: queued.id,
      error: 'model down',
    });
    expect(await processNextParagraph(deps)).toEqual({ state: 'idle' });

    const past = () =>
      db
        .prepare('UPDATE podcast_episodes SET updatedAt = ? WHERE userId = ?')
        .run('2000-01-01T00:00:00.000Z', USER);
    past();
    expect((await processNextParagraph(deps)).state).toBe('retrying');
    past();
    expect(await processNextParagraph(deps)).toEqual({
      state: 'failed',
      episodeId: queued.id,
      error: 'model down',
    });
    expect(episode()).toMatchObject({ status: 'error', error: 'model down', attempts: 3 });
    expect(lesson(queued.lessonId)!.transcriptionStatus).toBe('done');
  });

  test('fails at once on a plan limit', async () => {
    queueEpisode();
    writeNotes = async () => {
      throw new PodcastLimitError('The monthly AI request limit is reached.');
    };
    expect((await processNextParagraph(deps)).state).toBe('failed');
    expect(episode()).toMatchObject({ status: 'error', attempts: 1 });
  });

  test('drops an episode whose lesson was deleted', async () => {
    const queued = queueEpisode();
    db.prepare('DELETE FROM lessons WHERE id = ?').run(queued.lessonId);
    expect(await processNextParagraph(deps)).toEqual({ state: 'dropped', episodeId: queued.id });
    expect(episode()).toBeNull();
  });

  test('discards the audio of an episode deleted while it rendered', async () => {
    const queued = queueEpisode();
    await processNextParagraph(deps);
    const { audioPath } = lesson(queued.lessonId)!;
    writeNotes = async (_userId, request) => {
      deleteEpisode(USER, queued.id);
      return notesFor(request);
    };
    expect(await processNextParagraph(deps)).toEqual({ state: 'dropped', episodeId: queued.id });
    expect(fs.existsSync(audioPath!)).toBe(false);
    expect(db.prepare('SELECT 1 FROM collections WHERE userId = ?').get(USER)).toBeNull();
  });
});

describe('processNextParagraph in simple mode', () => {
  test('reads each sentence, its English, then the sentence again', async () => {
    const queued = queueEpisode(PARAGRAPHS, 'simple');
    expect(queued.mode).toBe('simple');

    await processNextParagraph(deps);
    const first = segments(queued.lessonId);
    expect(first.map((s) => [s.lang, s.text])).toEqual([
      ['en', expect.stringContaining('I read each sentence, then its English translation')],
      [null, 'Кот видит дом.'],
      ['en', 'EN Кот видит дом.'],
      [null, 'Кот видит дом.'],
      [null, 'Дом большой.'],
      ['en', 'EN Дом большой.'],
      [null, 'Дом большой.'],
    ]);
    expect(requests).toHaveLength(0);
    expect(translationRequests[0]).toMatchObject({
      languageName: 'Russian',
      sentences: ['Кот видит дом.', 'Дом большой.'],
      previous: null,
      source: '"Глава", from "Книга" by Автор',
    });

    expect(await processNextParagraph(deps)).toEqual({ state: 'done', episodeId: queued.id });
    const second = segments(queued.lessonId).slice(first.length);
    expect(second.map((s) => s.text)).toEqual([
      'Кот спит.',
      'EN Кот спит.',
      'Кот спит.',
      'That is the end of this episode. Thank you for listening.',
    ]);
    expect(translationRequests[1].previous).toBe(PARAGRAPHS[0]);
  });

  test('reads an untranslated sentence twice, and retries when nothing came back', async () => {
    const queued = queueEpisode(['Кот спит. Кот ест.'], 'simple');
    writeTranslations = async () => [null, 'The cat eats.'];
    await processNextParagraph(deps);
    expect(
      segments(queued.lessonId)
        .map((s) => s.text)
        .slice(1),
    ).toEqual([
      'Кот спит.',
      'Кот спит.',
      'Кот ест.',
      'The cat eats.',
      'Кот ест.',
      'That is the end of this episode. Thank you for listening.',
    ]);

    queueEpisode(['Кот спит.'], 'simple');
    writeTranslations = async () => [null];
    const outcome = await processNextParagraph(deps);
    expect(outcome).toMatchObject({
      state: 'retrying',
      error: 'The model returned no translations',
    });
  });
});

describe('processNextParagraph with the paragraph recap on', () => {
  const recapDeps: PodcastWorkerDeps = {
    ...deps,
    settings: () => ({ ...settings, paragraphRecap: true }),
  };

  test('simple mode ends a paragraph of several sentences with it whole, then its English', async () => {
    const queued = queueEpisode(PARAGRAPHS, 'simple');
    await processNextParagraph(recapDeps);
    const first = segments(queued.lessonId);
    expect(first[0].text).toContain('you hear the whole paragraph again');
    expect(first.slice(-5).map((s) => [s.lang, s.text])).toEqual([
      ['en', 'Now the whole paragraph.'],
      [null, 'Кот видит дом.'],
      [null, 'Дом большой.'],
      ['en', 'In English.'],
      ['en', 'EN Кот видит дом. EN Дом большой.'],
    ]);
    expect(translationRequests).toHaveLength(1);

    await processNextParagraph(recapDeps);
    expect(
      segments(queued.lessonId)
        .slice(first.length)
        .map((s) => s.text),
    ).toEqual([
      'Кот спит.',
      'EN Кот спит.',
      'Кот спит.',
      'That is the end of this episode. Thank you for listening.',
    ]);
  });

  test('simple mode recaps a chunked paragraph once, after its last chunk', async () => {
    const long = ['Раз.', 'Два.', 'Три.', 'Четыре.'];
    const queued = queueEpisode([long.join(' ')], 'simple');
    await processNextParagraph(recapDeps);
    const texts = segments(queued.lessonId).map((s) => s.text);
    expect(translationRequests).toHaveLength(2);
    expect(texts.filter((t) => t === 'Now the whole paragraph.')).toHaveLength(1);
    expect(texts.slice(-8)).toEqual([
      'Now the whole paragraph.',
      ...long,
      'In English.',
      long.map((sentence) => `EN ${sentence}`).join(' '),
      'That is the end of this episode. Thank you for listening.',
    ]);
  });

  test('phrase mode recaps every paragraph with a translation of its sentences', async () => {
    const queued = queueEpisode(PARAGRAPHS, 'phrase');
    await processNextParagraph(recapDeps);
    await processNextParagraph(recapDeps);
    const texts = segments(queued.lessonId).map((s) => s.text);
    expect(translationRequests.map((r) => r.sentences)).toEqual([
      ['Кот видит дом.', 'Дом большой.'],
      ['Кот спит.'],
    ]);
    expect(translationRequests[1].previous).toBe(PARAGRAPHS[0]);
    expect(texts.slice(-5)).toEqual([
      'Now the whole paragraph.',
      'Кот спит.',
      'In English.',
      'EN Кот спит.',
      'That is the end of this episode. Thank you for listening.',
    ]);
  });

  test('phrase mode reads the recap without English when no translation came back', async () => {
    const queued = queueEpisode(['Кот спит.'], 'phrase');
    writeTranslations = async (_userId, request) => request.sentences.map(() => null);
    await processNextParagraph(recapDeps);
    expect(
      segments(queued.lessonId)
        .map((s) => s.text)
        .slice(-3),
    ).toEqual([
      'Now the whole paragraph.',
      'Кот спит.',
      'That is the end of this episode. Thank you for listening.',
    ]);
  });
});

describe('processNextParagraph in phrase mode', () => {
  test('reads each phrase, its English, then the phrase again', async () => {
    const queued = queueEpisode(PARAGRAPHS, 'phrase');
    expect(queued.mode).toBe('phrase');

    await processNextParagraph(deps);
    expect(segments(queued.lessonId).map((s) => [s.lang, s.text])).toEqual([
      ['en', expect.stringContaining('a few words at a time')],
      [null, 'Кот видит'],
      ['en', 'EN Кот видит'],
      [null, 'Кот видит'],
      [null, 'дом.'],
      ['en', 'EN дом.'],
      [null, 'дом.'],
      [null, 'Дом'],
      ['en', 'EN Дом'],
      [null, 'Дом'],
      [null, 'большой.'],
      ['en', 'EN большой.'],
      [null, 'большой.'],
    ]);
    expect(requests).toHaveLength(0);
    expect(translationRequests).toHaveLength(0);
    expect(phraseRequests[0]).toMatchObject({
      languageName: 'Russian',
      sentences: ['Кот видит дом.', 'Дом большой.'],
      previous: null,
      phraseWords: 3,
    });

    expect(await processNextParagraph(deps)).toEqual({ state: 'done', episodeId: queued.id });
    expect(phraseRequests[1].previous).toBe(PARAGRAPHS[0]);
  });

  test('reads an unmatched sentence whole, and retries when no sentence matched', async () => {
    const queued = queueEpisode(['Кот спит. Кот ест.'], 'phrase');
    writePhrases = async () => [null, [{ text: 'Кот ест.', translation: 'The cat eats.' }]];
    await processNextParagraph(deps);
    expect(
      segments(queued.lessonId)
        .map((s) => s.text)
        .slice(1),
    ).toEqual([
      'Кот спит.',
      'Кот спит.',
      'Кот ест.',
      'The cat eats.',
      'Кот ест.',
      'That is the end of this episode. Thank you for listening.',
    ]);

    queueEpisode(['Кот спит.'], 'phrase');
    writePhrases = async () => [null];
    expect(await processNextParagraph(deps)).toMatchObject({
      state: 'retrying',
      error: 'The model returned no phrases that match the text',
    });
  });
});
