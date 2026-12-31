import { afterEach, describe, expect, it, vi } from 'vitest';
import { Speko } from '../client.js';

afterEach(() => vi.unstubAllGlobals());

describe('synthesize pronunciation options', () => {
  async function bodyFor(options: Record<string, unknown>) {
    const fetch = vi.fn(
      async (_url: unknown, _init?: RequestInit) =>
        new Response(new Uint8Array([1]), { headers: { 'content-type': 'audio/mpeg' } }),
    );
    vi.stubGlobal('fetch', fetch);
    await new Speko({ apiKey: 'sk_test' }).synthesize('Use SUMIFS.', {
      language: 'en',
      ...options,
    });
    return JSON.parse(String(fetch.mock.calls[0]?.[1]?.body));
  }

  it('sends the options that are set', async () => {
    const options = {
      pronunciations: [{ word: 'SUMIFS', sayAs: 'sum ifs' }],
      useSavedPronunciations: true,
      speakBracketedText: false,
    };
    expect(await bodyFor(options)).toMatchObject(options);
  });

  it('adds nothing when they are not', async () => {
    expect(Object.keys(await bodyFor({})).sort()).toEqual(['intent', 'text']);
  });
});
