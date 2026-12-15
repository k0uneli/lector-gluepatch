import type { LanguageConfig } from '@/types/language';

export type AnkiDeckKind = 'word' | 'cloze';

type DeckPack = Pick<LanguageConfig, 'code' | 'name' | 'native'>;

/** Pre-per-language keys. One value served every language. */
const LEGACY_KEYS: Record<AnkiDeckKind, string> = {
  word: 'lector-anki-deck',
  cloze: 'lector-anki-cloze-deck',
};
const SYNC_DECKS_KEY = 'lector-anki-sync-decks';
const CHANGE_EVENT = 'lector-anki-decks-change';

function storage(): Storage | null {
  return typeof localStorage === 'undefined' ? null : localStorage;
}

function deckKey(kind: AnkiDeckKind, code: string): string {
  return `${LEGACY_KEYS[kind]}:${code}`;
}

export function defaultAnkiDeck(pack: DeckPack, kind: AnkiDeckKind): string {
  return kind === 'word' ? pack.native : `${pack.native}::Cloze`;
}

/** True when the deck name contains the language's native name or a word of its English name. */
export function deckNamesLanguage(deck: string, pack: DeckPack): boolean {
  const name = deck.toLocaleLowerCase();
  if (name.includes(pack.native.toLocaleLowerCase())) return true;
  return pack.name
    .toLowerCase()
    .split(/\s+/)
    .some((word) => word.length >= 4 && name.includes(word));
}

/** The saved deck for this language. A legacy global deck counts only when its name names the language. */
export function savedAnkiDeck(pack: DeckPack, kind: AnkiDeckKind): string | null {
  const store = storage();
  if (!store) return null;
  const own = store.getItem(deckKey(kind, pack.code));
  if (own) return own;
  const legacy = store.getItem(LEGACY_KEYS[kind]);
  return legacy && deckNamesLanguage(legacy, pack) ? legacy : null;
}

export function ankiDeckFor(pack: DeckPack, kind: AnkiDeckKind): string {
  return savedAnkiDeck(pack, kind) ?? defaultAnkiDeck(pack, kind);
}

function announceChange(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGE_EVENT));
}

/** For useSyncExternalStore: fires on a save here or in another tab. */
export function subscribeAnkiDecks(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

export function saveAnkiDeck(code: string, kind: AnkiDeckKind, deck: string): void {
  storage()?.setItem(deckKey(kind, code), deck);
  announceChange();
}

/** Decks the review sync reads for this language. Unset means the language's word and cloze decks. */
export function ankiSyncDecksFor(pack: DeckPack): string[] {
  const raw = storage()?.getItem(`${SYNC_DECKS_KEY}:${pack.code}`);
  if (raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((d): d is string => typeof d === 'string');
    } catch {
      // A corrupt value falls back to the default below.
    }
  }
  const decks = [savedAnkiDeck(pack, 'word'), savedAnkiDeck(pack, 'cloze')].filter(
    (deck): deck is string => !!deck,
  );
  return [...new Set(decks)];
}

export function saveAnkiSyncDecks(code: string, decks: string[]): void {
  storage()?.setItem(`${SYNC_DECKS_KEY}:${code}`, JSON.stringify(decks));
  announceChange();
}
