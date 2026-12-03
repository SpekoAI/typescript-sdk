import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Speko } from '../src/lib/client.js';
import type { CompleteStreamEvent } from '../src/lib/types/router.js';

// `timeout` bounds the wait for headers and each gap between body chunks, not
// the whole stream, so a long LLM stream keeps running while events arrive.

const TIMEOUT_MS = 1_000;
const encoder = new TextEncoder();
const delta = (text: string) =>
  `event: response.text.delta\ndata: ${JSON.stringify({ output_index: 0, delta: text })}\n\n`;
const completed = `event: response.completed\ndata: ${JSON.stringify({ stop_reason: 'stop', usage: {} })}\n\n`;

interface ControlledBody {
  push: (frame: string) => void;
  close: () => void;
}

/**
 * Stub fetch like undici does: an abort rejects the pending fetch and errors
 * the response body with an AbortError.
 */
function stubStreamingFetch(): { body: Promise<ControlledBody> } {
  let resolveBody: (body: ControlledBody) => void = () => undefined;
  const body = new Promise<ControlledBody>((resolve) => {
    resolveBody = resolve;
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: RequestInit) => {
      const signal = init.signal as AbortSignal;
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          controller = c;
        },
      });
      signal.addEventListener('abort', () => {
        controller.error(new DOMException('This operation was aborted', 'AbortError'));
      });
      resolveBody({
        push: (frame) => {
          if (!signal.aborted) controller.enqueue(encoder.encode(frame));
        },
        close: () => controller.close(),
      });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    }),
  );
  return { body };
}

function stubStalledFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          (init.signal as AbortSignal).addEventListener('abort', () => {
            reject(new DOMException('This operation was aborted', 'AbortError'));
          });
        }),
    ),
  );
}

const speko = () =>
  new Speko({
    apiKey: 'sk_speko_test',
    baseUrl: 'https://api.test',
    routerUrl: 'https://router.test',
    timeout: TIMEOUT_MS,
  });

const params = (signal?: AbortSignal) => ({
  input: [{ type: 'message' as const, role: 'user' as const, content: [{ type: 'text' as const, text: 'Hi' }] }],
  max_output_tokens: 64,
  ...(signal ? { signal } : {}),
});

async function collect(iterable: AsyncIterable<CompleteStreamEvent>): Promise<number> {
  let events = 0;
  for await (const _event of iterable) events++;
  return events;
}

describe('HttpClient timeout on a router stream', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('lets a stream run longer than the timeout while events keep arriving', async () => {
    const { body } = stubStreamingFetch();
    const done = collect(speko().completeStream(params()));
    const ctl = await body;
    for (let i = 0; i < 10; i++) {
      ctl.push(delta(String(i)));
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS * 0.8);
    }
    ctl.push(completed);
    ctl.close();

    await expect(done).resolves.toBe(11);
  });

  it('aborts a stream that stalls longer than the timeout between events', async () => {
    const { body } = stubStreamingFetch();
    const settled = collect(speko().completeStream(params())).catch((err: unknown) => err);
    const ctl = await body;
    ctl.push(delta('a'));
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS + 1);

    expect(await settled).toMatchObject({ name: 'AbortError' });
  });

  it('does not count time the consumer holds an event', async () => {
    const { body } = stubStreamingFetch();
    const iterator = speko().completeStream(params());
    const first = iterator.next();
    const ctl = await body;
    ctl.push(delta('a'));
    expect((await first).value).toMatchObject({ type: 'response.text.delta', delta: 'a' });

    // The consumer is slow; the SDK is not waiting on the network.
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS * 3);
    ctl.push(completed);
    expect((await iterator.next()).value).toMatchObject({ type: 'response.completed' });
    expect((await iterator.next()).done).toBe(true);
  });

  it('still times out the wait for response headers', async () => {
    stubStalledFetch();
    const pending = speko().completeStream(params()).next().catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS + 1);

    expect(await pending).toMatchObject({ name: 'AbortError' });
  });

  it('still honors a caller AbortSignal mid-stream', async () => {
    const { body } = stubStreamingFetch();
    const caller = new AbortController();
    const settled = collect(speko().completeStream(params(caller.signal))).catch((err: unknown) => err);
    const ctl = await body;
    ctl.push(delta('a'));
    await vi.advanceTimersByTimeAsync(10);
    caller.abort();

    expect(await settled).toMatchObject({ name: 'AbortError' });
  });

  it('a caller AbortSignal.timeout() still caps the total stream length', async () => {
    const { body } = stubStreamingFetch();
    const settled = collect(speko().completeStream(params(AbortSignal.timeout(50)))).catch(
      (err: unknown) => err,
    );
    const ctl = await body;
    for (let i = 0; i < 4; i++) {
      ctl.push(delta(String(i)));
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS * 0.8);
    }

    expect(await settled).toMatchObject({ name: 'AbortError' });
  });
});
