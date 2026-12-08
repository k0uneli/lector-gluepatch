'use client';

import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { useLocalStorage } from 'usehooks-ts';
import { SETTINGS_KEYS } from '@/app/settings/constants';
import { getTranscriptTranslations, translateTranscriptBatch } from '@/lib/data-layer';
import { isTranscriptLanguage, translationErrorMessage, type TranscriptLanguage } from './utils';

export interface SubtitlePrefs {
  showOriginal: boolean;
  showEnglish: boolean;
  transcriptLanguage: TranscriptLanguage;
  /** Keep the line being played scrolled into view. */
  followPlayback: boolean;
  setShowOriginal: (value: boolean) => void;
  setShowEnglish: (value: boolean) => void;
  setTranscriptLanguage: (value: TranscriptLanguage) => void;
  setFollowPlayback: (value: boolean) => void;
}

export function useSubtitlePrefs(): SubtitlePrefs {
  const options = { initializeWithValue: false };
  const [showOriginal, setShowOriginal] = useLocalStorage(
    SETTINGS_KEYS.SUBTITLES_ORIGINAL,
    true,
    options,
  );
  const [showEnglish, setShowEnglish] = useLocalStorage(
    SETTINGS_KEYS.SUBTITLES_ENGLISH,
    false,
    options,
  );
  const [storedLanguage, setTranscriptLanguage] = useLocalStorage<TranscriptLanguage>(
    SETTINGS_KEYS.TRANSCRIPT_LANGUAGE,
    'original',
    options,
  );
  const [followPlayback, setFollowPlayback] = useLocalStorage(
    SETTINGS_KEYS.TRANSCRIPT_FOLLOW,
    true,
    options,
  );
  return {
    showOriginal: showOriginal !== false,
    showEnglish: showEnglish === true,
    transcriptLanguage: isTranscriptLanguage(storedLanguage) ? storedLanguage : 'original',
    followPlayback: followPlayback !== false,
    setShowOriginal,
    setShowEnglish,
    setTranscriptLanguage,
    setFollowPlayback,
  };
}

const NO_TRANSLATIONS: (string | null)[] = [];

export interface TranscriptTranslationState {
  /** Indexed like the transcript; null where a line has no translation yet. */
  translations: (string | null)[];
  remaining: number;
  translating: boolean;
  error: string | null;
  retry: () => void;
}

/**
 * Loads the stored English lines of a lesson's transcript and, while `enabled`,
 * asks the server to translate the rest batch by batch. `lineCount` reloads
 * them when the transcript grows.
 */
export function useTranscriptTranslations(
  lessonId: string,
  lineCount: number,
  enabled: boolean,
): TranscriptTranslationState {
  const [translations, setTranslations] = useState<(string | null)[]>([]);
  const [remaining, setRemaining] = useState(0);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const remainingRef = useRef(0);

  const key = `${lessonId}:${lineCount}`;

  useEffect(() => {
    if (lineCount === 0) return;
    let cancelled = false;
    getTranscriptTranslations(lessonId)
      .then((result) => {
        if (cancelled) return;
        setTranslations(result.translations);
        setRemaining(result.remaining);
        remainingRef.current = result.remaining;
        setError(null);
        setLoadedKey(key);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [key, lessonId, lineCount]);

  useEffect(() => {
    if (!enabled || loadedKey !== key || remainingRef.current === 0) return;
    let cancelled = false;
    void (async () => {
      while (!cancelled && remainingRef.current > 0) {
        try {
          const before = remainingRef.current;
          const result = await translateTranscriptBatch(lessonId);
          if (cancelled) return;
          setTranslations(result.translations);
          setRemaining(result.remaining);
          remainingRef.current = result.remaining;
          if (result.remaining >= before) {
            setError('Some lines could not be translated.');
            break;
          }
        } catch (caught) {
          if (!cancelled) setError(translationErrorMessage(caught));
          break;
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, key, loadedKey, lessonId, attempt]);

  const retry = useCallback(() => {
    setError(null);
    setAttempt((n) => n + 1);
  }, []);
  const translating = enabled && loadedKey === key && remaining > 0 && error === null;
  const sameLesson = loadedKey?.startsWith(`${lessonId}:`) ?? false;

  return {
    translations: sameLesson ? translations : NO_TRANSLATIONS,
    remaining: sameLesson ? remaining : 0,
    translating,
    error,
    retry,
  };
}

/** Fullscreen state of one element, so captions drawn over a player stay visible. */
export function useFullscreen<T extends HTMLElement>(ref: RefObject<T | null>) {
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const update = () => setIsFullscreen(document.fullscreenElement === ref.current);
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, [ref]);

  const toggle = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void ref.current?.requestFullscreen().catch(() => {});
    }
  }, [ref]);

  return { isFullscreen, toggle };
}
