import {
  ankiDeckFor,
  ankiSyncDecksFor,
  saveAnkiDeck,
  saveAnkiSyncDecks,
  subscribeAnkiDecks,
  type AnkiDeckKind,
} from '@/lib/anki-decks';
import { LANGUAGES } from '@/lib/languages';
import type { LanguageCode } from '@/types/language';
import { useActiveLanguage, useEnabledLanguages } from '@/utils/hooks';
import { useMemo, useState, useSyncExternalStore } from 'react';

const FIELD_CLASS =
  'w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:border-ring focus:ring-1 focus:ring-ring focus:outline-none';

const DECK_FIELDS: ReadonlyArray<{ kind: AnkiDeckKind; label: string; hint: string }> = [
  { kind: 'word', label: 'Vocab Deck', hint: 'Deck for word cards and Basic exports' },
  {
    kind: 'cloze',
    label: 'Cloze Practice Deck',
    hint: 'Deck for sentence cards, cloze practice and Cloze exports',
  },
];

export default function AnkiDecks({ connected, decks }: { connected: boolean; decks: string[] }) {
  const activeLang = useActiveLanguage();
  const enabledLanguages = useEnabledLanguages();
  const languages = useMemo<LanguageCode[]>(
    () =>
      enabledLanguages.includes(activeLang.code)
        ? enabledLanguages
        : [activeLang.code, ...enabledLanguages],
    [enabledLanguages, activeLang.code],
  );
  const [pickedLanguage, setPickedLanguage] = useState<LanguageCode | null>(null);
  const language = pickedLanguage ?? activeLang.code;
  const pack = LANGUAGES[language];

  // A string snapshot, so an unchanged store compares equal between renders.
  const snapshot = useSyncExternalStore(
    subscribeAnkiDecks,
    () =>
      JSON.stringify({
        word: ankiDeckFor(pack, 'word'),
        cloze: ankiDeckFor(pack, 'cloze'),
        sync: ankiSyncDecksFor(pack),
      }),
    () => '',
  );
  const {
    word,
    cloze,
    sync: syncDecks,
  } = snapshot
    ? (JSON.parse(snapshot) as { word: string; cloze: string; sync: string[] })
    : { word: '', cloze: '', sync: [] as string[] };
  const deckNames: Record<AnkiDeckKind, string> = { word, cloze };

  const toggleSyncDeck = (deck: string, on: boolean) => {
    saveAnkiSyncDecks(language, on ? [...syncDecks, deck] : syncDecks.filter((d) => d !== deck));
  };

  const listed = connected && decks.length > 0;
  const syncOptions = [...new Set([...decks, ...syncDecks])].sort((a, b) => a.localeCompare(b));

  return (
    <div className="space-y-4" data-testid="anki-decks">
      <div>
        <label className="block text-sm font-medium text-foreground">Language</label>
        <p className="mb-1 text-xs text-muted-foreground">
          Each language has its own decks. Deck names are saved on each device.
        </p>
        <select
          value={language}
          data-testid="anki-deck-language"
          onChange={(e) => setPickedLanguage(e.target.value as LanguageCode)}
          className={FIELD_CLASS}
        >
          {languages.map((code) => (
            <option key={code} value={code}>
              {LANGUAGES[code].name}
            </option>
          ))}
        </select>
      </div>

      {DECK_FIELDS.map(({ kind, label, hint }) => {
        const value = deckNames[kind];
        const options = value && !decks.includes(value) ? [value, ...decks] : decks;
        return (
          <div key={kind}>
            <label className="block text-sm font-medium text-foreground">{label}</label>
            <p className="mb-1 text-xs text-muted-foreground">{hint}</p>
            {listed ? (
              <select
                value={value}
                data-testid={`anki-deck-${kind}`}
                onChange={(e) => saveAnkiDeck(language, kind, e.target.value)}
                className={FIELD_CLASS}
              >
                {options.map((deck) => (
                  <option key={deck} value={deck}>
                    {deck}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={value}
                data-testid={`anki-deck-${kind}`}
                onChange={(e) => saveAnkiDeck(language, kind, e.target.value)}
                placeholder="Deck name"
                className={FIELD_CLASS}
              />
            )}
          </div>
        );
      })}

      <div>
        <label className="block text-sm font-medium text-foreground">Sync reviews from</label>
        <p className="mb-2 text-xs text-muted-foreground">
          Sync with Anki reads the cards you have studied in these decks, and their subdecks, as{' '}
          {pack.name}. It also reads every card Lector added. It never changes Anki.
        </p>
        {syncOptions.length > 0 && (
          <div
            className="max-h-56 space-y-1 overflow-y-auto rounded-md border border-input p-2"
            data-testid="anki-sync-decks"
          >
            {syncOptions.map((deck) => (
              <label key={deck} className="flex items-center gap-2 text-sm text-foreground">
                <input
                  type="checkbox"
                  checked={syncDecks.includes(deck)}
                  onChange={(e) => toggleSyncDeck(deck, e.target.checked)}
                  className="accent-[var(--primary)]"
                />
                <span className="truncate" title={deck}>
                  {deck}
                </span>
              </label>
            ))}
          </div>
        )}
        {!listed && (
          <p className="mt-1 text-xs text-muted-foreground">Connect to Anki to list your decks.</p>
        )}
      </div>
    </div>
  );
}
