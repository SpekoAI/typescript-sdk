import { afterEach, describe, expect, it, vi } from 'vitest';
import { HttpClient } from '../src/lib/http.js';
import { Sessions } from '../src/lib/resources/sessions.js';
import { sessionEnd } from './fixtures/cell.js';

function makeSessions(): Sessions {
  return new Sessions(
    new HttpClient({ baseUrl: 'https://api.test', apiKey: 'sk_speko_test', timeout: 5000 }),
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('sessions.end', () => {
  it('POSTs the calls end route with the session id and returns the result', async () => {
    const urls: string[] = [];
    const fetchMock = vi.fn(async (url: string | URL, _init?: RequestInit) => {
      urls.push(String(url));
      return new Response(JSON.stringify(sessionEnd), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await makeSessions().end('sess/1');

    expect(urls).toEqual(['https://api.test/v1/calls/sess%2F1/end']);
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ method: 'POST' });
    expect(result).toEqual(sessionEnd);
  });
});
