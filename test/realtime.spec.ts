import { afterEach, expect, it, vi } from 'vitest';
import { RealtimeSession, Speko, type RealtimePlan } from '../src/index.js';

const endpoint = 'wss://generativelanguage.googleapis.com/ws/' +
  'google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';

function plan(): RealtimePlan {
  return {
    session_id: 'sess_test', attempt_id: 'att_test', expires_at: new Date(Date.now() + 30_000).toISOString(),
    execution: {placement: 'client', provider_route: 'provider_direct', credential_source: 'byok'},
    route: {
      provider: 'google', adapter: 'google.live.v1', transport: 'websocket',
      endpoint, model: 'gemini-test',
    },
    telemetry: {endpoint: 'https://cell.test/v1/runtime-events', token: 'plan'},
  };
}

class Socket extends EventTarget {
  static readonly OPEN = 1;
  static instances: Socket[] = [];
  readonly sent: unknown[] = [];
  readonly readyState = Socket.OPEN;
  binaryType = '';

  constructor(readonly url: URL) {
    super();
    Socket.instances.push(this);
    queueMicrotask(() => {
      this.dispatchEvent(new Event('open'));
      this.accept({setupComplete: {}});
    });
  }

  accept(frame: object): void {
    this.dispatchEvent(new MessageEvent('message', {data: JSON.stringify(frame)}));
  }

  send(frame: string): void { this.sent.push(JSON.parse(frame)); }
  close(): void { this.dispatchEvent(new Event('close')); }
}

afterEach(() => {
  vi.unstubAllGlobals();
  Socket.instances = [];
});

it('issues a client plan and sends direct PCM, commit and tool results', async () => {
  vi.stubGlobal('WebSocket', Socket);
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => url.endsWith('/session-plans')
    ? Response.json(plan(), {status: 201})
    : new Response(null, {status: 204}));
  vi.stubGlobal('fetch', fetchMock);
  const sdk = new Speko({apiKey: 'sk_speko_test', baseUrl: 'https://cell.test'});
  const onEvent = vi.fn();
  const providerToken = 'auth_tokens/provider';
  const session = await sdk.realtime.connect({model: 'gemini-test', providerToken, idempotencyKey: 'first', onEvent});
  const [socket] = Socket.instances;
  expect(socket?.url.href).toBe(endpoint + '?access_token=auth_tokens%2Fprovider');
  const body = String(fetchMock.mock.calls[0]?.[1]?.body);
  expect(JSON.parse(body).execution.credential_source).toBe('byok');
  expect(body).not.toContain(providerToken);
  expect(fetchMock.mock.calls[0]).toEqual([
    'https://cell.test/v1/session-plans',
    expect.objectContaining({headers: expect.objectContaining({
      Authorization: 'Bearer sk_speko_test', 'Idempotency-Key': 'first', 'Speko-Protocol-Revision': '3',
    })}),
  ]);
  session.sendAudio(new Uint8Array([0, 1]));
  session.commit();
  const call = {toolCall: {functionCalls: [{id: 'test-call', name: 'lookup'}]}};
  socket.accept(call);
  expect(onEvent).toHaveBeenCalledWith(call);
  session.sendToolResult('test-call', {ok: true});
  expect(socket.sent.slice(1)).toEqual([
    {realtimeInput: {audio: {mimeType: 'audio/pcm;rate=16000', data: 'AAE='}}},
    {realtimeInput: {audioStreamEnd: true}},
    {toolResponse: {functionResponses: [{id: 'test-call', name: 'lookup', response: {ok: true}}]}},
  ]);
  expect(() => session.sendToolResult('test-call', {})).toThrow('Unknown or cancelled');
  await session.close();
  expect(fetchMock.mock.calls.slice(1).map(([, init]) => JSON.parse(String(init?.body)).events[0].type))
    .toEqual(['session.opened', 'session.closed']);
});

it('rejects a foreign telemetry origin before opening the WebSocket', async () => {
  vi.stubGlobal('WebSocket', Socket);
  await expect(RealtimeSession.open({
    ...plan(), telemetry: {endpoint: 'https://elsewhere.test/v1/runtime-events', token: 'plan'},
  }, 'https://cell.test', {providerToken: 'auth_tokens/provider'})).rejects.toThrow('outside the API origin');
  expect(Socket.instances).toHaveLength(0);
});

it('does not POST a plan with a durable key over HTTP', () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  const sdk = new Speko({apiKey: 'sk_speko_test', baseUrl: 'http://cell.test'});
  expect(() => sdk.realtime.createPlan({model: 'gemini-test'})).toThrow('HTTPS');
  expect(fetchMock).not.toHaveBeenCalled();
});

it('uses the managed plan credential and retries the same capped close report', async () => {
  vi.stubGlobal('WebSocket', Socket);
  const now = vi.spyOn(performance, 'now');
  now.mockReturnValue(1000);
  const base = plan();
  const managed: RealtimePlan = {
    ...base,
    execution: {...base.execution, credential_source: 'managed'},
    route: {...base.route, credential: {kind: 'bearer', value: 'auth_tokens/managed-test', expires_at: base.expires_at}},
    reservation: {usage: {unit: 'duration_seconds', authorized_units: 2}},
    telemetry: {...base.telemetry, flush_interval_ms: 60_000},
  };
  const terminalBodies: string[] = [];
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/session-plans')) return Response.json(managed, {status: 201});
    const body = String(init?.body);
    if (JSON.parse(body).events.some((event: {type: string}) => event.type === 'session.closed')) {
      terminalBodies.push(body);
      if (terminalBodies.length === 1) return new Response(null, {status: 503});
    }
    return new Response(null, {status: 204});
  });
  vi.stubGlobal('fetch', fetchMock);
  try {
    const sdk = new Speko({apiKey: 'sk_speko_test', baseUrl: 'https://cell.test'});
    const session = await sdk.realtime.connect({model: 'gemini-test', reportLifecycle: false});
    expect(Socket.instances[0]?.url.searchParams.get('access_token')).toBe('auth_tokens/managed-test');
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)).execution.credential_source).toBe('managed');
    now.mockReturnValue(9500);
    await session.close();
    expect(terminalBodies).toHaveLength(2);
    expect(terminalBodies[0]).toBe(terminalBodies[1]);
    expect(JSON.parse(terminalBodies[0]!).events).toMatchObject([
      {type: 'usage.reported', attempt_id: 'att_test', data: {unit: 'duration_seconds', quantity_millis: 2000}},
      {type: 'session.closed'},
    ]);
  } finally {
    now.mockRestore();
  }
});
