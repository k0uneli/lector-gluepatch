import { test, expect, Page } from '@playwright/test';
import { apiUrl } from './api';

/**
 * Subtitles over the player, and the English transcript.
 *
 * Covers:
 *   - A YouTube lesson captions the line under the playhead, from the embed's
 *     postMessage time reports (the embed is a local stand-in)
 *   - Turning on English subtitles translates the transcript and captions it on top
 *   - The transcript switches between Original, English and Both, and the
 *     choice survives a reload
 *   - A plan limit shows an error with a retry, and the original stays usable
 *   - Listen-along (imported audio) gets the same transcript switch
 *
 * /api/lessons/:id/translations is mocked: the LLM never runs in e2e.
 */

const VIDEO_URL = 'https://www.youtube.com/watch?v=vid00000010';
const externalServer = !!process.env.E2E_EXTERNAL_SERVER;

/** Answers the reader's `listening` handshake with a fixed playhead, as YouTube's embed does. */
const FAKE_EMBED = (seconds: number) => `<!doctype html><html><body style="background:#000">
<script>
window.addEventListener('message', function (event) {
  var data; try { data = JSON.parse(event.data); } catch (e) { return; }
  if (data.event === 'listening') {
    parent.postMessage(JSON.stringify({ event: 'infoDelivery', info: { currentTime: ${seconds} } }), '*');
  }
});
</script></body></html>`;

async function fakeYouTubeEmbed(page: Page, seconds: number) {
  await page.route('https://www.youtube.com/embed/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: FAKE_EMBED(seconds) }),
  );
}

/** A stateful stand-in for the translation endpoint. Returns the POST count. */
async function mockTranslations(
  page: Page,
  lessonId: string,
  english: string[],
  options: { failWith?: { status: number; body: unknown } } = {},
): Promise<{ posts: () => number }> {
  let translated = false;
  let posts = 0;
  await page.route(`**/api/lessons/${lessonId}/translations*`, async (route) => {
    if (route.request().method() === 'POST') {
      posts += 1;
      if (options.failWith) {
        await route.fulfill({ status: options.failWith.status, json: options.failWith.body });
        return;
      }
      translated = true;
    }
    await route.fulfill({
      json: translated
        ? { translations: english, remaining: 0 }
        : { translations: english.map(() => null), remaining: english.length },
    });
  });
  return { posts: () => posts };
}

async function importVideo(page: Page): Promise<string> {
  const res = await page.request.post(apiUrl('/api/import/youtube'), {
    data: { url: VIDEO_URL, languageCode: 'af', kind: 'standard', language: 'af' },
  });
  expect(res.ok()).toBeTruthy();
  const { lessonId } = await res.json();
  return lessonId;
}

const VIDEO_ENGLISH = [
  'Once there was a little girl',
  'with the red cap',
  'She walks through the forest',
];

/** Records which transcript rows the page scrolls into view. */
async function recordRowScrolls(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __rowScrolls: string[] };
    w.__rowScrolls = [];
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element, ...args) {
      const row = this.getAttribute('data-segment-index') ?? this.getAttribute('data-segment-idx');
      if (row !== null) w.__rowScrolls.push(row);
      return original.apply(this, args as [ScrollIntoViewOptions?]);
    };
  });
  return () => page.evaluate(() => (window as unknown as { __rowScrolls: string[] }).__rowScrolls);
}

async function cleanup(page: Page) {
  const res = await page.request.get(apiUrl('/api/collections'));
  for (const c of await res.json()) {
    if (c.title === 'Klein Rooikappie' || c.title?.startsWith('E2E Onderskrif')) {
      await page.request.delete(apiUrl(`/api/collections/${c.id}`));
    }
  }
}

test.describe('Player subtitles and the English transcript', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await cleanup(page);
  });
  test.afterEach(async ({ page }) => {
    await cleanup(page);
  });

  test.describe('YouTube lessons', () => {
    test.skip(externalServer, 'transcript-import fixtures are not shipped in the production image');

    test('captions the current line, then adds English on top when turned on', async ({ page }) => {
      await fakeYouTubeEmbed(page, 4);
      const lessonId = await importVideo(page);
      const mock = await mockTranslations(page, lessonId, VIDEO_ENGLISH);

      await page.goto(`/read/${lessonId}`);
      await expect(page.getByTestId('transcript-reader')).toBeVisible({ timeout: 15000 });

      // 4s is inside the second cue (3s–7s): captioned, and highlighted in the transcript.
      await expect(page.getByTestId('subtitle-original')).toHaveText('met die rooi kappie');
      await expect(page.getByTestId('transcript-segment').nth(1)).toHaveAttribute(
        'data-active-segment',
        'true',
      );
      // English is off by default, so nothing is translated yet.
      await expect(page.getByTestId('subtitle-english')).toHaveCount(0);
      expect(mock.posts()).toBe(0);

      await page.getByTestId('subtitle-toggle-english').click();
      await expect(page.getByTestId('subtitle-english')).toHaveText('with the red cap');
      expect(mock.posts()).toBe(1);

      // The original captions turn off on their own.
      await page.getByTestId('subtitle-toggle-original').click();
      await expect(page.getByTestId('subtitle-original')).toHaveCount(0);
      await expect(page.getByTestId('subtitle-english')).toBeVisible();
    });

    test('switches the transcript to English or both, and remembers the choice', async ({
      page,
    }) => {
      await fakeYouTubeEmbed(page, 0);
      const lessonId = await importVideo(page);
      await mockTranslations(page, lessonId, VIDEO_ENGLISH);

      await page.goto(`/read/${lessonId}`);
      await expect(page.getByTestId('transcript-reader')).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId('transcript-translation')).toHaveCount(0);

      await page.getByTestId('transcript-language-english').click();
      const english = page.getByTestId('transcript-translation');
      await expect(english).toHaveCount(3);
      await expect(english.nth(2)).toHaveText('She walks through the forest');
      // English replaces the clickable words.
      await expect(page.getByTestId('reader-word')).toHaveCount(0);
      // Timestamps still seek.
      await page.getByTestId('transcript-timestamp').nth(2).click();
      await expect(page.getByTestId('yt-player')).toHaveAttribute('data-seek-seconds', '7');

      await page.getByTestId('transcript-language-both').click();
      await expect(english).toHaveCount(3);
      const word = page.getByTestId('reader-word').filter({ hasText: 'Eendag' }).first();
      await expect(word).toBeVisible();
      await word.click();
      await expect(page.getByTestId('translation-drawer')).toBeVisible();

      await page.reload();
      await expect(page.getByTestId('transcript-reader')).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId('transcript-language-both')).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(page.getByTestId('transcript-translation')).toHaveCount(3);

      await page.getByTestId('transcript-language-original').click();
      await expect(page.getByTestId('transcript-translation')).toHaveCount(0);
    });

    test('follows playback in the transcript, and stops when Follow is off', async ({ page }) => {
      await fakeYouTubeEmbed(page, 8);
      const scrolls = await recordRowScrolls(page);
      const lessonId = await importVideo(page);
      await mockTranslations(page, lessonId, VIDEO_ENGLISH);

      await page.goto(`/read/${lessonId}`);
      await expect(page.getByTestId('transcript-reader')).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId('transcript-follow')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByTestId('subtitle-original')).toHaveText('Sy loop deur die woud');
      await expect.poll(scrolls).toContain('2');

      await page.getByTestId('transcript-follow').click();
      await expect(page.getByTestId('transcript-follow')).toHaveAttribute('aria-pressed', 'false');
      await page.reload();
      await expect(page.getByTestId('subtitle-original')).toHaveText('Sy loop deur die woud');
      await expect(page.getByTestId('transcript-segment').nth(2)).toHaveAttribute(
        'data-active-segment',
        'true',
      );
      await page.waitForTimeout(500);
      expect(await scrolls()).toEqual([]);
    });

    test('keeps the followed line below the pinned player', async ({ page }) => {
      await fakeYouTubeEmbed(page, 61);
      const lessonId = await importVideo(page);
      const segments = Array.from({ length: 40 }, (_, i) => ({
        start: i * 2,
        end: i * 2 + 2,
        text: `Reël nommer ${i} van die lang storie`,
      }));
      await page.route(`**/api/lessons/${lessonId}`, async (route) => {
        const response = await route.fetch();
        const lesson = await response.json();
        await route.fulfill({ response, json: { ...lesson, segments: JSON.stringify(segments) } });
      });
      await mockTranslations(
        page,
        lessonId,
        segments.map((s) => s.text),
      );

      await page.goto(`/read/${lessonId}`);
      await expect(page.getByTestId('transcript-reader')).toBeVisible({ timeout: 15000 });
      await expect(page.getByTestId('subtitle-original')).toHaveText(
        'Reël nommer 30 van die lang storie',
      );

      // Measured once the smooth scroll has settled: mid-scroll the row passes through the gap.
      const settledPlacement = () =>
        page.evaluate(async () => {
          const row = document.querySelector<HTMLElement>(
            '[data-testid="transcript-segment"][data-segment-index="30"]',
          )!;
          const container = row.closest<HTMLElement>('.overflow-auto')!;
          const wait = () => new Promise((resolve) => setTimeout(resolve, 300));
          let last = -1;
          while (container.scrollTop !== last) {
            last = container.scrollTop;
            await wait();
          }
          const player = document.querySelector('[data-testid="yt-player"]')!.closest('.sticky')!;
          const r = row.getBoundingClientRect();
          return {
            scrolled: container.scrollTop > 0,
            belowPlayer: r.top >= player.getBoundingClientRect().bottom,
            aboveBottom: r.bottom <= container.getBoundingClientRect().bottom,
          };
        });
      await expect
        .poll(settledPlacement, { timeout: 10000 })
        .toEqual({ scrolled: true, belowPlayer: true, aboveBottom: true });
    });

    test('a plan limit shows an error and keeps the original transcript', async ({ page }) => {
      await fakeYouTubeEmbed(page, 4);
      const lessonId = await importVideo(page);
      const mock = await mockTranslations(page, lessonId, VIDEO_ENGLISH, {
        failWith: { status: 429, body: { error: 'plan_limit', metric: 'llmRequestsPerMonth' } },
      });

      await page.goto(`/read/${lessonId}`);
      await expect(page.getByTestId('transcript-reader')).toBeVisible({ timeout: 15000 });

      await page.getByTestId('transcript-language-english').click();
      await expect(page.getByTestId('translation-error')).toContainText('No AI requests left');
      // Untranslated lines fall back to the clickable original.
      await expect(page.getByTestId('reader-word').first()).toBeVisible();
      await expect(page.getByTestId('subtitle-original')).toHaveText('met die rooi kappie');

      const before = mock.posts();
      await page.getByTestId('translation-retry').click();
      await expect.poll(() => mock.posts()).toBe(before + 1);
      await expect(page.getByTestId('translation-error')).toBeVisible();
    });
  });

  test('listen-along shows English under each line of an imported recording', async ({ page }) => {
    const segments = [
      { idx: 0, startMs: 0, endMs: 2000, text: 'Goeie môre almal.' },
      { idx: 1, startMs: 2000, endMs: 4000, text: 'Welkom by die potgooi.' },
    ];
    const res = await page.request.post(apiUrl('/api/import/audio'), {
      multipart: {
        file: { name: 'episode.wav', mimeType: 'audio/wav', buffer: silentWav(4.5) },
        language: 'af',
        title: 'E2E Onderskrif',
      },
    });
    expect(res.ok()).toBeTruthy();
    const { lessonId } = await res.json();

    await page.route(`**/api/lessons/${lessonId}`, async (route) => {
      const response = await route.fetch();
      const lesson = await response.json();
      await route.fulfill({
        response,
        json: {
          ...lesson,
          textContent: segments.map((s) => s.text).join(' '),
          transcriptionStatus: 'done',
          transcriptionError: null,
          audioDurationMs: 4000,
        },
      });
    });
    await page.route(`**/api/lessons/${lessonId}/segments`, (route) =>
      route.fulfill({ json: segments }),
    );
    await mockTranslations(page, lessonId, ['Good morning, everyone.', 'Welcome to the podcast.']);

    await page.goto(`/read/${lessonId}`);
    await page.getByTestId('listen-along-toggle').click();
    await expect(page.getByTestId('listen-segment')).toHaveCount(2);

    await page.getByTestId('transcript-language-both').click();
    const english = page.getByTestId('transcript-translation');
    await expect(english).toHaveCount(2);
    await expect(english.nth(1)).toHaveText('Welcome to the podcast.');
    await expect(page.getByTestId('listen-segment').nth(1)).toContainText('Welkom');

    await page.getByTestId('transcript-language-english').click();
    await expect(page.getByTestId('listen-segment').nth(0)).toHaveText('Good morning, everyone.');
  });

  test('listen-along follows playback only while Follow is on', async ({ page }) => {
    const scrolls = await recordRowScrolls(page);
    const segments = [
      { idx: 0, startMs: 0, endMs: 2000, text: 'Goeie môre almal.' },
      { idx: 1, startMs: 2000, endMs: 4000, text: 'Welkom by die potgooi.' },
      { idx: 2, startMs: 4000, endMs: 6000, text: 'Tot volgende keer.' },
    ];
    const res = await page.request.post(apiUrl('/api/import/audio'), {
      multipart: {
        file: { name: 'episode.wav', mimeType: 'audio/wav', buffer: silentWav(6.5) },
        language: 'af',
        title: 'E2E Onderskrif Volg',
      },
    });
    expect(res.ok()).toBeTruthy();
    const { lessonId } = await res.json();
    await page.route(`**/api/lessons/${lessonId}`, async (route) => {
      const response = await route.fetch();
      const lesson = await response.json();
      await route.fulfill({
        response,
        json: { ...lesson, transcriptionStatus: 'done', transcriptionError: null },
      });
    });
    await page.route(`**/api/lessons/${lessonId}/segments`, (route) =>
      route.fulfill({ json: segments }),
    );

    await page.goto(`/read/${lessonId}`);
    await page.getByTestId('listen-along-toggle').click();
    await expect(page.getByTestId('listen-segment')).toHaveCount(3);
    await page.getByTestId('transcript-follow').click();
    await expect(page.getByTestId('transcript-follow')).toHaveAttribute('aria-pressed', 'false');

    await page.getByTestId('listen-play-pause').click();
    await page.getByTestId('listen-next-sentence').click();
    await expect(page.getByTestId('listen-segment').nth(1)).toHaveAttribute(
      'data-active-segment',
      'true',
    );
    await page.waitForTimeout(300);
    expect(await scrolls()).toEqual([]);

    await page.getByTestId('transcript-follow').click();
    await page.getByTestId('listen-next-sentence').click();
    await expect(page.getByTestId('listen-segment').nth(2)).toHaveAttribute(
      'data-active-segment',
      'true',
    );
    await expect.poll(scrolls).toContain('2');
  });
});

/** 16-bit mono PCM WAV of silence. */
function silentWav(seconds: number): Buffer {
  const sampleRate = 8000;
  const dataSize = Math.round(sampleRate * seconds) * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0);
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8);
  buffer.write('fmt ', 12);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36);
  buffer.writeUInt32LE(dataSize, 40);
  return buffer;
}
