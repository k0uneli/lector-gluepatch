import { test, expect, Page, Route } from '@playwright/test';
import { apiUrl } from './api';

/**
 * The daily reading challenge page (/reading) and its settings.
 *
 * The browser's /api/reading-challenge calls are served by a stateful mock,
 * because the e2e API has no language model. Generation, coverage and lesson
 * storage are covered by api/src/routes/reading-challenge.test.ts.
 *
 * Covers:
 *   - Happy path: nav link, start, the challenge card, new words, the reader link
 *   - Too few marked words, and a failed generation with retry
 *   - Resuming a started challenge
 *   - The settings sliders reaching the request
 *   - The comprehension quiz: questions, a kept draft, grading, the archive link, errors
 */

const CHALLENGE = {
  day: '2026-10-31',
  lessonId: 'lesson-reading-1',
  collectionId: 'collection-reading',
  title: 'Die kat in die huis',
  wordCount: 212,
  targetNewPercent: 5,
  newPercent: 4.7,
  newWords: ['spens', 'snuif'],
  progress: 0,
  quiz: null as Quiz | null,
};

interface Quiz {
  questions: string[];
  results: Array<{ response: string; correct: boolean; feedback: string; answer: string }> | null;
  score: number | null;
  lessonId: string | null;
}

const QUESTIONS = ['Waar slaap die kat?', 'Wat ruik die kat?'];
const MODEL_ANSWERS = ['In die spens.', 'Kos.'];

interface MockOptions {
  startError?: { status: number; body: unknown } | null;
  quizError?: { status: number; body: unknown } | null;
  archiveError?: string;
  challenge?: typeof CHALLENGE | null;
}

/** Serve /api/reading-challenge from memory. Returns the POST bodies it saw. */
async function mockReading(page: Page, options: MockOptions = {}) {
  const state = {
    challenge: options.challenge ?? null,
    startError: options.startError ?? null,
    quizError: options.quizError ?? null,
  };
  const starts: unknown[] = [];
  await page.route('**/api/reading-challenge/**', async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/today/quiz')) {
      if (state.quizError) {
        const { status, body } = state.quizError;
        state.quizError = null;
        await route.fulfill({ status, json: body });
        return;
      }
      const quiz = { questions: QUESTIONS, results: null, score: null, lessonId: null };
      state.challenge = { ...state.challenge!, quiz };
      await route.fulfill({ json: { day: CHALLENGE.day, challenge: state.challenge } });
      return;
    }
    if (path.endsWith('/today/quiz/answers')) {
      const { answers } = JSON.parse(request.postData() ?? '{}') as { answers: string[] };
      starts.push({ answers });
      const results = answers.map((response, i) => ({
        response,
        correct: i === 0,
        feedback: i === 0 ? 'Right.' : 'The cat smells food.',
        answer: MODEL_ANSWERS[i],
      }));
      const lessonId = options.archiveError ? null : 'lesson-reading-quiz-1';
      state.challenge = {
        ...state.challenge!,
        quiz: { questions: QUESTIONS, results, score: 1, lessonId },
      };
      await route.fulfill({
        json: {
          day: CHALLENGE.day,
          challenge: state.challenge,
          ...(options.archiveError ? { archiveError: options.archiveError } : {}),
        },
      });
      return;
    }
    if (request.method() === 'POST') {
      starts.push(JSON.parse(request.postData() ?? '{}'));
      if (state.startError) {
        const { status, body } = state.startError;
        state.startError = null;
        await route.fulfill({ status, json: body });
        return;
      }
      state.challenge = CHALLENGE;
    }
    await route.fulfill({ json: { day: CHALLENGE.day, challenge: state.challenge } });
  });
  return starts;
}

test.describe('Daily reading challenge', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
  });

  test('happy path: open from the nav, write the text, see it, open the reader', async ({
    page,
  }) => {
    const starts = await mockReading(page);
    await page.goto('/practice');
    await page.locator('aside').getByRole('link', { name: 'Daily Reading' }).click();
    await expect(page).toHaveURL(/\/reading$/);
    await expect(page.getByRole('heading', { name: 'Daily Reading' })).toBeVisible();
    await expect(page.getByTestId('reading-intro')).toContainText('about 200 words');
    await expect(page.getByTestId('reading-intro')).toContainText('About 5%');

    await page.getByTestId('reading-start').click();
    expect(starts).toEqual([{ words: 200, newPercent: 5 }]);

    await expect(page.getByTestId('reading-title')).toHaveText('Die kat in die huis');
    await expect(page.getByTestId('reading-word-count')).toHaveText('212');
    await expect(page.getByTestId('reading-new-percent')).toHaveText('4.7%');
    await expect(page.getByTestId('reading-challenge')).toContainText('target 5%');
    await expect(page.getByTestId('reading-progress')).toHaveText('0%');

    await expect(page.getByTestId('reading-new-words')).toHaveCount(0);
    await page.getByTestId('reading-toggle-new-words').click();
    await expect(page.getByTestId('reading-new-words')).toHaveText('spens, snuif');
    await expect(page.getByTestId('reading-toggle-new-words')).toHaveText('Hide new words');

    const open = page.getByTestId('reading-open');
    await expect(open).toHaveText('Start reading');
    await expect(open).toHaveAttribute('href', '/read/lesson-reading-1');
  });

  test('a started challenge loads without writing a new one', async ({ page }) => {
    const starts = await mockReading(page, { challenge: { ...CHALLENGE, progress: 42.4 } });
    await page.goto('/reading');
    await expect(page.getByTestId('reading-progress')).toHaveText('42%');
    await expect(page.getByTestId('reading-open')).toHaveText('Continue reading');
    expect(starts).toEqual([]);
  });

  test('a text with no new words hides the toggle', async ({ page }) => {
    await mockReading(page, { challenge: { ...CHALLENGE, newWords: [], newPercent: 0 } });
    await page.goto('/reading');
    await expect(page.getByTestId('reading-new-percent')).toHaveText('0%');
    await expect(page.getByTestId('reading-toggle-new-words')).toHaveCount(0);
  });

  test('too few marked words explains why and offers no start button', async ({ page }) => {
    await mockReading(page, {
      startError: {
        status: 400,
        body: { error: 'Mark at least 30 words', code: 'NOT_ENOUGH_VOCAB' },
      },
    });
    await page.goto('/reading');
    await page.getByTestId('reading-start').click();
    await expect(page.getByTestId('reading-error')).toHaveText('Mark at least 30 words');
    await expect(page.getByTestId('reading-start')).toHaveCount(0);
  });

  test('a failed generation can be retried', async ({ page }) => {
    await mockReading(page, {
      startError: { status: 502, body: { error: 'Could not write today’s text.' } },
    });
    await page.goto('/reading');
    await page.getByTestId('reading-start').click();
    await expect(page.getByTestId('reading-error')).toHaveText('Could not write today’s text.');
    await expect(page.getByTestId('reading-start')).toHaveText('Try again');
    await page.getByTestId('reading-start').click();
    await expect(page.getByTestId('reading-title')).toHaveText('Die kat in die huis');
  });

  test('the settings sliders are stored and reach the request', async ({ page }) => {
    const starts = await mockReading(page);
    await page.goto('/settings');
    await expect(page.getByTestId('reading-new-percent-value')).toHaveText('5%');
    await expect(page.getByTestId('reading-words-value')).toHaveText('200 words');

    await page.getByTestId('reading-new-percent-slider').getByRole('slider').focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('reading-new-percent-value')).toHaveText('7%');

    await page.getByTestId('reading-words-slider').getByRole('slider').focus();
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByTestId('reading-words-value')).toHaveText('150 words');
    await page.keyboard.press('End');
    await expect(page.getByTestId('reading-words-value')).toHaveText('600 words');

    expect(
      await page.evaluate(() => [
        localStorage.getItem('lector-reading-challenge-new-percent'),
        localStorage.getItem('lector-reading-challenge-words'),
      ]),
    ).toEqual(['7', '600']);

    await page.goto('/reading');
    await expect(page.getByTestId('reading-intro')).toContainText('about 600 words');
    await page.getByTestId('reading-start').click();
    await expect(page.getByTestId('reading-title')).toBeVisible();
    expect(starts).toEqual([{ words: 600, newPercent: 7 }]);
  });

  test('the mobile bottom bar shows the short label', async ({ page }) => {
    await mockReading(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/reading');
    const bottomBar = page.locator('nav.fixed');
    await expect(bottomBar.getByRole('link', { name: 'Reading', exact: true })).toBeVisible();
  });

  test('the real API starts each day empty', async ({ page }) => {
    const res = await page.request.get(apiUrl('/api/reading-challenge/today?language=af'));
    expect(res.ok()).toBeTruthy();
    const body = await res.json();
    expect(body.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(body.challenge).toBeNull();
  });

  test.describe('comprehension quiz', () => {
    test('happy path: get questions, keep a draft, check answers, open the archive', async ({
      page,
    }) => {
      const calls = await mockReading(page, { challenge: CHALLENGE });
      await page.goto('/reading');
      const quiz = page.getByTestId('reading-quiz');
      await expect(quiz).toContainText('Check your understanding');

      await page.getByTestId('reading-quiz-start').click();
      await expect(page.getByTestId('reading-quiz-question')).toHaveText([
        '1. Waar slaap die kat?',
        '2. Wat ruik die kat?',
      ]);
      const submit = page.getByTestId('reading-quiz-submit');
      await expect(submit).toBeDisabled();

      const inputs = page.getByTestId('reading-quiz-input');
      await inputs.nth(0).fill('In die spens');
      await expect(submit).toBeEnabled();

      await page.reload();
      await expect(page.getByTestId('reading-quiz-input').nth(0)).toHaveValue('In die spens');
      await page.getByTestId('reading-quiz-input').nth(1).fill('milk');

      await page.getByTestId('reading-quiz-submit').click();
      expect(calls).toContainEqual({ answers: ['In die spens', 'milk'] });
      await expect(page.getByTestId('reading-quiz-score')).toHaveText('1 of 2 correct');
      const results = page.getByTestId('reading-quiz-result');
      await expect(results.nth(0)).toHaveAttribute('data-correct', 'true');
      await expect(results.nth(1)).toHaveAttribute('data-correct', 'false');
      await expect(results.nth(1)).toContainText('milk');
      await expect(results.nth(1)).toContainText('The cat smells food.');
      await expect(page.getByTestId('reading-quiz-answer')).toHaveText([
        '→ In die spens.',
        '→ Kos.',
      ]);
      await expect(page.getByTestId('reading-quiz-lesson')).toHaveAttribute(
        'href',
        '/read/lesson-reading-quiz-1',
      );
      expect(
        await page.evaluate(() => localStorage.getItem('lector-reading-quiz-draft-af-2026-10-31')),
      ).toBeNull();
    });

    test('a graded quiz loads with its results', async ({ page }) => {
      await mockReading(page, {
        challenge: {
          ...CHALLENGE,
          quiz: {
            questions: QUESTIONS,
            results: [
              {
                response: '',
                correct: false,
                feedback: 'No answer given.',
                answer: 'In die spens.',
              },
              { response: 'kos', correct: true, feedback: 'Right.', answer: 'Kos.' },
            ],
            score: 1,
            lessonId: null,
          },
        },
      });
      await page.goto('/reading');
      await expect(page.getByTestId('reading-quiz-score')).toHaveText('1 of 2 correct');
      await expect(page.getByTestId('reading-quiz-result').nth(0)).toContainText('No answer');
      await expect(page.getByTestId('reading-quiz-start')).toHaveCount(0);
      await expect(page.getByTestId('reading-quiz-lesson')).toHaveCount(0);
    });

    test('a failed question request can be retried', async ({ page }) => {
      await mockReading(page, {
        challenge: CHALLENGE,
        quizError: { status: 502, body: { error: 'Could not write the questions.' } },
      });
      await page.goto('/reading');
      await page.getByTestId('reading-quiz-start').click();
      await expect(page.getByTestId('reading-quiz-error')).toHaveText(
        'Could not write the questions.',
      );
      await expect(page.getByTestId('reading-quiz-start')).toHaveText('Try again');
      await page.getByTestId('reading-quiz-start').click();
      await expect(page.getByTestId('reading-quiz-question')).toHaveCount(2);
      await expect(page.getByTestId('reading-quiz-error')).toHaveCount(0);
    });

    test('a refused archive is reported', async ({ page }) => {
      await mockReading(page, {
        challenge: CHALLENGE,
        archiveError:
          'Your plan’s lesson limit is reached, so the answers are not in your library.',
      });
      await page.goto('/reading');
      await page.getByTestId('reading-quiz-start').click();
      await page.getByTestId('reading-quiz-input').nth(0).fill('spens');
      await page.getByTestId('reading-quiz-submit').click();
      await expect(page.getByTestId('reading-quiz-score')).toBeVisible();
      await expect(page.getByTestId('reading-quiz-archive-error')).toContainText('lesson limit');
      await expect(page.getByTestId('reading-quiz-lesson')).toHaveCount(0);
    });

    test('the real API needs today’s text before questions', async ({ page }) => {
      const res = await page.request.post(apiUrl('/api/reading-challenge/today/quiz?language=af'));
      expect(res.status()).toBe(404);
      expect((await res.json()).code).toBe('NO_CHALLENGE');
    });
  });
});
