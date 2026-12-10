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

describe('sessions.stream', () => {
  it('reconnects from the last complete turn and emits the final end', async () => {
    const frame = (event: string, data: object) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    const status = frame('status', { status: 'active', endedAt: null });
    const turn = (index: number) => frame('transcript', { index, text: 'Hello' });
    const responses = [
      status + turn(4) + turn(5).slice(0, -2),
      status + turn(4) + turn(5) + frame('end', { reason: 'session_ended' }),
    ];
    const urls: string[] = [];
    vi.stubGlobal('fetch', async (url: string) => {
      urls.push(url);
      return new Response(responses.shift(), { headers: { 'Content-Type': 'text/event-stream' } });
    });

    const events = [];
    for await (const event of makeSessions().stream('session', { cursor: '3:0' })) {
      events.push(event);
    }
    expect(urls).toEqual([
      'https://api.test/v1/sessions/session/stream?cursor=3:0',
      'https://api.test/v1/sessions/session/stream?cursor=4:0',
    ]);
    expect(events).toEqual([
      { type: 'status', status: 'active', endedAt: null },
      { type: 'transcript', turn: { index: 4, text: 'Hello' } },
      { type: 'transcript', turn: { index: 5, text: 'Hello' } },
      { type: 'end', reason: 'session_ended' },
    ]);
  });

  it('rejects a missing or inaccessible session without retrying', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ error: 'Session not found', code: 'NOT_FOUND' }, { status: 404 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(makeSessions().stream('missing').next()).rejects.toMatchObject({ status: 404 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
