import { describe, expect, it } from 'vitest';
import {
  isTranscriptLanguage,
  SUBTITLE_LINGER_MS,
  subtitleIndexAt,
  translationErrorMessage,
} from './utils';

const lines = [
  { startMs: 1000, endMs: 2000 },
  { startMs: 2000, endMs: 3000 },
  { startMs: 6000, endMs: 7000 },
];

describe('subtitleIndexAt', () => {
  it('is -1 before the first line', () => {
    expect(subtitleIndexAt(lines, 500)).toBe(-1);
  });

  it('finds the line under the playhead, preferring the later of two at a boundary', () => {
    expect(subtitleIndexAt(lines, 1500)).toBe(0);
    expect(subtitleIndexAt(lines, 2000)).toBe(1);
    expect(subtitleIndexAt(lines, 6999)).toBe(2);
  });

  it('lingers briefly past a line end, then clears in a gap', () => {
    expect(subtitleIndexAt(lines, 3000 + SUBTITLE_LINGER_MS)).toBe(1);
    expect(subtitleIndexAt(lines, 3000 + SUBTITLE_LINGER_MS + 1)).toBe(-1);
    expect(subtitleIndexAt(lines, 9000)).toBe(-1);
  });

  it('is -1 for an empty transcript', () => {
    expect(subtitleIndexAt([], 1000)).toBe(-1);
  });
});

describe('translationErrorMessage', () => {
  it('explains a plan limit and passes other messages through', () => {
    expect(translationErrorMessage(new Error('plan_limit'))).toMatch(/plan/);
    expect(translationErrorMessage(new Error('Model returned no translations'))).toBe(
      'Model returned no translations',
    );
    expect(translationErrorMessage('weird')).toBe('Could not translate the transcript.');
  });
});

describe('isTranscriptLanguage', () => {
  it('accepts only the three views', () => {
    expect(isTranscriptLanguage('both')).toBe(true);
    expect(isTranscriptLanguage('fr')).toBe(false);
    expect(isTranscriptLanguage(null)).toBe(false);
  });
});
