import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ankiDeckFor,
  ankiSyncDecksFor,
  deckNamesLanguage,
  saveAnkiDeck,
  saveAnkiSyncDecks,
} from './anki-decks';
import { getLanguageConfig } from './languages';

const ru = getLanguageConfig('ru');
const el = getLanguageConfig('el');
const zh = getLanguageConfig('zh');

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

describe('deckNamesLanguage', () => {
  it('matches the English name, a word of it, or the native name', () => {
    expect(deckNamesLanguage('Russian(from reading)', ru)).toBe(true);
    expect(deckNamesLanguage('Chinese(from reading)', zh)).toBe(true);
    expect(deckNamesLanguage('Ελληνικά::Λέξεις', el)).toBe(true);
    expect(deckNamesLanguage('Greek(from reading)', ru)).toBe(false);
  });
});

describe('ankiDeckFor', () => {
  it('defaults to the native name, and the native name with ::Cloze', () => {
    expect(ankiDeckFor(ru, 'word')).toBe('Русский');
    expect(ankiDeckFor(ru, 'cloze')).toBe('Русский::Cloze');
  });

  it('keeps one deck per language', () => {
    saveAnkiDeck('ru', 'word', 'Russian(from reading)');
    saveAnkiDeck('el', 'word', 'Greek(from reading)');
    expect(ankiDeckFor(ru, 'word')).toBe('Russian(from reading)');
    expect(ankiDeckFor(el, 'word')).toBe('Greek(from reading)');
  });

  it('uses a legacy global deck only for the language it names', () => {
    store.set('lector-anki-deck', 'Russian(from reading)');
    expect(ankiDeckFor(ru, 'word')).toBe('Russian(from reading)');
    expect(ankiDeckFor(el, 'word')).toBe('Ελληνικά');
  });
});

describe('ankiSyncDecksFor', () => {
  it('defaults to the saved word and cloze decks, without repeats', () => {
    expect(ankiSyncDecksFor(ru)).toEqual([]);
    saveAnkiDeck('ru', 'word', 'Russian(from reading)');
    saveAnkiDeck('ru', 'cloze', 'Russian(from reading)');
    expect(ankiSyncDecksFor(ru)).toEqual(['Russian(from reading)']);
  });

  it('returns the saved list, and ignores a corrupt value', () => {
    saveAnkiSyncDecks('ru', ['Russian 3000']);
    expect(ankiSyncDecksFor(ru)).toEqual(['Russian 3000']);
    store.set('lector-anki-sync-decks:ru', '{oops');
    expect(ankiSyncDecksFor(ru)).toEqual([]);
  });

  it('works without localStorage', () => {
    vi.unstubAllGlobals();
    expect(ankiSyncDecksFor(ru)).toEqual([]);
    expect(ankiDeckFor(ru, 'word')).toBe('Русский');
  });
});
