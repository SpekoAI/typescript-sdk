import { afterEach, describe, expect, it, vi } from 'vitest';
import { Speko } from '../src/lib/client.js';

const encoder = new TextEncoder();

afterEach(() => {
  vi.unstubAllGlobals();
});

type Open = (speko: Speko) => Promise<AsyncIterable<unknown>>;

const streams: Array<{ name: string; chunk: Uint8Array; contentType: string; open: Open }> = [
  {
    name: 'completeStream',
    chunk: sse('delta', { text: 'word' }),
    contentType: 'text/event-stream',
    open: async (speko) =>
      speko.completeStream({
        messages: [{ role: 'user', content: 'Hi' }],
        intent: { language: 'en' },
      }),
  },
  {
    name: 'synthesizeStream',
    chunk: new Uint8Array([1, 2, 3]),
    contentType: 'audio/mpeg',
    open: (speko) => speko.synthesizeStream('Hello', { language: 'en' }),
  },
  {
    name: 'transcribeStream',
    chunk: sse('transcript', { text: 'hi', isFinal: false, confidence: 0.9 }),
    contentType: 'text/event-stream',
    open: async (speko) => speko.transcribeStream(new Uint8Array([1]), { language: 'en' }),
  },
  {
    name: 'sessions.stream',
    chunk: sse('status', { status: 'active', endedAt: null }),
    contentType: 'text/event-stream',
    open: async (speko) => speko.sessions.stream('sess_1'),
  },
];

describe.each(streams)('$name stopped early', ({ chunk, contentType, open }) => {
  it('cancels the response body on break', async () => {
    const body = endlessBody(chunk);
    mockFetch(body.stream, contentType);
    const speko = new Speko({ apiKey: 'sk_test', baseUrl: 'https://api.test' });

    for await (const _ of await open(speko)) break;

    expect(body.cancel).toHaveBeenCalledTimes(1);
  });

  it('cancels the response body on return', async () => {
    const body = endlessBody(chunk);
    mockFetch(body.stream, contentType);
    const speko = new Speko({ apiKey: 'sk_test', baseUrl: 'https://api.test' });

    const first = async () => {
      for await (const item of await open(speko)) return item;
    };
    await expect(first()).resolves.toBeDefined();

    expect(body.cancel).toHaveBeenCalledTimes(1);
  });

  it('cancels the body on a consumer throw and keeps the consumer error', async () => {
    const body = endlessBody(chunk, () => Promise.reject(new Error('cancel failed')));
    mockFetch(body.stream, contentType);
    const speko = new Speko({ apiKey: 'sk_test', baseUrl: 'https://api.test' });

    const consume = async () => {
      for await (const _ of await open(speko)) throw new Error('consumer boom');
    };
    await expect(consume()).rejects.toThrow('consumer boom');

    expect(body.cancel).toHaveBeenCalledTimes(1);
  });

  it('does not wait for a cancel that never settles', async () => {
    const body = endlessBody(chunk, () => new Promise<void>(() => {}));
    mockFetch(body.stream, contentType);
    const speko = new Speko({ apiKey: 'sk_test', baseUrl: 'https://api.test' });

    for await (const _ of await open(speko)) break;

    expect(body.cancel).toHaveBeenCalledTimes(1);
  });
});

describe.each(streams.filter((s) => s.name !== 'sessions.stream'))(
  '$name raising its own error',
  ({ chunk, contentType, open }) => {
    it('surfaces the timeout abort unchanged', async () => {
      const reason = new Error('stream timed out');
      const cancel = vi.fn(() => Promise.reject(new Error('cancel failed')));
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>(async (_url, init) => {
          const signal = init?.signal as AbortSignal;
          let sent = false;
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              if (!sent) {
                sent = true;
                controller.enqueue(chunk);
                return;
              }
              // Stall until the client's timeout aborts the request.
              return new Promise<void>((resolve) => {
                signal.addEventListener('abort', () => {
                  controller.error(reason);
                  resolve();
                });
              });
            },
            cancel,
          });
          return new Response(stream, { headers: { 'Content-Type': contentType } });
        }),
      );
      const speko = new Speko({ apiKey: 'sk_test', baseUrl: 'https://api.test', timeout: 20 });

      const consume = async () => {
        for await (const _ of await open(speko)) {
          // keep reading until the stream fails
        }
      };
      await expect(consume()).rejects.toBe(reason);
      expect(cancel).not.toHaveBeenCalled();
    });
  },
);

describe('streams read to the end', () => {
  it('does not cancel a body that finished', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([7]));
        controller.close();
      },
      cancel,
    });
    mockFetch(stream, 'audio/mpeg');
    const speko = new Speko({ apiKey: 'sk_test', baseUrl: 'https://api.test' });

    const chunks: number[][] = [];
    for await (const c of await speko.synthesizeStream('Hello', { language: 'en' })) {
      chunks.push([...c]);
    }

    expect(chunks).toEqual([[7]]);
    expect(cancel).not.toHaveBeenCalled();
  });
});

function endlessBody(chunk: Uint8Array, onCancel?: () => Promise<void>) {
  const cancel = vi.fn(onCancel ?? (() => undefined));
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(chunk);
    },
    cancel,
  });
  return { stream, cancel };
}

function mockFetch(body: ReadableStream<Uint8Array>, contentType: string) {
  const fetchMock = vi
    .fn<typeof fetch>()
    .mockResolvedValue(new Response(body, { headers: { 'Content-Type': contentType } }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function sse(event: string, data: unknown): Uint8Array {
  return encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
