import { test, expect, Page, Route } from '@playwright/test';
import { apiUrl } from './api';

/**
 * E2E for per-language Anki decks (AnkiConnect transport).
 *
 * Covers:
 *   - Settings: each language keeps its own vocab deck, cloze deck and sync decks
 *   - Settings with Anki unreachable: decks are typed, and only saved sync decks are listed
 *   - Vocab export: the active language's deck is used, and a deck saved before
 *     decks were per language is ignored when it names another language
 *
 * AnkiConnect is mocked.
 */

interface AnkiCall {
  action: string;
  params?: { note?: { deckName?: string } };
}

const DECKS = ['Afrikaans', 'Afrikaans::Sinne', 'Russian(from reading)', 'Russian 3000'];

async function mockAnkiConnect(page: Page): Promise<AnkiCall[]> {
  const calls: AnkiCall[] = [];
  const handle = async (route: Route) => {
    const headers = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Content-Type': 'application/json',
    };
    if (route.request().method() === 'OPTIONS') {
      await route.fulfill({ status: 200, headers });
      return;
    }
    const body = JSON.parse(route.request().postData() || '{}') as AnkiCall;
    calls.push(body);
    const results: Record<string, unknown> = {
      version: 6,
      deckNames: DECKS,
      modelNames: ['Basic', 'Cloze'],
      createDeck: 1,
      addNote: Date.now(),
    };
    await route.fulfill({
      status: 200,
      headers,
      body: JSON.stringify({ result: results[body.action] ?? null, error: null }),
    });
  };
  await page.route('**://localhost:8765/**', handle);
  await page.route('http://localhost:8765/', handle);
  return calls;
}

const stored = (page: Page, key: string) => page.evaluate((k) => localStorage.getItem(k), key);

test.describe('Per-language Anki decks', () => {
  let enabledBefore: unknown;

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.request.delete(apiUrl('/api/settings/ankiConnectUrl')).catch(() => {});
    await page.request.delete(apiUrl('/api/settings/ankiTransport')).catch(() => {});
    enabledBefore = await (await page.request.get(apiUrl('/api/settings/enabledLanguages'))).json();
    await page.request.put(apiUrl('/api/settings/enabledLanguages'), {
      data: { value: ['af', 'ru'] },
    });
  });

  test.afterEach(async ({ page }) => {
    await page.request.put(apiUrl('/api/settings/enabledLanguages'), {
      data: { value: enabledBefore },
    });
  });

  test('settings: each language keeps its own decks and sync decks', async ({ page }) => {
    await mockAnkiConnect(page);
    await page.goto('/settings');
    await page.evaluate(() => localStorage.clear());
    await page.reload();

    const decks = page.getByTestId('anki-decks');
    await expect(decks).toBeVisible({ timeout: 10000 });
    await expect(decks.getByTestId('anki-deck-language')).toHaveValue('af');
    const wordDeck = decks.getByTestId('anki-deck-word');
    await expect(wordDeck.locator('option', { hasText: 'Russian 3000' })).toBeAttached({
      timeout: 5000,
    });
    await wordDeck.selectOption('Afrikaans');
    await decks.getByTestId('anki-deck-cloze').selectOption('Afrikaans::Sinne');

    await decks.getByTestId('anki-deck-language').selectOption('ru');
    await expect(wordDeck).toHaveValue('Русский');
    await wordDeck.selectOption('Russian(from reading)');
    const syncDecks = decks.getByTestId('anki-sync-decks');
    await expect(syncDecks.getByRole('checkbox', { name: 'Russian(from reading)' })).toBeChecked();
    await syncDecks.getByRole('checkbox', { name: 'Russian 3000' }).check();

    await decks.getByTestId('anki-deck-language').selectOption('af');
    await expect(wordDeck).toHaveValue('Afrikaans');
    await expect(decks.getByTestId('anki-deck-cloze')).toHaveValue('Afrikaans::Sinne');
    await expect(syncDecks.getByRole('checkbox', { name: 'Russian 3000' })).not.toBeChecked();

    expect(await stored(page, 'lector-anki-deck:af')).toBe('Afrikaans');
    expect(await stored(page, 'lector-anki-cloze-deck:af')).toBe('Afrikaans::Sinne');
    expect(await stored(page, 'lector-anki-deck:ru')).toBe('Russian(from reading)');
    expect(JSON.parse((await stored(page, 'lector-anki-sync-decks:ru')) ?? 'null')).toEqual([
      'Russian(from reading)',
      'Russian 3000',
    ]);
    expect(await stored(page, 'lector-anki-deck')).toBeNull();
  });

  test('settings: with Anki unreachable the decks are typed and only saved sync decks are listed', async ({
    page,
  }) => {
    await page.route('**://localhost:8765/**', (route) => route.abort());
    await page.route('http://localhost:8765/', (route) => route.abort());
    await page.goto('/settings');
    await page.evaluate(() => localStorage.clear());
    await page.reload();

    const decks = page.getByTestId('anki-decks');
    await expect(decks).toBeVisible({ timeout: 10000 });
    await decks.getByTestId('anki-deck-word').fill('Mine');
    await expect(decks.getByText('Connect to Anki to list your decks.')).toBeVisible();
    await expect(decks.getByRole('checkbox', { name: 'Mine' })).toBeChecked();
    expect(await stored(page, 'lector-anki-deck:af')).toBe('Mine');
  });

  test('vocab export uses the active language deck, not a legacy deck named for another language', async ({
    page,
  }) => {
    const calls = await mockAnkiConnect(page);
    const word = `dekwoord${Date.now().toString(36)}`;
    const id = `e2e-decks-${word}`;
    const res = await page.request.post(apiUrl('/api/vocab'), {
      data: {
        id,
        text: word,
        type: 'word',
        sentence: `Dit is 'n sin met ${word}.`,
        translation: 'A sentence.',
        state: 'level1',
        stateUpdatedAt: new Date().toISOString(),
        reviewCount: 0,
        createdAt: new Date().toISOString(),
        pushedToAnki: false,
        language: 'af',
      },
    });
    expect(res.ok()).toBeTruthy();

    try {
      await page.goto('/vocab');
      await page.evaluate(() => {
        localStorage.clear();
        localStorage.setItem('lector-anki-deck', 'Russian(from reading)');
        localStorage.setItem('lector-anki-deck:ru', 'Russian(from reading)');
      });
      await page.reload();

      const row = page.getByRole('row').filter({ hasText: word });
      await expect(row).toBeVisible({ timeout: 10000 });
      await row.getByRole('checkbox').check();
      await page.getByRole('button', { name: /Export to Anki/ }).click();
      const modal = page.getByRole('dialog', { name: /Export to Anki/i });
      await modal.getByTestId('anki-card-type-basic').click();
      await modal.getByTestId('anki-export-confirm').click();

      await expect(page.getByText(/Exported 1 basic card to "Afrikaans"/)).toBeVisible({
        timeout: 5000,
      });
      expect(calls.find((c) => c.action === 'addNote')?.params?.note?.deckName).toBe('Afrikaans');
    } finally {
      await page.request.delete(apiUrl(`/api/vocab/${id}`));
    }
  });
});
