import { test, expect, Page, Route } from '@playwright/test';
import { apiUrl } from './api';

/**
 * Settings → Podcast: an ElevenLabs voice ID for each language.
 *
 * The e2e API has no ElevenLabs key, so GET /api/podcasts is mocked to report
 * the engine status the real API would give. Setting writes go to the real API.
 *
 * Covers:
 *   - Happy path: one field per opted-in language, saved on blur, and the
 *     engine turns Ready for the active language
 *   - Clearing a field drops that language from the stored map
 *   - A voice ID the API refuses shows an error and keeps the stored map
 *   - Real API: without ELEVENLABS_API_KEY the card says so
 */

interface Engines {
  google: { configured: boolean; reason?: string };
  local: { configured: boolean; reason?: string };
  elevenlabs: { configured: boolean; reason?: string };
}

async function mockOverview(page: Page) {
  await page.route('**/api/podcasts?**', async (route: Route) => {
    const res = await page.request.get(apiUrl('/api/settings/podcastElevenVoices'));
    const voices = ((await res.json()) ?? {}) as Record<string, string>;
    const engines: Engines = {
      google: { configured: false, reason: 'Set GOOGLE_CLOUD_API_KEY on the server' },
      local: { configured: false, reason: 'Set PODCAST_TTS_URL on the server' },
      elevenlabs: voices.af
        ? { configured: true }
        : {
            configured: false,
            reason: 'Add an ElevenLabs voice ID for Afrikaans in Settings → Podcast',
          },
    };
    await route.fulfill({
      json: {
        workerEnabled: true,
        engines,
        defaultEngine: engines.elevenlabs.configured ? 'elevenlabs' : null,
        feed: { available: true, hasToken: false },
        shows: [],
      },
    });
  });
}

async function storedVoices(page: Page): Promise<unknown> {
  return (await page.request.get(apiUrl('/api/settings/podcastElevenVoices'))).json();
}

test.describe('Podcast settings: ElevenLabs voice per language', () => {
  let savedLanguages: unknown;

  test.beforeEach(async ({ page }) => {
    savedLanguages = await (
      await page.request.get(apiUrl('/api/settings/enabledLanguages'))
    ).json();
    await page.request.put(apiUrl('/api/settings/enabledLanguages'), {
      data: { value: ['af', 'el', 'ru'] },
    });
    await page.request.delete(apiUrl('/api/settings/podcastElevenVoices')).catch(() => {});
  });

  test.afterEach(async ({ page }) => {
    await page.request.delete(apiUrl('/api/settings/podcastElevenVoices')).catch(() => {});
    if (savedLanguages) {
      await page.request.put(apiUrl('/api/settings/enabledLanguages'), {
        data: { value: savedLanguages },
      });
    } else {
      await page.request.delete(apiUrl('/api/settings/enabledLanguages')).catch(() => {});
    }
  });

  test('saves a voice for each language and the engine turns ready', async ({ page }) => {
    await mockOverview(page);
    await page.goto('/settings');

    const card = page.getByTestId('podcast-settings-elevenlabs');
    await expect(page.getByTestId('podcast-settings-status-elevenlabs')).toHaveText(
      'Add an ElevenLabs voice ID for Afrikaans in Settings → Podcast',
    );
    await expect(card.getByLabel('Afrikaans')).toBeVisible();
    await expect(card.getByLabel('Greek')).toBeVisible();
    await expect(card.getByLabel('Russian')).toBeVisible();

    await page.getByTestId('podcast-eleven-voice-el').fill('JBFqnCBsd6RMkjVDRZzb');
    await page.getByTestId('podcast-eleven-voice-ru').fill(' pNInz6obpgDQGcFmaJgB ');
    await page.getByTestId('podcast-eleven-voice-af').click();
    await expect
      .poll(() => storedVoices(page))
      .toEqual({ el: 'JBFqnCBsd6RMkjVDRZzb', ru: 'pNInz6obpgDQGcFmaJgB' });
    await expect(page.getByTestId('podcast-settings-status-elevenlabs')).not.toHaveText('Ready');

    await page.getByTestId('podcast-eleven-voice-af').fill('afVoice');
    await page.getByTestId('podcast-eleven-voice-el').click();
    await expect(page.getByTestId('podcast-settings-status-elevenlabs')).toHaveText('Ready');
    await expect(page.getByTestId('podcast-settings-engine-elevenlabs')).toBeChecked();

    await page.reload();
    await expect(page.getByTestId('podcast-eleven-voice-ru')).toHaveValue('pNInz6obpgDQGcFmaJgB');
    await expect(page.getByTestId('podcast-eleven-voice-af')).toHaveValue('afVoice');
  });

  test('clearing a field removes that language', async ({ page }) => {
    await page.request.put(apiUrl('/api/settings/podcastElevenVoices'), {
      data: { value: { el: 'elVoice', ru: 'ruVoice' } },
    });
    await mockOverview(page);
    await page.goto('/settings');

    await expect(page.getByTestId('podcast-eleven-voice-el')).toHaveValue('elVoice');
    await page.getByTestId('podcast-eleven-voice-el').fill('');
    await page.getByTestId('podcast-eleven-voice-ru').click();
    await expect.poll(() => storedVoices(page)).toEqual({ ru: 'ruVoice' });
  });

  test('a voice ID the API refuses shows an error and keeps the stored voices', async ({
    page,
  }) => {
    await page.request.put(apiUrl('/api/settings/podcastElevenVoices'), {
      data: { value: { ru: 'ruVoice' } },
    });
    await mockOverview(page);
    await page.goto('/settings');

    await expect(page.getByTestId('podcast-eleven-voice-ru')).toHaveValue('ruVoice');
    await page.getByTestId('podcast-eleven-voice-el').fill('not a voice!');
    await page.getByTestId('podcast-eleven-voice-ru').click();
    await expect(page.getByText('podcastElevenVoices must map languages')).toBeVisible();
    expect(await storedVoices(page)).toEqual({ ru: 'ruVoice' });
  });

  test('real API: without an API key the card asks for one', async ({ page }) => {
    await page.goto('/settings');
    await expect(page.getByTestId('podcast-settings-status-elevenlabs')).toHaveText(
      'Set ELEVENLABS_API_KEY on the server',
    );
    await expect(page.getByTestId('podcast-eleven-voices')).toBeVisible();
  });
});

test.describe('Podcast settings: original, simple or phrase mode', () => {
  test.beforeEach(async ({ page }) => {
    await page.request.delete(apiUrl('/api/settings/podcastMode')).catch(() => {});
    await page.request.delete(apiUrl('/api/settings/podcastPhraseWords')).catch(() => {});
    await page.request.delete(apiUrl('/api/settings/podcastRecap')).catch(() => {});
  });
  test.afterEach(async ({ page }) => {
    await page.request.delete(apiUrl('/api/settings/podcastMode')).catch(() => {});
    await page.request.delete(apiUrl('/api/settings/podcastPhraseWords')).catch(() => {});
    await page.request.delete(apiUrl('/api/settings/podcastRecap')).catch(() => {});
  });

  test('switches to simple mode, hides the word options, and keeps the choice', async ({
    page,
  }) => {
    await mockOverview(page);
    await page.goto('/settings');
    const settings = page.getByTestId('podcast-settings');
    await expect(settings).toBeVisible();

    await expect(page.getByTestId('podcast-mode-original')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('podcast-explain')).toBeVisible();

    await page.getByTestId('podcast-mode-simple').click();
    await expect(page.getByTestId('podcast-mode-simple')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('podcast-mode-description')).toContainText(
      'then in English, then again',
    );
    await expect(page.getByTestId('podcast-explain')).toHaveCount(0);
    await expect
      .poll(async () => (await page.request.get(apiUrl('/api/settings/podcastMode'))).json())
      .toBe('simple');

    await page.reload();
    await expect(page.getByTestId('podcast-mode-simple')).toHaveAttribute('aria-checked', 'true');

    await page.getByTestId('podcast-mode-original').click();
    await expect(page.getByTestId('podcast-explain')).toBeVisible();
    await expect
      .poll(async () => (await page.request.get(apiUrl('/api/settings/podcastMode'))).json())
      .toBe('original');
  });

  test('phrase mode shows the phrase size, defaults to 4, and keeps a change', async ({ page }) => {
    await mockOverview(page);
    await page.goto('/settings');
    await expect(page.getByTestId('podcast-settings')).toBeVisible();
    await expect(page.getByTestId('podcast-phrase-words-slider')).toHaveCount(0);

    await page.getByTestId('podcast-mode-phrase').click();
    await expect(page.getByTestId('podcast-mode-phrase')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('podcast-mode-description')).toContainText(
      'a few words at a time',
    );
    await expect(page.getByTestId('podcast-explain')).toHaveCount(0);
    await expect(page.getByTestId('podcast-phrase-words-value')).toHaveText('about 4');
    await expect
      .poll(async () => (await page.request.get(apiUrl('/api/settings/podcastMode'))).json())
      .toBe('phrase');

    await page.getByTestId('podcast-phrase-words-slider').getByRole('slider').focus();
    await page.keyboard.press('ArrowLeft');
    await expect(page.getByTestId('podcast-phrase-words-value')).toHaveText('about 3');
    await expect
      .poll(async () => (await page.request.get(apiUrl('/api/settings/podcastPhraseWords'))).json())
      .toBe(3);

    await page.keyboard.press('Home');
    await expect(page.getByTestId('podcast-phrase-words-value')).toHaveText('about 2');
    await page.keyboard.press('End');
    await expect(page.getByTestId('podcast-phrase-words-value')).toHaveText('about 8');
    await expect
      .poll(async () => (await page.request.get(apiUrl('/api/settings/podcastPhraseWords'))).json())
      .toBe(8);

    await page.reload();
    await expect(page.getByTestId('podcast-mode-phrase')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('podcast-phrase-words-value')).toHaveText('about 8');

    await page.getByTestId('podcast-mode-simple').click();
    await expect(page.getByTestId('podcast-phrase-words-slider')).toHaveCount(0);
  });

  test('the paragraph recap switch shows in simple and phrase mode and keeps its state', async ({
    page,
  }) => {
    await mockOverview(page);
    await page.goto('/settings');
    await expect(page.getByTestId('podcast-settings')).toBeVisible();
    await expect(page.getByTestId('podcast-recap')).toHaveCount(0);

    await page.getByTestId('podcast-mode-simple').click();
    const recap = page.getByRole('switch', { name: 'Read each paragraph whole at the end' });
    await expect(recap).not.toBeChecked();
    await recap.click();
    await expect(recap).toBeChecked();
    await expect
      .poll(async () => (await page.request.get(apiUrl('/api/settings/podcastRecap'))).json())
      .toBe(true);

    await page.reload();
    await expect(recap).toBeChecked();
    await page.getByTestId('podcast-mode-phrase').click();
    await expect(recap).toBeChecked();
    await recap.click();
    await expect
      .poll(async () => (await page.request.get(apiUrl('/api/settings/podcastRecap'))).json())
      .toBe(false);

    await page.getByTestId('podcast-mode-original').click();
    await expect(page.getByTestId('podcast-recap')).toHaveCount(0);
  });

  test('the API refuses a recap value that is not true or false', async ({ page }) => {
    for (const value of ['true', 1]) {
      const res = await page.request.put(apiUrl('/api/settings/podcastRecap'), {
        data: { value },
      });
      expect(res.status()).toBe(400);
    }
  });

  test('the API refuses a phrase size out of range', async ({ page }) => {
    for (const value of [1, 9, 2.5, '4']) {
      const res = await page.request.put(apiUrl('/api/settings/podcastPhraseWords'), {
        data: { value },
      });
      expect(res.status()).toBe(400);
    }
  });

  test('the API refuses a mode that does not exist', async ({ page }) => {
    const res = await page.request.put(apiUrl('/api/settings/podcastMode'), {
      data: { value: 'fancy' },
    });
    expect(res.status()).toBe(400);
  });
});
