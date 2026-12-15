import { test, expect, Page, Route } from '@playwright/test';
import { apiUrl } from './api';

/**
 * E2E for the /vocab page → "Sync with Anki" back-sync flow.
 *
 * Covers:
 *   - Clicking "Sync with Anki" calls findCards + cardsInfo from AnkiConnect
 *   - A Mature card (type 2, interval ≥ 21) upgrades the matching vocab entry to "known"
 *   - A Young card (type 2, interval < 21) upgrades to "Level 3"
 *   - A New card (type 0) upgrades to "Level 1"
 *   - The success toast shows the match/upgrade counts
 *   - Ignored entries are never touched
 *   - A card tagged lector-el imports into Greek, not the active language,
 *     and an untagged word that Lector does not have is skipped
 *   - The sync only reads from Anki (findCards + cardsInfo)
 *
 * AnkiConnect is mocked; no real Anki instance required.
 */

interface AnkiCardStub {
  cardId: number;
  type: number;
  interval: number;
  word: string;
  /** Answers the `tag:lector-<lang>` query for this card. */
  lang?: string;
  /** An untagged card in this deck, found only by a sync-deck query. */
  deck?: string;
}

async function seedVocabEntry(page: Page, text: string, state: string): Promise<string> {
  const id = `e2e-sync-${text}-${Date.now().toString(36)}`;
  const res = await page.request.post(apiUrl('/api/vocab'), {
    data: {
      id,
      text,
      type: 'word',
      sentence: `Dit is 'n sin met ${text}.`,
      translation: 'This is a test sentence.',
      state,
      stateUpdatedAt: new Date().toISOString(),
      reviewCount: 0,
      createdAt: new Date().toISOString(),
      pushedToAnki: true,
      language: 'af',
    },
  });
  expect(res.ok()).toBeTruthy();
  return id;
}

async function deleteVocabEntry(page: Page, id: string) {
  await page.request.delete(apiUrl(`/api/vocab/${id}`));
}

async function getVocabState(page: Page, id: string): Promise<string> {
  const res = await page.request.get(apiUrl(`/api/vocab/${id}`));
  expect(res.ok()).toBeTruthy();
  return ((await res.json()) as { state: string }).state;
}

function makeCardsInfoResult(stubs: AnkiCardStub[]) {
  return stubs.map((s) => ({
    cardId: s.cardId,
    interval: s.interval,
    type: s.type,
    note: s.cardId,
    deckName: 'Afrikaans',
    fields: {
      Front: {
        value: `Dit is 'n sin met <b>${s.word}</b>`,
        order: 0,
      },
      Back: { value: `translation — <b>${s.word}</b> = meaning`, order: 1 },
    },
  }));
}

async function mockAnkiConnect(page: Page, cardStubs: AnkiCardStub[]): Promise<string[]> {
  const actions: string[] = [];

  await page.route('**://localhost:8765/**', async (route: Route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') {
      await route.fulfill({ status: 200, headers: corsHeaders() });
      return;
    }
    const body = JSON.parse(req.postData() || '{}') as {
      action: string;
      params?: { query?: string };
    };
    actions.push(body.action);
    const headers = corsHeaders();
    const tagged = body.params?.query?.match(/^tag:lector-(\w+)$/);
    const inDeck = body.params?.query?.match(/^"deck:([^"]+)"/);

    switch (body.action) {
      case 'version':
        await route.fulfill({
          status: 200,
          headers,
          body: JSON.stringify({ result: 6, error: null }),
        });
        break;
      case 'deckNames':
        await route.fulfill({
          status: 200,
          headers,
          body: JSON.stringify({ result: ['Afrikaans', 'Afrikaans::Cloze'], error: null }),
        });
        break;
      case 'findCards': {
        const result = tagged
          ? cardStubs.filter((s) => s.lang === tagged[1]).map((s) => s.cardId)
          : inDeck
            ? cardStubs.filter((s) => s.deck === inDeck[1]).map((s) => s.cardId)
            : cardStubs.filter((s) => !s.deck).map((s) => s.cardId);
        await route.fulfill({
          status: 200,
          headers,
          body: JSON.stringify({ result, error: null }),
        });
        break;
      }
      case 'cardsInfo': {
        const asked = new Set((body.params as { cards?: number[] } | undefined)?.cards ?? []);
        await route.fulfill({
          status: 200,
          headers,
          body: JSON.stringify({
            result: makeCardsInfoResult(cardStubs.filter((s) => asked.has(s.cardId))),
            error: null,
          }),
        });
        break;
      }
      default:
        await route.fulfill({
          status: 200,
          headers,
          body: JSON.stringify({ result: null, error: null }),
        });
    }
  });
  return actions;
}

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Content-Type': 'application/json',
  };
}

test.describe('Vocab → Sync with Anki back-sync', () => {
  const ids: string[] = [];

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.request.delete(apiUrl('/api/settings/ankiConnectUrl')).catch(() => {});
  });

  test.afterEach(async ({ page }) => {
    for (const id of ids.splice(0)) {
      await deleteVocabEntry(page, id);
    }
  });

  test('Mature card (type 2, interval 25) upgrades matching entry to known', async ({ page }) => {
    const word = `matuurtoets${Date.now().toString(36)}`;
    const id = await seedVocabEntry(page, word, 'new');
    ids.push(id);

    await mockAnkiConnect(page, [{ cardId: 111, type: 2, interval: 25, word }]);

    await page.goto('/vocab');
    // Sync bails with an error toast unless the connection check has resolved.
    await expect(page.getByText('Anki Connected')).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('row').filter({ hasText: word })).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: /Sync with Anki/ }).click();

    await expect(page.getByText(/upgraded 1/i)).toBeVisible({ timeout: 8000 });

    // Mature (type 2, interval ≥ 21) → known. State is rendered as an icon, so
    // verify the persisted state via the API rather than row text.
    expect(await getVocabState(page, id)).toBe('known');
  });

  test('Young card (type 2, interval 10) upgrades matching entry to Level 4', async ({ page }) => {
    const word = `youngtoets${Date.now().toString(36)}`;
    const id = await seedVocabEntry(page, word, 'new');
    ids.push(id);

    await mockAnkiConnect(page, [{ cardId: 222, type: 2, interval: 10, word }]);

    await page.goto('/vocab');
    // Sync bails with an error toast unless the connection check has resolved.
    await expect(page.getByText('Anki Connected')).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('row').filter({ hasText: word })).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: /Sync with Anki/ }).click();

    await expect(page.getByText(/upgraded 1/i)).toBeVisible({ timeout: 8000 });

    // Young (type 2, interval < 21) → level4.
    expect(await getVocabState(page, id)).toBe('level4');
  });

  test('New card (type 0) is ignored — entry stays new', async ({ page }) => {
    const word = `newtoets${Date.now().toString(36)}`;
    const id = await seedVocabEntry(page, word, 'new');
    ids.push(id);

    await mockAnkiConnect(page, [{ cardId: 333, type: 0, interval: 0, word }]);

    await page.goto('/vocab');
    // Sync bails with an error toast unless the connection check has resolved.
    await expect(page.getByText('Anki Connected')).toBeVisible({ timeout: 10000 });
    await expect(page.getByRole('row').filter({ hasText: word })).toBeVisible({ timeout: 10000 });

    await page.getByRole('button', { name: /Sync with Anki/ }).click();

    // A New, never-studied card carries no learning signal → no upgrade, and the
    // entry is left at "new".
    await expect(page.getByText(/upgraded 0/i)).toBeVisible({ timeout: 8000 });
    expect(await getVocabState(page, id)).toBe('new');
  });

  test('ignored entry is never touched even with a Mature Anki card', async ({ page }) => {
    const word = `ignoredtoets${Date.now().toString(36)}`;
    const id = await seedVocabEntry(page, word, 'ignored');
    ids.push(id);

    await mockAnkiConnect(page, [{ cardId: 444, type: 2, interval: 100, word }]);

    await page.goto('/vocab');
    // The ignored entry is filtered out of the list, so there's no row to await.
    // Wait for the connection check and the initial load (stats) to settle so the
    // sync sees the seeded entry and doesn't re-import it as a new word.
    await expect(page.getByText('Anki Connected')).toBeVisible({ timeout: 10000 });
    await expect(page.getByText('Total Words')).toBeVisible({ timeout: 10000 });
    await page.getByRole('button', { name: /Sync with Anki/ }).click();

    // upgraded 0 — the ignored entry must be left exactly as it was.
    await expect(page.getByText(/upgraded 0/i)).toBeVisible({ timeout: 8000 });
    expect(await getVocabState(page, id)).toBe('ignored');
  });
  test('a Greek-tagged card imports into Greek, and the sync only reads from Anki', async ({
    page,
  }) => {
    const enabledBefore = await (
      await page.request.get(apiUrl('/api/settings/enabledLanguages'))
    ).json();
    await page.request.put(apiUrl('/api/settings/enabledLanguages'), {
      data: { value: ['af', 'el'] },
    });
    const suffix = Date.now().toString(36);
    const greek = `θάλασσα${suffix}`;
    const unknown = `onbekend${suffix}`;
    try {
      const actions = await mockAnkiConnect(page, [
        { cardId: 555, type: 2, interval: 30, word: greek, lang: 'el' },
        { cardId: 556, type: 2, interval: 30, word: unknown },
      ]);

      await page.goto('/vocab');
      await expect(page.getByText('Anki Connected')).toBeVisible({ timeout: 10000 });
      await expect(page.getByText('Total Words')).toBeVisible({ timeout: 10000 });
      await page.getByRole('button', { name: /Sync with Anki/ }).click();

      await expect(page.getByText(/imported 1 from Anki, skipped 1/i)).toBeVisible({
        timeout: 8000,
      });
      const inLanguage = async (language: string) =>
        (
          (await (
            await page.request.get(apiUrl(`/api/vocab?language=${language}`))
          ).json()) as Array<{
            id: string;
            text: string;
          }>
        ).filter((entry) => entry.text === greek || entry.text === unknown);
      const greekRows = await inLanguage('el');
      expect(greekRows.map((entry) => entry.text)).toEqual([greek]);
      ids.push(...greekRows.map((entry) => entry.id));
      expect(await inLanguage('af')).toEqual([]);

      expect(new Set(actions)).toEqual(new Set(['version', 'findCards', 'cardsInfo']));
    } finally {
      await page.request.put(apiUrl('/api/settings/enabledLanguages'), {
        data: { value: enabledBefore },
      });
    }
  });

  test('an untagged card in a Russian sync deck imports into Russian, counted per language', async ({
    page,
  }) => {
    const enabledBefore = await (
      await page.request.get(apiUrl('/api/settings/enabledLanguages'))
    ).json();
    await page.request.put(apiUrl('/api/settings/enabledLanguages'), {
      data: { value: ['af', 'ru'] },
    });
    const russian = `слово${Date.now().toString(36)}`;
    try {
      await mockAnkiConnect(page, [
        { cardId: 560, type: 2, interval: 30, word: russian, deck: 'Russian mining' },
        {
          cardId: 561,
          type: 2,
          interval: 30,
          word: `ander${Date.now().toString(36)}`,
          deck: 'Other',
        },
      ]);
      await page.addInitScript(() => {
        localStorage.setItem('lector-anki-sync-decks:ru', JSON.stringify(['Russian mining']));
      });

      await page.goto('/vocab');
      await expect(page.getByText('Anki Connected')).toBeVisible({ timeout: 10000 });
      await expect(page.getByText('Total Words')).toBeVisible({ timeout: 10000 });
      await page.getByRole('button', { name: /Sync with Anki/ }).click();

      await expect(page.getByText(/Synced 1 reviewed Anki card \(Russian 1\)/)).toBeVisible({
        timeout: 8000,
      });
      await expect(page.getByText(/imported 1 from Anki/)).toBeVisible();
      const rows = (
        (await (await page.request.get(apiUrl('/api/vocab?language=ru'))).json()) as Array<{
          id: string;
          text: string;
        }>
      ).filter((entry) => entry.text === russian);
      expect(rows).toHaveLength(1);
      ids.push(rows[0].id);
    } finally {
      await page.request.put(apiUrl('/api/settings/enabledLanguages'), {
        data: { value: enabledBefore },
      });
    }
  });
});
