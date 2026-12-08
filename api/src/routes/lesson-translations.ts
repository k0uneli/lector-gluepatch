import { Hono, type Context } from 'hono';
import { db, type LessonRow } from '../db';
import {
  completeJson,
  getProvider,
  type LLMProvider,
  type ProviderAccessOptions,
} from '../lib/llm';
import { resolveLanguage } from '../lib/active-language';
import { getCurrentUserId } from '../lib/user';
import { getLanguageConfig } from '../lib/languages';
import { buildTranscriptTranslationPrompt } from '../lib/translate-prompts';
import {
  entitlements,
  planLimitResponse,
  type EntitlementsEngine,
  type UsageReservation,
} from '../lib/entitlements';

export const LINES_PER_BATCH = 30;
export const BATCHES_PER_REQUEST = 3;
const CONTEXT_LINES = 3;
const MAX_LINE_CHARS = 500;

interface LessonTranslationDeps {
  providerForUser: (userId: string, access: ProviderAccessOptions) => LLMProvider;
  engine: EntitlementsEngine;
}

interface SourceLine {
  text: string;
  /** False for podcast narration, which is not in the lesson's language. */
  translate: boolean;
}

/** One stored entry per transcript line. `s` is the source text it was made from. */
type StoredTranslation = { s: string; t: string } | null;

type TranslatableLesson = Pick<
  LessonRow,
  'id' | 'sourceType' | 'segments' | 'segmentTranslations'
> & { language: ReturnType<typeof resolveLanguage> };

function loadLesson(c: Context, userId: string): TranslatableLesson | undefined {
  const lang = resolveLanguage(c.req.query('language'), userId);
  return db
    .prepare(
      'SELECT id, language, sourceType, segments, segmentTranslations FROM lessons WHERE id = ? AND userId = ? AND language = ?',
    )
    .get(c.req.param('id') ?? '', userId, lang) as TranslatableLesson | undefined;
}

/** The lesson's transcript lines, in the order the reader shows them. */
export function lessonLines(lesson: TranslatableLesson, userId: string): SourceLine[] {
  if (lesson.sourceType === 'youtube') {
    try {
      const parsed: unknown = JSON.parse(lesson.segments ?? '[]');
      if (!Array.isArray(parsed)) return [];
      return parsed.map((segment) => ({
        text: typeof segment?.text === 'string' ? segment.text : '',
        translate: true,
      }));
    } catch {
      return [];
    }
  }
  const rows = db
    .prepare(
      'SELECT text, lang FROM transcript_segments WHERE userId = ? AND lessonId = ? ORDER BY idx ASC',
    )
    .all(userId, lesson.id) as Array<{ text: string; lang: string | null }>;
  return rows.map((row) => ({
    text: row.text,
    translate: !row.lang || row.lang === lesson.language,
  }));
}

function parseStored(json: string | null): StoredTranslation[] {
  if (!json) return [];
  try {
    const parsed: unknown = JSON.parse(json);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((entry) =>
      entry && typeof entry.s === 'string' && typeof entry.t === 'string'
        ? { s: entry.s, t: entry.t }
        : null,
    );
  } catch {
    return [];
  }
}

/** A stored translation counts only while its source line is unchanged. */
export function currentTranslations(
  lines: SourceLine[],
  stored: StoredTranslation[],
): (string | null)[] {
  return lines.map((line, index) => {
    const entry = stored[index];
    return line.translate && entry && entry.s === line.text ? entry.t : null;
  });
}

function missingIndices(lines: SourceLine[], translations: (string | null)[]): number[] {
  const missing: number[] = [];
  lines.forEach((line, index) => {
    if (line.translate && line.text.trim() && translations[index] === null) missing.push(index);
  });
  return missing;
}

/** Accepts `{"translations": {"1": "..."}}` or `{"translations": ["..."]}`. */
export function parseBatchReply(reply: unknown, count: number): (string | null)[] {
  const container =
    reply && typeof reply === 'object' && 'translations' in reply
      ? (reply as { translations: unknown }).translations
      : reply;
  const result: (string | null)[] = [];
  for (let index = 0; index < count; index++) {
    let value: unknown;
    if (Array.isArray(container)) value = container[index];
    else if (container && typeof container === 'object') {
      value = (container as Record<string, unknown>)[String(index + 1)];
    }
    result.push(typeof value === 'string' && value.trim() ? value.trim() : null);
  }
  return result;
}

function payload(lines: SourceLine[], translations: (string | null)[]) {
  return {
    translations,
    remaining: missingIndices(lines, translations).length,
  };
}

export function makeLessonTranslationRoutes({ providerForUser, engine }: LessonTranslationDeps) {
  const app = new Hono();

  app.get('/:id/translations', (c) => {
    const userId = getCurrentUserId(c);
    const lesson = loadLesson(c, userId);
    if (!lesson) return c.json({ error: 'Lesson not found' }, 404);
    const lines = lessonLines(lesson, userId);
    return c.json(
      payload(lines, currentTranslations(lines, parseStored(lesson.segmentTranslations))),
    );
  });

  app.post('/:id/translations', async (c) => {
    const userId = getCurrentUserId(c);
    const lesson = loadLesson(c, userId);
    if (!lesson) return c.json({ error: 'Lesson not found' }, 404);

    const lines = lessonLines(lesson, userId);
    const translations = currentTranslations(lines, parseStored(lesson.segmentTranslations));
    const missing = missingIndices(lines, translations);
    if (missing.length === 0) return c.json(payload(lines, translations));

    const batches: number[][] = [];
    for (
      let i = 0;
      i < missing.length && batches.length < BATCHES_PER_REQUEST;
      i += LINES_PER_BATCH
    ) {
      batches.push(missing.slice(i, i + LINES_PER_BATCH));
    }

    const reservations: UsageReservation[] = [];
    for (const _batch of batches) {
      const verdict = engine.reserve(userId, 'llmRequestsPerMonth');
      if (!verdict.allowed) {
        if (reservations.length === 0) return planLimitResponse(c, verdict);
        break;
      }
      reservations.push(verdict.reservation);
    }
    const runnable = batches.slice(0, reservations.length);

    let provider: LLMProvider;
    try {
      provider = providerForUser(userId, { byok: reservations[0].byok });
    } catch (error) {
      reservations.forEach((reservation) => engine.refund(reservation));
      console.error('Transcript translation provider error:', error);
      return c.json({ error: 'Translation failed' }, 500);
    }

    const langName = getLanguageConfig(lesson.language).name;
    let lastError: unknown = null;
    const results = await Promise.all(
      runnable.map(async (batch, batchIndex) => {
        const first = batch[0];
        const context = lines
          .slice(Math.max(0, first - CONTEXT_LINES), first)
          .filter((line) => line.translate)
          .map((line) => line.text.slice(0, MAX_LINE_CHARS));
        try {
          const reply = await completeJson<unknown>(provider, {
            messages: [
              {
                role: 'user',
                content: buildTranscriptTranslationPrompt(
                  langName,
                  batch.map((index) => lines[index].text.slice(0, MAX_LINE_CHARS)),
                  context,
                ),
              },
            ],
            maxTokens: 200 + batch.length * 80,
            responseFormat: 'json-object',
            task: 'transcript-translation',
          });
          const parsed = parseBatchReply(reply, batch.length);
          if (parsed.every((value) => value === null)) {
            throw new Error('Model returned no translations');
          }
          return parsed;
        } catch (error) {
          engine.refund(reservations[batchIndex]);
          lastError = error;
          console.error('Transcript translation error:', error);
          return null;
        }
      }),
    );

    let progressed = false;
    results.forEach((parsed, batchIndex) => {
      if (!parsed) return;
      runnable[batchIndex].forEach((lineIndex, position) => {
        const value = parsed[position];
        if (value !== null) {
          translations[lineIndex] = value;
          progressed = true;
        }
      });
    });
    if (!progressed) {
      const message = lastError instanceof Error ? lastError.message : 'Translation failed';
      return c.json({ error: message }, 502);
    }

    const stored: StoredTranslation[] = lines.map((line, index) => {
      const value = translations[index];
      return value === null ? null : { s: line.text, t: value };
    });
    db.prepare('UPDATE lessons SET segmentTranslations = ? WHERE id = ? AND userId = ?').run(
      JSON.stringify(stored),
      lesson.id,
      userId,
    );
    return c.json(payload(lines, translations));
  });

  return app;
}

export default makeLessonTranslationRoutes({
  providerForUser: getProvider,
  engine: entitlements,
});
