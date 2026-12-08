export type TranscriptLanguage = 'original' | 'english' | 'both';

export const TRANSCRIPT_LANGUAGES: readonly TranscriptLanguage[] = ['original', 'english', 'both'];

export const TRANSCRIPT_LANGUAGE_LABELS: Record<TranscriptLanguage, string> = {
  original: 'Original',
  english: 'English',
  both: 'Both',
};

export function isTranscriptLanguage(value: unknown): value is TranscriptLanguage {
  return typeof value === 'string' && (TRANSCRIPT_LANGUAGES as readonly string[]).includes(value);
}

export interface TimedLine {
  startMs: number;
  endMs: number;
}

/** A line stays on screen this long past its end, to bridge short gaps between cues. */
export const SUBTITLE_LINGER_MS = 400;

/**
 * The line to caption at `ms`, or -1 in a gap. `lines` must be sorted by start.
 * Overlapping lines resolve to the one that started last.
 */
export function subtitleIndexAt(lines: readonly TimedLine[], ms: number): number {
  const found = lastStartedIndex(lines, ms);
  if (found < 0) return -1;
  return ms <= lines[found].endMs + SUBTITLE_LINGER_MS ? found : -1;
}

/** The last line that started at or before `ms`, or -1. `lines` must be sorted by start. */
export function lastStartedIndex(lines: readonly TimedLine[], ms: number): number {
  let low = 0;
  let high = lines.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (lines[mid].startMs <= ms) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
}

/** A user-facing message for a failed translation request. */
export function translationErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  if (message === 'plan_limit') return 'No AI requests left on your plan this month.';
  if (message === 'rate_limited') return 'Too many requests. Try again in a minute.';
  return message || 'Could not translate the transcript.';
}
