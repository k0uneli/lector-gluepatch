import { test, expect, Page, Route } from '@playwright/test';
import { apiUrl } from './api';
import path from 'path';

/**
 * AnkiConnect through the Lector server: the browser posts every AnkiConnect
 * call to the API's POST /api/anki, so a phone adds cards to the Anki next to
 * the server.
 *
 * Covers:
 *   - Settings offers the server choice, hides the URL field, and checks the
 *     connection and deck list through the API
 *   - A word added from the reader reaches /api/anki and never localhost:8765
 *   - An Anki error relayed by the API shows on the button
 *
 * /api/anki is mocked in the browser: the e2e API runs on the host, where a real
 * Anki may listen on localhost:8765.
 */

interface AnkiCall {
  action: string;
  params?: { note?: { modelName?: string; fields?: Record<string, string> } };
}

async function mockServerAnki(
  page: Page,
  options: { addNoteError?: string } = {},
): Promise<{ relayed: AnkiCall[]; direct: () => number }> {
  const relayed: AnkiCall[] = [];
  let direct = 0;
  await page.route(
    (url) => url.pathname === '/api/anki',
    async (route: Route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const body = JSON.parse(route.request().postData() || '{}') as AnkiCall;
      relayed.push(body);
      const reply = (result: unknown, error: string | null = null, status = 200) =>
        route.fulfill({ status, json: { result, error } });
      if (body.action === 'version') return reply(6);
      if (body.action === 'deckNames') return reply(['Russian', 'Russian::Sentences']);
      if (body.action === 'addNote') {
        return options.addNoteError ? reply(null, options.addNoteError, 500) : reply(1234567890);
      }
      return reply(null);
    },
  );
  const countDirect = async (route: Route) => {
    direct += 1;
    await route.abort();
  };
  await page.route('**://localhost:8765/**', countDirect);
  await page.route('**://127.0.0.1:8765/**', countDirect);
  return { relayed, direct: () => direct };
}

async function setTransport(page: Page, value: string | null) {
  if (value === null) {
    await page.request.delete(apiUrl('/api/settings/ankiTransport')).catch(() => {});
    return;
  }
  const res = await page.request.put(apiUrl('/api/settings/ankiTransport'), {
    data: { value },
  });
  expect(res.ok()).toBeTruthy();
}

async function openReader(page: Page) {
  const fs = await import('fs');
  const buffer = fs.readFileSync(path.join(__dirname, 'fixtures/test-book.epub'));
  const importRes = await page.request.post(apiUrl('/api/import/epub'), {
    multipart: { file: { name: 'test-book.epub', mimeType: 'application/epub+zip', buffer } },
  });
  const { collectionId } = await importRes.json();
  const lessons = await (
    await page.request.get(apiUrl(`/api/collections/${collectionId}/lessons`))
  ).json();
  await page.goto(`/read/${lessons[0].id}`);
  await expect(page.getByText('Dit is die eerste hoofstuk')).toBeVisible({ timeout: 10000 });
}

async function cleanupCollections(page: Page) {
  const collections = await (await page.request.get(apiUrl('/api/collections'))).json();
  for (const c of collections) {
    if (c.title.startsWith('Toets') || c.title.startsWith('Test')) {
      await page.request.delete(apiUrl(`/api/collections/${c.id}`));
    }
  }
}

async function openWordDrawer(page: Page) {
  await page.route('**/api/translate', (route) =>
    route.fulfill({ json: { translation: '[test]', partOfSpeech: 'noun' } }),
  );
  await page.route('**/api/translate/gloss', (route) =>
    route.fulfill({ contentType: 'text/plain', body: 'test gloss' }),
  );
  await page.locator('article span.cursor-pointer').first().click();
  const drawer = page.getByTestId('translation-drawer');
  await expect(drawer).toHaveClass(/translate-x-0/, { timeout: 5000 });
  const addBtn = drawer.getByTestId('add-to-anki-btn');
  await expect(addBtn).toBeVisible({ timeout: 8000 });
  return addBtn;
}

test.describe('AnkiConnect through the Lector server', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await cleanupCollections(page);
  });
  test.afterEach(async ({ page }) => {
    await setTransport(page, null);
    await cleanupCollections(page);
  });

  test('settings switch to the server and check Anki through it', async ({ page }) => {
    await setTransport(page, null);
    const anki = await mockServerAnki(page);
    await page.goto('/settings');
    await expect(page.getByText('AnkiConnect URL')).toBeVisible();

    const write = page.waitForResponse(
      (r) => r.url().includes('/api/settings/ankiTransport') && r.request().method() === 'PUT',
    );
    await page.getByTestId('anki-transport-server').click();
    await write;

    await expect(page.getByTestId('anki-server-note')).toBeVisible();
    await expect(page.getByText('AnkiConnect URL')).not.toBeVisible();
    const ankiPanel = page.locator('#anki-integration');
    await ankiPanel.getByRole('button', { name: 'Refresh' }).click();
    await expect(ankiPanel.getByText('Connected', { exact: true })).toBeVisible();
    await expect(page.locator('select option', { hasText: 'Russian::Sentences' })).toHaveCount(2);
    expect(anki.relayed.map((call) => call.action)).toContain('deckNames');
    expect(await (await page.request.get(apiUrl('/api/settings/ankiTransport'))).json()).toBe(
      'server',
    );

    await page.reload();
    await expect(page.getByTestId('anki-server-note')).toBeVisible();
    await expect(ankiPanel.getByText('Connected', { exact: true })).toBeVisible();

    await page.getByTestId('anki-transport-ankiconnect').click();
    await expect(page.getByText('AnkiConnect URL')).toBeVisible();
    await expect(page.getByTestId('anki-server-note')).not.toBeVisible();
  });

  test('a word added from the reader goes through the API', async ({ page }) => {
    await setTransport(page, 'server');
    const anki = await mockServerAnki(page);
    await openReader(page);

    const addBtn = await openWordDrawer(page);
    await addBtn.click();
    await expect(addBtn).toHaveText('✓ Added to Anki', { timeout: 5000 });

    const addNote = anki.relayed.find((call) => call.action === 'addNote');
    expect(addNote?.params?.note?.modelName).toBe('Basic');
    expect(anki.direct()).toBe(0);
  });

  test('an Anki error relayed by the API shows on the button', async ({ page }) => {
    await setTransport(page, 'server');
    await mockServerAnki(page, { addNoteError: 'cannot create note because it is a duplicate' });
    await openReader(page);

    const addBtn = await openWordDrawer(page);
    await addBtn.click();
    await expect(addBtn).toHaveText('Anki error — retry', { timeout: 5000 });
    await expect(addBtn).not.toBeDisabled();
  });
});
