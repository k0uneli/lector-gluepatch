# Lector

Lector is a language-learning reader. It is an open-source alternative to
LingQ and Clozemaster. Use [Lector Cloud](https://app.lector.dev), or self-host
it with one Docker Compose file.

Import the text that you want to read. Tap a word for a translation. Save it.
Practise it. Send it to Anki. A self-host stores data in one SQLite file.

[Try the hosted app](https://app.lector.dev) · [Docs](https://lector.dev) · [Discord](https://discord.gg/XBEnx2ZWd5)

[![License](https://img.shields.io/badge/license-AGPL%20v3-blue?style=flat-square)](LICENSE)
[![Self-hosted](https://img.shields.io/badge/self--hosted-yes-orange?style=flat-square)](https://lector.dev)
[![Release](https://img.shields.io/github/v/release/heuwels/lector?style=flat-square)](https://github.com/heuwels/lector/releases)

![The Lector reader with colour-coded word states](https://lector.dev/images/reader.png)

A local dictionary covers common words with no API key.

Optional local models run through the bundled Ollama service.

Optional cloud models cover rare words and the tutor.

| App | Host | Database | Anki |
| --- | --- | --- | --- |
| **Lector** | Lector Cloud, or one Compose file | SQLite | Two-way (beta) |
| [LingQ](https://lector.dev/vs/lingq/) | Hosted only | Cloud | File export |
| [Clozemaster](https://lector.dev/vs/clozemaster/) | Hosted only | Cloud | No documented export |
| [Lute](https://lector.dev/vs/lute/) | pip, Docker, or source | Local files | One-way AnkiConnect |
| [LinguaCafe](https://lector.dev/vs/linguacafe/) | Four Compose services | MySQL | One-way AnkiConnect |

Full pages live at [lector.dev/vs](https://lector.dev/vs/).

## Quick start

You need Docker and Docker Compose.

```bash
git clone https://github.com/heuwels/lector.git
cd lector
docker compose up -d
```

Open [http://localhost:3400](http://localhost:3400).

The UI listens on port 3400. The API listens on port 3457. The browser calls the API directly, so both ports must be reachable.

If the browser is not on the server, set `API_URL` to the origin that the browser uses for the API. Example: `http://192.168.1.10:3457`.

Speech input on a phone needs HTTPS. For HTTPS on a home network with no domain, see [HTTPS on a home network](deploy/README.md#https-on-a-home-network).

```bash
# optional: cloud translation for rare words
export ANTHROPIC_API_KEY=sk-ant-...
docker compose up -d
```

The image is `registry.lector.dev/lector:latest`. That is our own address in
front of GitHub's registry, and pulling through it is the only way we have any
idea how many installs exist — GitHub publishes no pull statistics. No IP
address is stored; the [privacy policy](https://lector.dev/privacy/) explains
what is recorded and how. To stay out of those numbers, pull
`ghcr.io/heuwels/lector:latest` instead — it is the identical image, and both
Compose files carry it as a commented-out line.

A production Compose file with health checks lives in [`deploy/`](deploy/). Full
environment notes live in [`deploy/README.md`](deploy/README.md).

If you do not want to run a server, use the hosted app at [app.lector.dev](https://app.lector.dev). Paid plans start at $5 per month.

## Features

- **Reader.** Import a file or a stream. Each word has a state: new, learning, or known. Tap a word for a translation. When the dictionary has the word's forms, a button in the definition opens its declension or conjugation table. The reader accepts:

  - an EPUB file
  - a Markdown file
  - a web article
  - pasted text
  - a YouTube transcript
  - a podcast

- **Cloze practice.** Frequency-ordered sentences. Choose an answer from a list, type the missing word, or say it. Voice mode shows each word as the speech model hears it. Voice mode is for self-hosted installs. Spaced repetition (SRS) with mastery levels. Russian and Greek have two grammar drills. In the first, you type only the case or verb ending. In the second, you see the dictionary form and write the form that the sentence needs. Russian verbs show both aspects, for example читать / прочитать. The drills need the language's dictionary. The English translation of each sentence is hidden until you click it.
- **Forms.** A grammar drill for Russian and Greek with no sentence. You see a noun or verb in its dictionary form and a case or tense, for example "genitive plural". Type or say that form. The words come from your vocabulary first, then from the most common words. After each answer you can open the full table. Forms needs the language's dictionary.
- **Recall.** A daily challenge. You translate English sentences into your target language, 10 a day by default. The sentences use words from your vocabulary. The AI writes the sentences and grades your answers, and you can change a grade. A correct answer moves its words up one level. A wrong answer moves them down. Recall needs an AI provider.
- **Daily reading.** A new text each day, written from the words that you marked. In Settings, set the length (200 words by default) and the percentage of new words (5% by default). The text opens in the reader and stays in your library. After you read, you can answer comprehension questions about the text, in the language or in English. The AI checks your answers, and your answers are saved in your library next to the text. Daily reading needs an AI provider.
- **Conversation.** Talk with an AI partner in your target language. Speak into the microphone or type. The partner uses the words that you marked. Tap a word in any message for its definition, and add it to Anki. Turn on corrections to see the mistakes in your own messages marked in red, with an explanation. Conversations are saved, so you can go back to them. You can listen to a whole conversation as one recording of your voice and the partner's voice, and you can delete that recording or the conversation. In Settings, set the most new words a reply can use (3% by default), the voice that reads replies (Google Cloud, a local speech server such as Chatterbox, or ElevenLabs), and whether a spoken reply ends when you press stop or after a pause, and how long that pause is (2.5 seconds by default). Speech input is for self-hosted installs. Conversation needs an AI provider.
- **Podcast.** Make an episode from a chapter of a book, in the style of a slow-reading podcast. Each sentence is read slowly, then the narrator explains in English the words that you have not learned yet, with grammar and figures of speech. Each paragraph ends with a reading at normal speed, then an English translation. Simple mode in Settings makes a shorter episode: each sentence is read, then its English translation, then the sentence again. Phrase mode does the same a few words at a time: each phrase is read, then its English translation, then the phrase again. Set the number of words per phrase in Settings (about 4 by default). In both modes, a switch in Settings adds a recap: at the end of each paragraph, the whole paragraph is read at normal speed, then its English translation. The episode plays as a listen-along lesson, so you can look up and save words from its transcript. Each book is a private podcast feed for a phone app on a self-hosted install. The script needs an AI provider. The voice uses Google Cloud, a local speech server on your own GPU, or ElevenLabs.
- **Vocabulary.** Save words as you read. Track known and learning states. Save phrases as well as single words.
- **Anki.** The [Lector Sync add-on](https://ankiweb.net/shared/info/1098736891) on AnkiWeb is the recommended integration. The add-on code is `1098736891`. Cloud mode and a remote HTTPS self-host always use it. A local self-host can instead push cards to AnkiConnect, from the browser or through the Lector server. Through the server, a phone adds cards to the Anki next to the server. Reviews in Anki can raise word levels in Lector. Sync with Anki on the Vocabulary page reads Anki and does not change it. Each card updates its word in that card's own language.
- **Tutor and journal.** Ask grammar questions in plain language. Write in the target language. The tutor returns corrections. Use the Claude API or a local model.
- **Listen.** Optional text-to-speech (TTS). YouTube captions stay timestamped. A podcast upload can become a transcript and a listen-along lesson. A YouTube video or an uploaded video shows subtitles in the player, with an AI English translation above them. You can show a transcript in the original language, in English, or in both. The transcript can scroll with the playback. English needs an AI provider.
- **Data.** SQLite on your server. Export and restore from Settings. The self-host does not need a cloud account.

## Languages

Language packs ship for:

- Afrikaans
- Bengali
- Czech
- Dutch
- Esperanto
- Finnish
- French
- German
- Greek
- Hindi
- Hungarian
- Indonesian
- Italian
- Japanese
- Koine Greek
- Korean
- Latin
- Mandarin Chinese
- Norwegian
- Polish
- Portuguese
- Russian
- Spanish
- Swedish
- Turkish
- Ukrainian

A pack includes a dictionary, frequency data, and cloze sentences. Japanese and Korean have a dictionary. They do not have a cloze bank yet. The reader still works for a language with no pack. Depth is lower without a pack.

The language picker lists only the languages that you study. Open the picker and select **Add a language** to start another one. Open Settings, then Languages, to add a language or to remove one from the list. A language that you remove keeps its words, texts, and cards.

The image holds no dictionaries. Lector downloads the dictionary for a language when you add that language. It keeps the file in the `lector-dict` volume, so an image update does not remove it. The download runs in the background. The language works at once, because a word with no dictionary entry yet goes to the AI lookup.

The `ghcr.io/heuwels/lector:full` tag holds every dictionary. It is about 2.6 GB larger. Use it for an air-gapped install. Set `DICT_FETCH=0` with it.

Afrikaans was the first pack. It remains the most complete reference set. It is not the product. The product is the reader for any language that you study.

See [lector.dev/docs/languages](https://lector.dev/docs/languages/) for pack status.

## Anki

Three transports exist. Open Settings, then Anki Integration, then Connection.

**AnkiConnect for a local self-host.** The browser talks to AnkiConnect on `localhost:8765`. Install the [AnkiConnect add-on](https://ankiweb.net/shared/info/2055492159). Allow your app origin:

```json
{
  "webCorsOriginList": ["http://localhost:3400", "http://localhost:3456"]
}
```

**AnkiConnect through the server, for a phone or another device.** Select AnkiConnect (server). The browser sends each AnkiConnect call to the Lector API, and the API sends it to `ANKI_CONNECT_URL`. Each device then adds cards to that Anki. Set the decks on each device. In Docker, `localhost` is the container. Set `ANKI_CONNECT_URL` to an address of the host that the container can reach. AnkiConnect listens only on `127.0.0.1` by default, so forward a port to it or change `webBindAddress`.

**Lector Sync add-on for cloud mode or a remote HTTPS self-host.** A page on HTTPS cannot call `localhost` on the computer that runs Anki. The add-on runs inside Anki Desktop. It pulls queued cards onto `Lector` note types. It writes review states back to Lector. Point `api_url` at your Lector origin.

**Decks with AnkiConnect.** Open Settings, then Anki Integration. Select a language. Then select its Vocab Deck for word cards and its Cloze Practice Deck for sentence cards. Each language keeps its own decks. Under Sync reviews from, select the decks that Sync with Anki reads for that language, such as a premade frequency deck. Sync with Anki reads the cards that you studied in those decks and every card that Lector added. It does not change Anki. It gives each card the language of its deck.

**Your own note types with AnkiConnect.** Open Settings, then Anki Integration, then Card formats. Select a language and a card. The word card is for one word. The sentence card is for a phrase or a sentence that you select. Select a note type, then select a Lector value for each field. The values are Word, Sentence, Sentence (cloze), Definition, Definition #2, Image, Pronunciation, and Sentence audio. Pronunciation adds audio from the server voice. Sentence audio adds the whole sentence. When you add a word from an audio or video lesson, Sentence audio is the clip of that line. A sentence card is a cloze card only when a field uses Sentence (cloze). The Lector Sync add-on always uses the `Lector` note types.

**Transcript lines with AnkiConnect.** In a video, YouTube, or listen-along transcript, move the pointer over a line. Click the plus button to add the line as a sentence card. The AI translation goes into Definition. For an uploaded audio or video file, the server cuts the line from the file with ffmpeg, and the clip goes into Pronunciation. A YouTube line uses the server voice.

**Cloze practice.** Click a word to open its definition, then click Add to Anki to add a word card. After you answer, Add to Anki adds the sentence. The sentence button shows for a correct answer and for an incorrect answer.

## Configuration

If you want a file, copy `.env.example` to `.env`. Compose also reads the process environment.

| Variable | Purpose |
| --- | --- |
| `ANTHROPIC_API_KEY` | Cloud translation and tutor. Optional. The local dictionary covers common words. |
| `API_URL` | Browser-facing API origin. Required when the browser is not on the server. |
| `LECTOR_MODE` | `selfhost` (default, one user, no login) or `cloud` (accounts). |
| `LLM_PROVIDER` | `anthropic` (default) or an OpenAI-compatible backend. |
| `OPENAI_COMPAT_URL` | Local model endpoint. The bundled Ollama service is `http://ollama:11434`. |
| `CLASSIFY_WORKER` | Set to `1` to fill the fluency radar. Compose sets this for you. |
| `DICT_LANGS` | Dictionaries to download at start. Use `all` for every language. Unset downloads only what you add in the picker. |
| `DICT_FETCH` | Set to `0` to never download a dictionary. Use it with the `:full` image. |
| `DICT_DIR` | Where the dictionaries live. The default is the `lector-dict` volume. |
| `TRANSCRIBE_WORKER` | Set to `1` to transcribe podcast uploads. Needs a Whisper endpoint. See [`deploy/README.md`](deploy/README.md). |
| `PODCAST_WORKER` | Set to `1` to make podcast episodes. Needs an AI provider and a voice engine. See [`deploy/README.md`](deploy/README.md). |
| `GOOGLE_CLOUD_API_KEY` | Google Cloud text-to-speech for read-aloud and podcast episodes. Optional. |
| `PODCAST_TTS_URL` | Local OpenAI-compatible speech server for podcast episodes. Self-host only. |
| `ELEVENLABS_API_KEY` | ElevenLabs voices for podcast episodes. Self-host only. Set a voice ID for each language in Settings → Podcast, or one for all languages in `ELEVENLABS_VOICE_ID`. |

The app runs with no API keys. Claude is only required for rare words, phrase translation, and the tutor.

The app caches TTS audio under `DATA_DIR/tts-cache`. Classification can use a provider batch API at half the synchronous price. Details live in [`deploy/README.md`](deploy/README.md).

### Cloud mode

`LECTOR_MODE=cloud` enables accounts. The self-host stays free. Cloud mode is also the multi-user option on your server.

Required:

- `BETTER_AUTH_SECRET`: generate with `openssl rand -base64 32`. Cloud mode does not start without it.
- `BETTER_AUTH_URL`: public origin for auth links, for example `https://app.example.com`.

Optional:

- `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`: Sign in with GitHub.
- To sign in with an identity provider, set the OpenID Connect (OIDC) values `OIDC_ISSUER`, `OIDC_CLIENT_ID`, and `OIDC_CLIENT_SECRET`.
- `RESEND_API_KEY`: verification mail. Without it, mail lands in the server log.
- `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`: bot protection on sign-up.

**CAUTION:** Do not change `LECTOR_MODE` before you read [Move self-host data to an account](#move-self-host-data-to-an-account). If you switch an existing self-host database to cloud mode, the old library stays in the database. The new account does not see it until you move it.

`LECTOR_CLOUD_GATE=external` sends login to a gateway such as Cloudflare Access. The AWS path lives in [`deploy/cloud/`](deploy/cloud/).

### Move self-host data to an account

In self-host mode every row belongs to the implicit `local` user. Cloud mode shows only rows that the signed-in account owns. An empty library after the switch is not data loss.

`adopt-local-data` moves every row from `local` to one fresh account. If the target account already owns rows, the script refuses. The default run does not write data.

1. Stop the app.
2. Copy `DATA_DIR` to a backup. Include `lector.db`. See [Backups](#backups).
3. Set `LECTOR_MODE=cloud`.
4. Set the auth variables.
5. Start the app.
6. Create the target account in the browser.
7. Check the mail link.
8. List accounts:

   ```bash
   docker compose exec lector sh -c \
     'cd /app/api && DATA_DIR=/app/data bun run src/scripts/adopt-local-data.ts --list'
   ```

9. Run the move with no write. The command prints per-table counts:

   ```bash
   docker compose exec lector sh -c \
     'cd /app/api && DATA_DIR=/app/data bun run src/scripts/adopt-local-data.ts --to you@example.com'
   ```

10. Run the same command with `--commit` to apply it.
11. Sign in.
12. Confirm the library, the vocabulary, and the stats.
13. Keep the backup.

To roll back:

1. Stop the app.
2. Restore `DATA_DIR`.
3. Unset `LECTOR_MODE`.

## Backups

- **In-app export.** Open Settings, then Learning data, then Export all learning data. This is a JSON export of the library, vocabulary, SRS state, journal, and stats. Restore it with the matching import.
- **Volume copy.** If the app is stopped, copy `DATA_DIR`. If the app still runs, create a SQLite checkpoint first:

  ```bash
  sqlite3 "$DATA_DIR/lector.db" "PRAGMA wal_checkpoint(TRUNCATE)" && cp -a "$DATA_DIR" /path/to/backups/
  ```

The hosted app streams writes to object storage with Litestream. See [`deploy/cloud/`](deploy/cloud/).

## Development

To run from source, read [CONTRIBUTING.md](CONTRIBUTING.md). That file also holds the folder styleguide and the OpenAPI rules.

```bash
npm install
npm run dev:api   # Hono API on :3457
npm run dev       # Next.js UI on :3456
```

Open [http://localhost:3456](http://localhost:3456).

## Data attribution

- **Sentence banks.** [Tatoeba](https://tatoeba.org), [CC BY 2.0 FR](https://creativecommons.org/licenses/by/2.0/fr/).
- **Dictionaries and frequency lists.** Wiktionary extracts through [kaikki.org](https://kaikki.org), Wikipedia dumps, and OpenSubtitles, plus pack-specific sources listed on [lector.dev](https://lector.dev/reference-data/).

## License

Copyright © 2026 Luke Boyle.

Licensed under the **GNU Affero General Public License v3.0** (AGPLv3). See [LICENSE](LICENSE). You may use, self-host, study, modify, and redistribute Lector. If you run a modified version as a network service, you must offer the matching source to its users. See AGPL section 13.
