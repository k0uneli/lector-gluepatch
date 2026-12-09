# Anki domain

This domain pushes cards out. It also writes the state of reviews back to Lector. Three transports exist. The Lector Sync add-on is the recommended transport. AnkiConnect is the legacy transport.

The add-on is on AnkiWeb as [Lector Sync](https://ankiweb.net/shared/info/1098736891). The add-on code is `1098736891`. AnkiConnect stays available for a local self-host until Lector retires it.

`useAnkiTransport` in `src/lib/anki-transport.ts` chooses the path. Cloud always uses `addon`. Self-host reads `settings.ankiTransport`. The self-host default is still `ankiconnect`. The value `server` is AnkiConnect through the API: `useAnkiTransport` reports it as `ankiconnect`, and `anki.ts` sends each call to `POST /api/anki`, which forwards it to `ANKI_CONNECT_URL`. Settings reads the raw value with `useAnkiTransportSetting`.

## Push to Anki

**App domain:** Anki

Sources: reader drawer, vocab export, practice drawer, practice feedback, transcript line button.

```mermaid
flowchart TD
  add[Add word or cloze] --> transport{ankiTransport}
  transport -->|ankiconnect| format{Card format for language?}
  format -->|no| anki[anki.ts addWordCard / addClozeCard]
  format -->|yes| custom[anki.ts addFormattedNote]
  custom --> tts["POST /api/tts, then storeMediaFile"]
  tts --> http
  anki --> http["addNote: POST ankiConnectUrl, or POST /api/anki when ankiTransport is server"]
  http --> mark[markVocabPushedToAnki]
  transport -->|addon| queue[queueForAnki]
  queue --> post["POST /api/anki/queue"]
  post --> pending[anki_pending]
  pending --> addon[Add-on GET /api/anki/pending]
  addon --> ack["POST /api/anki/ack"]
```

### Key files

| Role | Path | Function |
| --- | --- | --- |
| Transport | `src/lib/anki-transport.ts` | `useAnkiTransport` |
| AnkiConnect (legacy) | `src/lib/anki.ts` | `addWordCard`, `addClozeCard`, `addBasicCard`, `addFormattedNote`, `ankiRequest` |
| Card formats | `src/lib/anki-formats.ts` | `loadAnkiNoteFormats`, `activeNoteFormat`, `renderNoteFields` |
| Card format settings | `src/app/settings/components/AnkiCardFormats/index.tsx` | `AnkiCardFormats` |
| Transcript line | `src/components/AddLineToAnki/index.tsx` | `AddLineToAnki` |
| Line clip | `api/src/routes/lessons.ts`, `api/src/lib/audio-clip.ts` | `GET /:id/clip`, `cutAudioClip` |
| Queue | `src/lib/anki-queue.ts` | `queueForAnki` |
| Reader | `src/app/read/[bookId]/page.tsx` | `addWordToAnki`, `addClozeToAnki`, `addLineToAnki` |
| Practice | `src/app/practice/add-word-to-anki.ts` | `addPracticeWordToAnki` |
| Vocab | `src/app/vocab/page.tsx` | `handleExportToAnki` |
| Settings | `src/app/settings/components/AnkiSettings/index.tsx` | `AnkiSettings` |
| API | `api/src/routes/anki.ts` | `POST /queue`, `GET /pending`, `POST /ack` |
| Protocol | `api/src/lib/anki-protocol.ts` | `addonProtocol` |
| Add-on | `anki-addon/lector/sync.py` | `apply_pending`, `_upsert_note` |
| Note types | `anki-addon/lector/notetypes.py` | `ensure_models` |

### Branches

- Cloze that cannot wrap the target word fails at queue or at `addClozeCard`.
- Re-queue bumps `anki_pending.version`. An ack that is stale cannot remove the new row.
- When the reader has a `WordSource`, transcript source fields are present.
- The add-on upserts by `LectorId`. The browser uses note types Basic and Cloze with tag `lector`.
- On AnkiConnect, `settings.ankiNoteFormats` can set a word card and a sentence card for each language. Each card uses any note type, and maps its fields to Word, Sentence, Sentence (cloze), Definition, Definition #2, Image, or Pronunciation. The add-on transport ignores this setting.
- A Pronunciation field gets server TTS through `storeMediaFile`. With no server voice, the note is added and the field stays empty.
- A Sentence audio field gets the whole sentence. When the word came from an audio or video transcript line, that is the line's clip from `GET /api/lessons/:id/clip`. Otherwise it is server TTS of the sentence.
- A sentence card without a Sentence (cloze) field is not a cloze. The reader then makes the target word optional.
- A transcript line button (AnkiConnect only) sends the line to the sentence card, with the AI phrase translation. `GET /api/lessons/:id/clip` cuts the line from the uploaded audio or video with ffmpeg, as MP3. A YouTube lesson has no media file, so it uses server TTS.
- In cloze practice, the drawer adds the looked-up word as a word card, built from the full sentence, never the blanked one. The word gets a level1 vocab entry when it has none. The feedback adds the sentence after any answer, correct or not.
- A line has no target word. A cloze sentence format falls back to a Basic card. Line cards carry the tag `lector-sentence`, not `lector`, so `collectAnkiReviews` never reads them.
- `POST /api/anki` forwards one allowlisted AnkiConnect action to `ANKI_CONNECT_URL`. The `server` transport uses it for every call. `storeMediaFile` passes only with inline `data`, never `path` or `url`. After `addNote` the API asks Anki to sync.
- In the `server` transport, `/sync-reviews` reads `ANKI_CONNECT_URL` and ignores the `ankiConnectUrl` setting.

### Tables

`vocab` columns `pushedToAnki` and `ankiNoteId`, plus `anki_pending` and `settings`. Token scopes are `anki:read` and `anki:write` on `api_tokens`.

### Tests

`e2e/reader-anki.spec.ts`, `e2e/vocab-anki-export.spec.ts`, `e2e/anki-addon.spec.ts`, `e2e/anki-card-formats.spec.ts`, `e2e/transcript-line-anki.spec.ts`, `e2e/practice-anki.spec.ts`.

## Sync Anki reviews

**App domain:** Anki

Two writers: vocab state, and heatmap day counts.

```mermaid
flowchart TD
  sync[Sync] --> transport{Transport}
  transport -->|ankiconnect vocab| cards[anki.ts collectAnkiReviews]
  cards --> states["POST /api/anki/sync-states"]
  states --> reconcile[reconcileReviewItems]
  reconcile --> vocab[vocab and knownWords]
  transport -->|ankiconnect heatmap| days["POST /api/anki/sync-reviews"]
  days --> ankiConnect[getNumCardsReviewedByDay]
  transport -->|addon| reviews["POST /api/anki/reviews"]
  reviews --> reconcile
  reviews --> heatmap[upsertAnkiReviewDays]
```

| Role | Path | Function |
| --- | --- | --- |
| Client | `src/lib/anki.ts` | `collectAnkiReviews`, `syncAnkiStates`, `ankiCardToState` |
| Vocab page | `src/app/vocab/page.tsx` | `handleSyncWithAnki` |
| Stats | `src/app/stats/page.tsx` | `syncAnkiReviews` |
| Client | `src/lib/data-layer.ts` | `syncAnkiReviews` |
| API | `api/src/routes/anki.ts` | `POST /sync-states`, `POST /reviews`, `POST /sync-reviews`, `reconcileReviewItems` |
| Add-on | `anki-addon/lector/sync.py` | `post_reviews`, `flush_reviews` |

For a note type in `settings.ankiNoteFormats`, `collectAnkiReviews` reads the word from the field mapped to Word. A card of that note type with an empty Word field is skipped.

The AnkiConnect sync reads Anki with `findCards` and `cardsInfo` only. It never writes to Anki. The browser sends one item per card, and the server finds each card's language:

1. The card's note ID equals a vocab row's `ankiNoteId`. The card takes that row and its language.
2. The card carries a `lector-<code>` tag. Lector adds that tag to each new word, basic and cloze card. The client asks `findCards` once per enabled language.
3. The word is in the vocab of exactly one language.

Otherwise the card is skipped, and the toast counts it. A skipped card is never imported into the active language. The add-on's `POST /reviews` keeps its contract: an item without `lang` goes to the active language.

Upgrade only. The path never demotes and never touches `ignored`. New Anki cards (`type === 0`) skip. Map: Learning to `level1`, Relearning to `level2`, Young to `level4`, Mature to `known`.

Unreachable AnkiConnect on `/sync-reviews` returns `{ connected: false, synced: 0 }` and does not wipe data.

Tests: `e2e/vocab-anki-sync.spec.ts`, `e2e/anki-stats.spec.ts`.
