import { afterEach, describe, expect, it, vi } from 'vitest';
import { Speko, SpekoApiError, SpekoConfigError, type CompleteStreamEvent } from '../src/index.js';
import * as router from './fixtures/router.js';
import { llmStream, routerError, sse } from './fixtures/router.js';

afterEach(() => vi.unstubAllGlobals());

const speko = () =>
  new Speko({ apiKey: 'sk_speko_test', baseUrl: 'https://api.test', routerUrl: 'https://router.test' });

function stream(body: string, status = 200) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
    new Response(body, { status, headers: { 'Content-Type': 'text/event-stream' } }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const params = {
  input: [{ type: 'message' as const, role: 'user' as const, content: [{ type: 'text' as const, text: 'Hi' }] }],
  max_output_tokens: 64,
};

async function collect(iterable: AsyncIterable<CompleteStreamEvent>) {
  const events: CompleteStreamEvent[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

describe('completeStream', () => {
  it('yields each event with its type and ends on response.completed', async () => {
    const fetchMock = stream(sse(llmStream));
    const events = await collect(speko().completeStream(params));
    expect(events.map((e) => e.type)).toEqual(llmStream.map((f) => f.event));
    expect(events[2]).toEqual({ type: 'response.text.delta', output_index: 0, delta: 'Hi' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://router.test/v1/llm/responses');
    expect(JSON.parse(String(init?.body)).stream).toBe(true);
    expect(new Headers(init?.headers).get('accept')).toBe('text/event-stream');
  });

  it('reads CRLF-delimited frames', async () => {
    stream(sse(llmStream).replace(/\n/g, '\r\n'));
    const events = await collect(speko().completeStream(params));
    expect(events.at(-1)?.type).toBe('response.completed');
  });

  it('throws the error event as a SpekoApiError with the envelope fields', async () => {
    stream(sse([llmStream[0]!, { event: 'error', data: routerError }]));
    const error = await collect(speko().completeStream(params)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SpekoApiError);
    expect(error).toMatchObject({
      code: 'insufficient_credit',
      message: 'The organization has no credit left.',
      hint: 'Top up the workspace balance.',
      retryable: false,
      requestId: 'req_1',
    });
  });

  it('throws STREAM_TRUNCATED when the stream closes without response.completed', async () => {
    stream(sse(llmStream.slice(0, 3)));
    const error = await collect(speko().completeStream(params)).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'STREAM_TRUNCATED' });
  });
});

describe('router errors', () => {
  it('maps the router error envelope on a non-2xx response', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(Response.json(routerError, { status: 402 })),
    );
    const error = await speko().complete(params).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SpekoApiError);
    expect(error).toMatchObject({ status: 402, code: 'insufficient_credit', requestId: 'req_1' });
  });
});

describe('synthesize', () => {
  it('returns the audio bytes and the route headers', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(new Uint8Array([1, 2, 3, 4]), {
          headers: {
            'Content-Type': 'application/octet-stream',
            'Speko-Provider': 'cartesia',
            'Speko-Model': 'sonic-3',
            'Speko-Region': 'eu-west-1',
            'Speko-Request-ID': 'req_9',
            'Speko-Attempt-ID': 'att_9',
            'Speko-Usage-Characters': '5',
          },
        }),
      ),
    );
    const result = await speko().synthesize('Hello', {
      audio: { encoding: 'pcm_s16le', sample_rate_hz: 24000, channels: 1 },
    });
    expect(result).toEqual({
      audio: new Uint8Array([1, 2, 3, 4]),
      contentType: 'application/octet-stream',
      provider: 'cartesia',
      model: 'sonic-3',
      region: 'eu-west-1',
      requestId: 'req_9',
      attemptId: 'att_9',
      characters: 5,
    });
  });
});

describe('transcribe', () => {
  it('refuses an empty upload before any request', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    await expect(speko().transcribe(new Uint8Array())).rejects.toBeInstanceOf(
      SpekoConfigError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('hosts and keys', () => {
  it('refuses a key without the sk_speko_ prefix', () => {
    expect(() => new Speko({ apiKey: 'sk_live_abc', baseUrl: 'https://api.test' })).toThrow(SpekoConfigError);
  });

  it('sends cell calls to baseUrl and router calls to routerUrl, with the same key', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => Response.json([]));
    vi.stubGlobal('fetch', fetchMock);
    const client = speko();
    await client.agents.list();
    await client.complete(params).catch(() => undefined);
    expect(fetchMock.mock.calls.map(([url]) => new URL(String(url)).origin)).toEqual([
      'https://api.test',
      'https://router.test',
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk_speko_test');
    }
  });

  it('names the missing host on the first call and sends nothing', async () => {
    vi.stubEnv('SPEKO_API_URL', '');
    vi.stubEnv('SPEKO_ROUTER_URL', '');
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const client = new Speko({ apiKey: 'sk_speko_test' });
    await expect(client.agents.list()).rejects.toThrow(/SPEKO_API_URL/);
    await expect(client.complete(params)).rejects.toThrow(/SPEKO_ROUTER_URL/);
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it('reads both hosts from the environment', async () => {
    vi.stubEnv('SPEKO_API_URL', 'https://env-api.test');
    vi.stubEnv('SPEKO_ROUTER_URL', 'https://env-router.test');
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => Response.json([]));
    vi.stubGlobal('fetch', fetchMock);
    const client = new Speko({ apiKey: 'sk_speko_test' });
    await client.agents.list();
    await client.complete(params).catch(() => undefined);
    expect(fetchMock.mock.calls.map(([url]) => new URL(String(url)).origin)).toEqual([
      'https://env-api.test',
      'https://env-router.test',
    ]);
    vi.unstubAllEnvs();
  });
});

describe('review round 1', () => {
  it('throws STREAM_TRUNCATED when the connection drops inside the final frame', async () => {
    const body = sse(llmStream);
    // Keep the terminal event name and half its JSON, with no closing blank line.
    const cut = body.slice(0, body.lastIndexOf('response.completed') + 40);
    stream(cut);
    const error = await collect(speko().completeStream(params)).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: 'STREAM_TRUNCATED' });
  });

  it('cancels the response body when the consumer stops early', async () => {
    const cancel = vi.fn();
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        // The first event only; the stream then stays open, like a long generation.
        controller.enqueue(encoder.encode(sse(llmStream.slice(0, 1))));
      },
      cancel,
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status: 200 })));
    for await (const event of speko().completeStream(params)) {
      expect(event.type).toBe('response.created');
      break;
    }
    expect(cancel).toHaveBeenCalled();
  });

  it('refuses a relative host before sending the key anywhere', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const client = new Speko({ apiKey: 'sk_speko_test', baseUrl: 'https://api.test', routerUrl: '/router' });
    await expect(client.complete(params)).rejects.toBeInstanceOf(SpekoConfigError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a host whose authority the URL parser would rewrite, on both hosts, before any request', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    for (const host of ['https:///relay', 'https:/\\relay', 'https:\\\\relay', 'https:\t//relay', 'https://\nrelay', 'https://relay.test\\@evil.test']) {
      const router = new Speko({ apiKey: 'sk_speko_test', baseUrl: 'https://api.test', routerUrl: host });
      await expect(router.complete(params), host).rejects.toBeInstanceOf(SpekoConfigError);
      const api = new Speko({ apiKey: 'sk_speko_test', baseUrl: host, routerUrl: 'https://router.test' });
      await expect(api.agents.list(), host).rejects.toBeInstanceOf(SpekoConfigError);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends only the chosen routing arm and the LLMRequest fields', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({}));
    vi.stubGlobal('fetch', fetchMock);
    const loose = {
      ...params,
      routing: { mode: 'explicit', model: 'openai/gpt-5.2', objective: 'cost', allow_providers: [] },
      extra: true,
    } as unknown as Parameters<Speko['complete']>[0];
    await speko().complete(loose);
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body));
    expect(body).toEqual({
      input: params.input,
      max_output_tokens: 64,
      routing: { mode: 'explicit', model: 'openai/gpt-5.2' },
      stream: false,
    });
  });
});

describe('review round 2', () => {
  const noFetch = () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it.each([
    [{ objective: 'cost' }],
    [{ mode: 'Auto' }],
    [{ mode: 'explicit', model: 'gpt-5.2' }],
    [{ mode: 'explicit', model: '/gpt-5.2' }],
  ])('refuses routing %j before any request', async (routing) => {
    const fetchMock = noFetch();
    const call = speko().complete({ ...params, routing } as unknown as Parameters<Speko['complete']>[0]);
    await expect(call).rejects.toBeInstanceOf(SpekoConfigError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('accepts explicit routing with a provider or the provider/model form', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({}));
    vi.stubGlobal('fetch', fetchMock);
    await speko().complete({ ...params, routing: { mode: 'explicit', provider: 'openai', model: 'gpt-5.2' } });
    await speko().complete({ ...params, routing: { mode: 'explicit', model: 'openai/gpt-5.2' } });
    const routings = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).routing);
    expect(routings).toEqual([
      { mode: 'explicit', provider: 'openai', model: 'gpt-5.2' },
      { mode: 'explicit', model: 'openai/gpt-5.2' },
    ]);
  });

  it.each(['https:api.test', 'https:/api.test', 'http://'])('refuses the malformed host %s', async (routerUrl) => {
    const fetchMock = noFetch();
    const client = new Speko({ apiKey: 'sk_speko_test', baseUrl: 'https://api.test', routerUrl });
    await expect(client.complete(params)).rejects.toBeInstanceOf(SpekoConfigError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('projects input items, content parts and response_format onto their closed shapes', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({}));
    vi.stubGlobal('fetch', fetchMock);
    const loose = {
      input: [
        { type: 'message', role: 'user', name: 'x', content: [{ type: 'text', text: 'Hi', cache: true }] },
        { type: 'function_call', call_id: 'c1', name: 'f', arguments: '{}', id: 'stray' },
        { type: 'function_result', call_id: 'c1', result: 'ok', is_error: true },
      ],
      max_output_tokens: 64,
      response_format: { type: 'json_schema', name: 'out', schema: { type: 'object', extra: 1 }, other: 2 },
    } as unknown as Parameters<Speko['complete']>[0];
    await speko().complete(loose);
    const body = JSON.parse(String(fetchMock.mock.calls[0]![1]?.body));
    expect(body.input).toEqual([
      { type: 'message', role: 'user', content: [{ type: 'text', text: 'Hi' }] },
      { type: 'function_call', call_id: 'c1', name: 'f', arguments: '{}' },
      { type: 'function_result', call_id: 'c1', result: 'ok' },
    ]);
    expect(body.response_format).toEqual({ type: 'json_schema', name: 'out', schema: { type: 'object', extra: 1 } });
  });

  it.each([
    [{ stop_reason: 'done', usage: {} }],
    [{ stop_reason: 'stop', usage: [] }],
  ])('refuses the framed but invalid terminal event %j', async (data) => {
    const frames = [...llmStream.slice(0, -1), { event: 'response.completed', schema: 'ResponseCompleted', data }];
    stream(sse(frames as typeof llmStream));
    await expect(collect(speko().completeStream(params))).rejects.toMatchObject({ code: 'STREAM_TRUNCATED' });
  });

  it('accepts an empty usage object on the terminal event', async () => {
    const frames = [
      ...llmStream.slice(0, -1),
      { event: 'response.completed', schema: 'ResponseCompleted', data: { stop_reason: 'stop', usage: {} } },
    ];
    stream(sse(frames as typeof llmStream));
    const events = await collect(speko().completeStream(params));
    expect(events.at(-1)?.type).toBe('response.completed');
  });

  it('refuses array data on a known event', async () => {
    stream('event: response.text.delta\ndata: [1]\n\n');
    await expect(collect(speko().completeStream(params))).rejects.toMatchObject({ code: 'STREAM_MALFORMED' });
  });

  it('finishes the iterator even when the body cancel never settles', async () => {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(sse(llmStream.slice(0, 1))));
      },
      cancel: () => new Promise<void>(() => undefined),
    });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status: 200 })));
    let seen = 0;
    for await (const event of speko().completeStream(params)) {
      expect(event.type).toBe('response.created');
      seen += 1;
      break;
    }
    expect(seen).toBe(1);
  });

  it('sends no transcription options', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ text: '', route: {}, usage: {} }));
    vi.stubGlobal('fetch', fetchMock);
    const wav = new Uint8Array(44);
    wav.set(new TextEncoder().encode('RIFF'), 0);
    wav.set(new TextEncoder().encode('WAVE'), 8);
    const loose = { language: 'en', keywords: ['Speko'], diarization: true } as unknown as Parameters<Speko['transcribe']>[1];
    await speko().transcribe(wav, loose);
    const form = fetchMock.mock.calls[0]![1]?.body as FormData;
    expect(JSON.parse(await (form.get('request') as Blob).text())).toEqual({ language: 'en' });
  });
});

describe('review round 3', () => {
  it.each([
    ['transcribe', (s: Speko) => s.transcribe(router.emptyWav(), { routing: null } as never)],
    ['synthesize', (s: Speko) => s.synthesize('Hi', { audio: { encoding: 'pcm_s16le', sample_rate_hz: 24000, channels: 1 }, routing: null } as never)],
    ['complete', (s: Speko) => s.complete({ ...params, routing: null } as never)],
  ])('%s refuses null routing before any request', async (_name, call) => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    await expect(call(speko())).rejects.toBeInstanceOf(SpekoConfigError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a blank provider even with a provider/model model', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const routing = { mode: 'explicit', provider: ' ', model: 'openai/gpt-5.2' } as never;
    await expect(speko().complete({ ...params, routing })).rejects.toBeInstanceOf(SpekoConfigError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('releases the body lock when the iterator closes', async () => {
    const response = new Response(sse(llmStream), { status: 200 });
    vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(response));
    await collect(speko().completeStream(params));
    expect(response.body?.locked).toBe(false);
  });
});

it('synthesizeStream yields before the response ends and cancels an early break', async () => {
  const cancel = vi.fn<() => void>();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array([1, 2])); },
    cancel,
  });
  const fetchMock = vi.fn(async () => new Response(stream, { headers: { 'speko-provider': 'cartesia' } }));
  vi.stubGlobal('fetch', fetchMock);
  const speko = new Speko({ apiKey: 'sk_speko_test', routerUrl: 'https://router.test' });
  const result = await speko.synthesizeStream('Hello', {
    audio: { encoding: 'pcm_s16le', channels: 1, sample_rate_hz: 24000 },
    idempotencyKey: 'voice-test',
  });
  expect(result.provider).toBe('cartesia');
  for await (const chunk of result) {
    expect(chunk).toEqual(new Uint8Array([1, 2]));
    break;
  }
  expect(cancel).toHaveBeenCalledOnce();
  expect(fetchMock).toHaveBeenCalledWith('https://router.test/v1/tts/speech', expect.objectContaining({
    headers: expect.objectContaining({ 'Idempotency-Key': 'voice-test' }),
  }));
});

it('serializes native file transcription options in the multipart request', async () => {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(router.transcription));
  vi.stubGlobal('fetch', fetchMock);
  const audio = new TextEncoder().encode('RIFFxxxxWAVE');
  await speko().transcribe(audio, { options: { keywords: ['Speko'], word_timestamps: true, diarization: false } });
  const form = fetchMock.mock.calls[0]?.[1]?.body as FormData;
  expect(JSON.parse(await (form.get('request') as Blob).text())).toEqual({
    options: { keywords: ['Speko'], word_timestamps: true, diarization: false },
  });
});

it('sends original encoded bytes and Scribe file settings, and preserves confidence', async () => {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ...router.transcription, confidence: 0 }));
  vi.stubGlobal('fetch', fetchMock);
  const audio = new Uint8Array([0xff, 0xfb, 0x90, 0x00]);
  const provider_options = { elevenlabs: { numbers_format: 'digits' as const, secondary_language_codes: ['es', 'fr'] } };
  const result = await speko().transcribe(audio, {
    routing: { mode: 'explicit', provider: 'elevenlabs', model: 'scribe_v3_live' },
    options: { keywords: ['Speko'], diarization: false, provider_options },
  });
  const form = fetchMock.mock.calls[0]?.[1]?.body as FormData;
  expect(JSON.parse(await (form.get('request') as Blob).text())).toEqual({
    routing: { mode: 'explicit', provider: 'elevenlabs', model: 'scribe_v3_live' },
    options: { keywords: ['Speko'], diarization: false, provider_options },
  });
  expect(new Uint8Array(await (form.get('audio') as Blob).arrayBuffer())).toEqual(audio);
  expect(result.confidence).toBe(0);
});

it('streams file transcription events without turning the audio into JSON', async () => {
  const events = sse([
    { event: 'meta', data: { provider: 'deepgram', model: 'nova-3' } },
    { event: 'transcript', data: { text: 'hello', isFinal: true } },
    { event: 'done', data: { text: 'hello', provider: 'deepgram', model: 'nova-3' } },
  ]);
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(events));
  vi.stubGlobal('fetch', fetchMock);
  const audio = new Uint8Array([0xff, 0xf3]);
  const result = [];
  for await (const event of speko().transcribeStream(audio, { language: 'en', contentType: 'audio/mpeg' })) {
    result.push(event.type);
  }
  expect(result).toEqual(['meta', 'transcript', 'done']);
  expect(fetchMock.mock.calls[0]?.[0]).toBe('https://router.test/v1/transcribe');
  expect(await (fetchMock.mock.calls[0]?.[1]?.body as Blob).arrayBuffer()).toEqual(audio.buffer);
});

it('does not deliver already-buffered transcription events after cancellation', async () => {
  const response = new Response(sse([
    { event: 'meta', data: { provider: 'deepgram', model: 'nova-3' } },
    { event: 'transcript', data: { text: 'hello', isFinal: true } },
    { event: 'done', data: { text: 'hello', provider: 'deepgram', model: 'nova-3' } },
  ]));
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockResolvedValue(response));
  const abort = new AbortController();
  const stream = speko().transcribeStream(new Uint8Array([1]), { language: 'en', signal: abort.signal });
  expect((await stream.next()).value).toMatchObject({ type: 'meta' });
  abort.abort();
  await expect(stream.next()).rejects.toMatchObject({ name: 'AbortError' });
  expect(response.body?.locked).toBe(false);
});
