import { describe, it, expect, vi } from 'vitest';
import { ankiCardToState } from './anki';

describe('ankiCardToState', () => {
  it('New (type 0) → null (no learning signal yet)', () => {
    expect(ankiCardToState(0, 0)).toBeNull();
  });

  it('Learning (type 1) → level1', () => {
    expect(ankiCardToState(1, 0)).toBe('level1');
  });

  it('Relearning (type 3) → level2', () => {
    expect(ankiCardToState(3, 0)).toBe('level2');
  });

  it('Young review (type 2, interval 1) → level4', () => {
    expect(ankiCardToState(2, 1)).toBe('level4');
  });

  it('Young review (type 2, interval 20) → level4', () => {
    expect(ankiCardToState(2, 20)).toBe('level4');
  });

  it('Mature boundary (type 2, interval 21) → known', () => {
    expect(ankiCardToState(2, 21)).toBe('known');
  });

  it('Mature (type 2, interval 100) → known', () => {
    expect(ankiCardToState(2, 100)).toBe('known');
  });
});

describe('AnkiConnect routing', () => {
  const settings = (values: Record<string, unknown>) => (url: string) =>
    Response.json(values[url.split('/api/settings/')[1]] ?? null);

  async function sentTo(values: Record<string, unknown>): Promise<string[]> {
    const { refreshAnkiUrl, getDeckNames } = await import('./anki');
    refreshAnkiUrl();
    const posts: string[] = [];
    const answer = settings(values);
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/settings/')) return answer(url);
        posts.push(`${init?.method} ${url}`);
        return Response.json({ result: ['Default'], error: null });
      }),
    );
    expect(await getDeckNames()).toEqual(['Default']);
    vi.unstubAllGlobals();
    return posts;
  }

  it('posts to the ankiConnectUrl setting by default', async () => {
    expect(await sentTo({ ankiConnectUrl: 'http://127.0.0.1:8765' })).toEqual([
      'POST http://127.0.0.1:8765',
    ]);
  });

  it('posts through the API when the transport is server', async () => {
    const posts = await sentTo({
      ankiTransport: 'server',
      ankiConnectUrl: 'http://127.0.0.1:8765',
    });
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatch(/^POST http:\/\/[^/]+\/api\/anki$/);
  });

  it('surfaces the error the API relays', async () => {
    const { refreshAnkiUrl, getDeckNames } = await import('./anki');
    refreshAnkiUrl();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes('/api/settings/ankiTransport')
          ? Response.json('server')
          : String(input).includes('/api/settings/')
            ? Response.json(null)
            : Response.json({ result: null, error: 'Action not allowed' }, { status: 403 }),
      ),
    );
    await expect(getDeckNames()).rejects.toThrow('AnkiConnect error: Action not allowed');
    vi.unstubAllGlobals();
  });
});
