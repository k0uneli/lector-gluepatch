import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addFormattedNote,
  addSentenceCard,
  ankiDeckQuery,
  collectAnkiReviews,
  collectAnkiReviewsByLanguage,
  SENTENCE_CARD_TAG,
} from './anki';
import type { AnkiNoteFormats } from './anki-formats';

interface AnkiBody {
  action: string;
  params?: Record<string, unknown>;
}

const REVIEWED = { type: 2, interval: 30, deckName: 'Russian', note: 1 };

function stubServers(
  formats: AnkiNoteFormats,
  cards: unknown[],
  addNoteError: string | null = null,
  ttsVoice = false,
) {
  const ankiCalls: AnkiBody[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/settings/ankiConnectUrl')) return Response.json(null);
    if (url.endsWith('/api/settings/ankiTransport')) return Response.json(null);
    if (url.endsWith('/api/settings/enabledLanguages')) return Response.json(['ru', 'el']);
    if (url.endsWith('/api/settings/ankiNoteFormats')) return Response.json(formats);
    if (url.endsWith('/api/tts')) {
      const { text } = JSON.parse(String(init?.body)) as { text: string };
      return Response.json(
        ttsVoice
          ? { audioContent: btoa(encodeURIComponent(text)), contentType: 'audio/mp3' }
          : { error: 'no voice', fallback: true },
      );
    }
    const body = JSON.parse(String(init?.body)) as AnkiBody;
    ankiCalls.push(body);
    const query = String(body.params?.query ?? '');
    const tagged = query.match(/^tag:lector-(\w+)$/);
    const results: Record<string, unknown> = {
      findCards: tagged
        ? (cards as Array<{ cardId: number; tag?: string }>)
            .filter((card) => card.tag === tagged[1])
            .map((card) => card.cardId)
        : cards.map((_, i) => i + 1),
      cardsInfo: cards,
      createDeck: 1,
      storeMediaFile: body.params?.filename,
      addNote: 42,
    };
    if (body.action === 'addNote' && addNoteError) {
      return Response.json({ result: null, error: addNoteError });
    }
    return Response.json({ result: results[body.action] ?? null, error: null });
  });
  vi.stubGlobal('fetch', fetchMock);
  return ankiCalls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('collectAnkiReviews', () => {
  it('reads the mapped word field, and skips a configured card with no word', async () => {
    stubServers(
      {
        ru: {
          word: { modelName: 'Mining', fields: { Word: 'word', Sentence: 'sentence' } },
          sentence: { modelName: 'Sentences', fields: { Front: 'sentence' } },
        },
      },
      [
        {
          ...REVIEWED,
          cardId: 1,
          modelName: 'Mining',
          fields: {
            Word: { value: 'кот', order: 0 },
            Sentence: { value: 'Мой <b>кот</b>', order: 1 },
          },
        },
        {
          ...REVIEWED,
          cardId: 2,
          modelName: 'Sentences',
          fields: { Front: { value: 'Кошка спит на диване', order: 0 } },
        },
        {
          ...REVIEWED,
          cardId: 3,
          modelName: 'Basic',
          fields: { Front: { value: '<b>дом</b>', order: 0 }, Back: { value: 'house', order: 1 } },
        },
      ],
    );

    const items = await collectAnkiReviews();
    expect(items.map((item) => item.word).sort()).toEqual(['дом', 'кот']);
    expect(items.find((item) => item.word === 'кот')?.sentence).toBe('Мой кот');
  });

  it('takes the language from the card tag, sends the note id, and leaves out New cards', async () => {
    const calls = stubServers({}, [
      {
        ...REVIEWED,
        cardId: 1,
        note: 501,
        tag: 'el',
        modelName: 'Basic',
        fields: { Front: { value: '<b>σπίτι</b>', order: 0 } },
      },
      {
        ...REVIEWED,
        cardId: 2,
        note: 502,
        modelName: 'Basic',
        fields: { Front: { value: '<b>дом</b>', order: 0 } },
      },
      {
        ...REVIEWED,
        type: 0,
        interval: 0,
        cardId: 3,
        note: 503,
        tag: 'ru',
        modelName: 'Basic',
        fields: { Front: { value: '<b>кот</b>', order: 0 } },
      },
    ]);

    const items = await collectAnkiReviews();
    expect(items).toEqual([
      expect.objectContaining({ noteId: 501, word: 'σπίτι', lang: 'el', type: 2, interval: 30 }),
      expect.objectContaining({ noteId: 502, word: 'дом' }),
    ]);
    expect(items[1]).not.toHaveProperty('lang');
    expect(new Set(calls.map((call) => call.action))).toEqual(new Set(['findCards', 'cardsInfo']));
  });
});

describe('collectAnkiReviewsByLanguage with sync decks', () => {
  function stubDecks(
    cards: Array<Record<string, unknown> & { cardId: number }>,
    lectorIds: number[],
  ) {
    const queries: string[] = [];
    const store = new Map<string, string>([
      ['lector-anki-sync-decks:ru', JSON.stringify(['Russian 3000', 'Shared'])],
      ['lector-anki-sync-decks:el', JSON.stringify(['Greek(from reading)', 'Shared'])],
    ]);
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith('/api/settings/enabledLanguages')) return Response.json(['ru', 'el']);
        if (url.includes('/api/settings/')) return Response.json(null);
        const body = JSON.parse(String(init?.body)) as AnkiBody;
        if (body.action === 'cardsInfo') {
          const asked = new Set(body.params?.cards as number[]);
          return Response.json({ result: cards.filter((c) => asked.has(c.cardId)), error: null });
        }
        const query = String(body.params?.query ?? '');
        queries.push(query);
        const deck = query.match(/^"deck:(.+?)"/)?.[1];
        const result = deck
          ? cards.filter((c) => c.deckName === deck).map((c) => c.cardId)
          : query.startsWith('(tag:lector')
            ? lectorIds
            : [];
        return Response.json({ result, error: null });
      }),
    );
    return queries;
  }

  it('reads sync decks, takes the language from the deck, and counts per language', async () => {
    const queries = stubDecks(
      [
        {
          ...REVIEWED,
          cardId: 1,
          deckName: 'Russian 3000',
          modelName: 'zz Russian frequency deck',
          fields: {
            Russian: { value: 'бросать/бросить что?', order: 0 },
            'English (Simplified Translation)': { value: 'to throw', order: 1 },
          },
        },
        {
          ...REVIEWED,
          cardId: 2,
          deckName: 'Greek(from reading)',
          modelName: 'vocabsieve-notes-with-url',
          fields: {
            Word: { value: 'τελικός', order: 0 },
            Sentence: { value: 'Στην <b>τελική</b> ευθεία', order: 1 },
            Definition: { value: 'final', order: 2 },
          },
        },
        {
          ...REVIEWED,
          cardId: 3,
          deckName: 'Shared',
          modelName: 'Basic',
          fields: { Front: { value: '<b>дом</b>', order: 0 } },
        },
      ],
      [],
    );

    const { items, cardsByLanguage } = await collectAnkiReviewsByLanguage();
    expect(items).toEqual([
      expect.objectContaining({ word: 'бросать', lang: 'ru', translation: 'to throw' }),
      expect.objectContaining({
        word: 'τελικός',
        lang: 'el',
        sentence: 'Στην τελική ευθεία',
        translation: 'final',
      }),
      expect.objectContaining({ word: 'дом' }),
    ]);
    expect(items[2]).not.toHaveProperty('lang');
    expect(cardsByLanguage).toEqual({ ru: 1, el: 1, unknown: 1 });
    expect(queries).toContain('"deck:Russian 3000" -is:new -tag:lector-sentence');
  });

  it('escapes Anki search characters in a deck name', () => {
    expect(ankiDeckQuery('My "best"_deck*')).toBe('"deck:My \\"best\\"\\_deck\\*"');
  });
});

describe('addSentenceCard', () => {
  it('puts the stored clip on the front and keeps the card out of the word sync', async () => {
    const calls = stubServers({}, []);

    const result = await addSentenceCard('Russian', 'Кошка спит.', 'The cat sleeps.', '', {
      language: 'ru',
      clip: { data: 'SUQz', filename: 'lector-clip-l1-1000-2000.mp3' },
    });

    expect(result).toEqual({ noteId: 42, audioFailed: false });
    expect(calls.find((c) => c.action === 'storeMediaFile')?.params).toEqual({
      data: 'SUQz',
      filename: 'lector-clip-l1-1000-2000.mp3',
    });
    const note = calls.find((c) => c.action === 'addNote')?.params?.note as {
      fields: Record<string, string>;
      tags: string[];
    };
    expect(note.fields.Front).toBe(
      '<bdi>Кошка спит.</bdi><br>[sound:lector-clip-l1-1000-2000.mp3]',
    );
    expect(note.fields.Back).toBe('The cat sleeps.');
    expect(note.tags).toEqual([SENTENCE_CARD_TAG]);
    expect(note.tags).not.toContain('lector');
  });

  it('adds the card without audio when there is no clip and no server voice', async () => {
    const calls = stubServers({}, []);

    const result = await addSentenceCard('Russian', 'Кошка спит.', 'The cat sleeps.', '', {
      language: 'ru',
    });

    expect(result.audioFailed).toBe(true);
    expect(calls.some((c) => c.action === 'storeMediaFile')).toBe(false);
    const note = calls.find((c) => c.action === 'addNote')?.params?.note as {
      fields: Record<string, string>;
    };
    expect(note.fields.Front).toBe('<bdi>Кошка спит.</bdi>');
  });
});

describe('addFormattedNote', () => {
  const format = {
    modelName: 'vocabsieve-notes-with-url',
    fields: { Word: 'word' as const, Sentence: 'sentence' as const },
  };
  const line = {
    word: '',
    sentence: 'Кошка спит.',
    definition: 'The cat sleeps.',
    definition2: '',
  };

  it('explains an empty first field instead of passing on Anki’s message', async () => {
    stubServers({}, [], 'cannot create note because it is empty');

    await expect(
      addFormattedNote(
        'Russian',
        { ...format, fields: { Definition2: 'definition2' as const } },
        line,
        {
          audioText: '',
          language: 'ru',
        },
      ),
    ).rejects.toThrow(
      "Anki rejected the note: the first field of 'vocabsieve-notes-with-url' is empty.",
    );
  });

  it('passes other AnkiConnect errors through unchanged', async () => {
    stubServers({}, [], 'model was not found: vocabsieve-notes-with-url');

    await expect(
      addFormattedNote('Russian', format, line, { audioText: '', language: 'ru' }),
    ).rejects.toThrow('AnkiConnect error: model was not found: vocabsieve-notes-with-url');
  });
});

describe('addFormattedNote audio slots', () => {
  const format = {
    modelName: 'Mining',
    fields: {
      Word: 'word' as const,
      Sentence: 'sentence' as const,
      Pronunciation: 'audio' as const,
      SentenceAudio: 'sentenceAudio' as const,
    },
  };
  const card = { word: 'кот', sentence: 'Мой кот спит.', definition: 'cat', definition2: '' };
  const clip = { data: 'SUQz', filename: 'lector-clip-l1-1000-3000.mp3' };

  const noteFields = (calls: AnkiBody[]) =>
    (calls.find((c) => c.action === 'addNote')?.params?.note as { fields: Record<string, string> })
      .fields;
  const stored = (calls: AnkiBody[]) =>
    calls.filter((c) => c.action === 'storeMediaFile').map((c) => c.params?.filename);

  it('puts the word TTS in Pronunciation and the line clip in Sentence audio', async () => {
    const calls = stubServers({}, [], null, true);

    const result = await addFormattedNote('Russian', format, card, {
      audioText: 'кот',
      sentenceClip: clip,
      language: 'ru',
    });

    expect(result.audioFailed).toBe(false);
    const files = stored(calls);
    expect(files).toHaveLength(2);
    expect(files[0]).toMatch(/^lector-ru-[0-9a-f]{8}\.mp3$/);
    expect(files[1]).toBe(clip.filename);
    expect(noteFields(calls).Pronunciation).toBe(`[sound:${files[0]}]`);
    expect(noteFields(calls).SentenceAudio).toBe(`[sound:${clip.filename}]`);
  });

  it('uses TTS of the whole sentence when there is no clip', async () => {
    const calls = stubServers({}, [], null, true);

    await addFormattedNote('Russian', format, card, { audioText: 'кот', language: 'ru' });

    const files = stored(calls);
    expect(files).toHaveLength(2);
    expect(files[0]).not.toBe(files[1]);
    expect(noteFields(calls).SentenceAudio).toBe(`[sound:${files[1]}]`);
  });

  it('stores one file when both slots get the same clip', async () => {
    const calls = stubServers({}, [], null, true);

    await addFormattedNote(
      'Russian',
      format,
      { ...card, word: '' },
      {
        audioText: card.sentence,
        clip,
        sentenceClip: clip,
        language: 'ru',
      },
    );

    expect(stored(calls)).toEqual([clip.filename]);
    expect(noteFields(calls).Pronunciation).toBe(`[sound:${clip.filename}]`);
    expect(noteFields(calls).SentenceAudio).toBe(`[sound:${clip.filename}]`);
  });

  it('reports missing audio when a slot gets no voice', async () => {
    const calls = stubServers({}, []);

    const result = await addFormattedNote('Russian', format, card, {
      audioText: 'кот',
      sentenceClip: clip,
      language: 'ru',
    });

    expect(result.audioFailed).toBe(true);
    expect(noteFields(calls).Pronunciation).toBe('');
    expect(noteFields(calls).SentenceAudio).toBe(`[sound:${clip.filename}]`);
  });
});
