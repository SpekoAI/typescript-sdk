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
  static closesDuringSetup = false;
  readonly sent: unknown[] = [];
  readonly readyState = Socket.OPEN;
  binaryType = '';

  constructor(readonly url: URL, readonly protocols?: string[]) {
    super();
    Socket.instances.push(this);
    queueMicrotask(() => {
      this.dispatchEvent(new Event('open'));
      if (Socket.closesDuringSetup) this.close();
      else if (url.hostname === 'api.x.ai') {
        this.accept({type: 'session.created'});
        this.accept({type: 'session.updated'});
      } else this.accept({setupComplete: {}});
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
  vi.restoreAllMocks();
  Socket.instances = [];
  Socket.closesDuringSetup = false;
  vi.useRealTimers();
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
  vi.useFakeTimers({toFake: ['setInterval', 'clearInterval']});
  const now = vi.spyOn(performance, 'now');
  now.mockReturnValue(1000);
  const base = plan();
  const managed: RealtimePlan = {
    ...base,
    execution: {...base.execution, credential_source: 'managed'},
    route: {...base.route, credential: {kind: 'bearer', value: 'auth_tokens/managed-test', expires_at: base.expires_at}},
    reservation: {usage: {unit: 'duration_seconds', authorized_units: 2}},
    telemetry: {...base.telemetry, flush_interval_ms: 1000},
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
    now.mockReturnValue(1600);
    vi.advanceTimersByTime(1000);
    now.mockReturnValue(2200);
    vi.advanceTimersByTime(1000);
    expect(fetchMock.mock.calls.slice(2).map(([, init]) =>
      JSON.parse(String(init?.body)).events[0].data.quantity_millis)).toEqual([600, 1200]);
    now.mockReturnValue(9500);
    await session.close();
    expect(terminalBodies).toHaveLength(2);
    const callsAfterClose = fetchMock.mock.calls.length;
    vi.advanceTimersByTime(1000);
    expect(fetchMock).toHaveBeenCalledTimes(callsAfterClose);
    expect(terminalBodies[0]).toBe(terminalBodies[1]);
    expect(JSON.parse(terminalBodies[0]!).events).toMatchObject([
      {type: 'usage.reported', attempt_id: 'att_test', data: {unit: 'duration_seconds', quantity_millis: 2000}},
      {type: 'session.closed'},
    ]);
  } finally {
    now.mockRestore();
  }
});

it('reports an opened managed transport that closes during setup', async () => {
  Socket.closesDuringSetup = true;
  vi.stubGlobal('WebSocket', Socket);
  const fetchMock = vi.fn(async () => new Response(null, {status: 204}));
  vi.stubGlobal('fetch', fetchMock);
  const base = plan();
  await expect(RealtimeSession.open({
    ...base,
    execution: {...base.execution, credential_source: 'managed'},
    route: {...base.route, credential: {kind: 'bearer', value: 'auth_tokens/test', expires_at: base.expires_at}},
    reservation: {usage: {unit: 'duration_seconds', authorized_units: 30}},
    telemetry: {...base.telemetry, flush_interval_ms: 1000},
  }, 'https://cell.test')).rejects.toThrow('did not accept the session setup');
  expect(fetchMock).toHaveBeenCalledWith('https://cell.test/v1/runtime-events', expect.objectContaining({
    body: expect.stringContaining('"type":"usage.reported"'),
  }));
});

it('opens browser BYOK without telemetry or a UUID API', async () => {
  vi.stubGlobal('WebSocket', Socket);
  vi.stubGlobal('crypto', {});
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  const session = await RealtimeSession.open(plan(), 'https://cell.test', {providerToken: 'auth_tokens/test'});
  await session.close();
  expect(fetchMock).not.toHaveBeenCalled();
});

const xaiRoute = {
  provider: 'xai', adapter: 'xai.realtime.v1', transport: 'websocket',
  endpoint: 'wss://api.x.ai/v1/realtime', model: 'grok-voice-3.0',
} as const;

it('keeps the customer token out of Cell admission and supports xAI audio and tools', async () => {
  vi.stubGlobal('WebSocket', Socket);
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => url.endsWith('/session-plans')
    ? Response.json({...plan(), route: xaiRoute})
    : new Response(null, {status: 204}));
  vi.stubGlobal('fetch', fetchMock);
  const sdk = new Speko({apiKey: 'sk_speko_test', baseUrl: 'https://cell.test'});
  const token = 'xai-realtime-client-secret-test';
  const session = await sdk.realtime.connect({provider: 'xai', model: xaiRoute.model, providerToken: token});
  const [socket] = Socket.instances;
  expect(socket?.url.href).toBe(xaiRoute.endpoint + '?model=grok-voice-3.0');
  expect(socket?.protocols).toEqual([`xai-client-secret.${token}`]);
  const body = String(fetchMock.mock.calls[0]?.[1]?.body);
  expect(body).not.toContain(token);
  expect(JSON.parse(body)).toMatchObject({
    runtime: {adapters: ['xai.realtime.v1']}, request: {provider: 'xai', model: xaiRoute.model},
    media: {sample_rate_hz: 24000}, execution: {credential_source: 'byok'},
  });
  expect(session.inputSampleRate).toBe(24000);
  expect(socket?.sent[0]).toMatchObject({session: {
    turn_detection: {type: 'server_vad'}, audio: {input: {transcription: {model: 'grok-transcribe'}}},
  }});
  session.sendAudio(new Uint8Array([1, 2]));
  session.commit();
  session.sendToolResult('tool', {ok: true});
  expect(socket?.sent.map(frame => (frame as {type: string}).type)).toEqual([
    'session.update', 'input_audio_buffer.append', 'input_audio_buffer.commit',
    'response.create', 'conversation.item.create', 'response.create',
  ]);
  await session.close();
});

it('refuses a managed xAI plan and a substituted provider endpoint before dialing', async () => {
  vi.stubGlobal('WebSocket', Socket);
  await expect(RealtimeSession.open({
    ...plan(), route: xaiRoute, execution: {...plan().execution, credential_source: 'managed'},
  }, 'https://cell.test')).rejects.toThrow('Managed direct realtime');
  await expect(RealtimeSession.open({
    ...plan(), route: {...xaiRoute, endpoint: 'wss://outside.test/v1/realtime'},
  }, 'https://cell.test', {providerToken: 'customer-token'})).rejects.toThrow('usable');
  for (const providerToken of ['sk_speko_test', 'gwt1.cell-event-token', 'eyJheader.payload.signature', 'eyJheader..iv.ciphertext.tag', 'AIza' + 'x'.repeat(35)]) {
    await expect(RealtimeSession.open({...plan(), route: xaiRoute}, 'https://cell.test', {
      providerToken,
    })).rejects.toThrow('ephemeral');
  }
  expect(Socket.instances).toHaveLength(0);
});

it.each(['gpt-realtime', 'gpt-realtime-2025-08-28', 'expired plan'])(
  'checks OpenAI signaling and the provider session model %s', async reportedModel => {
  const sent: unknown[] = [];
  const channel = new EventTarget() as EventTarget & {
    readyState: string; send: (payload: string) => void; close: () => void;
  };
  channel.readyState = 'open';
  channel.send = payload => {
    const frame = JSON.parse(payload);
    sent.push(frame);
    if (frame.type === 'session.update') {
      channel.dispatchEvent(new MessageEvent('message', {data: JSON.stringify({type: 'session.updated', session: {model: reportedModel}})}));
    }
  };
  channel.close = vi.fn();
  const addTransceiver = vi.fn();
  const resume = vi.fn(async () => {});
  const close = vi.fn();
  const postSDP = vi.fn(async (_url: string, _init?: RequestInit) => new Response('answer', {status: 201}));
  const setRemoteDescription = vi.fn(async (_answer: object) => { channel.dispatchEvent(new Event('open')); });
  vi.stubGlobal('fetch', postSDP);
  vi.stubGlobal('MediaStream', class {});
  vi.stubGlobal('AudioContext', class {
    resume = resume;
    close = async () => {};
  });
  vi.stubGlobal('RTCPeerConnection', class extends EventTarget {
    localDescription?: {sdp: string};
    addTransceiver = addTransceiver;
    close = close;
    createDataChannel() { return channel; }
    async createOffer() {
      if (reportedModel === 'expired plan') {
        vi.spyOn(Date, 'now').mockReturnValue(Date.parse(openAIPlan.expires_at) + 1);
      }
      return {sdp: 'offer'};
    }
    async setLocalDescription(offer: {sdp: string}) { this.localDescription = offer; }
    setRemoteDescription = setRemoteDescription;
  });
  const openAIPlan: RealtimePlan = {...plan(), route: {
    provider: 'openai', adapter: 'openai.realtime.v1', transport: 'webrtc',
    endpoint: 'https://api.openai.com/v1/realtime/calls', model: 'gpt-realtime',
  }};
  const opening = RealtimeSession.open(openAIPlan, 'https://cell.test', {providerToken: 'ek_customer'});
  if (reportedModel !== 'gpt-realtime') {
    if (reportedModel === 'expired plan') {
      await expect(opening).rejects.toThrow('expired');
      expect(postSDP).not.toHaveBeenCalled();
    } else {
      await expect(opening).rejects.toThrow('differs from the Cell plan');
    }
    expect(channel.close).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    return;
  }
  const session = await opening;
  expect(session.inputSampleRate).toBe(24000);
  expect(addTransceiver).toHaveBeenCalledWith('audio', {direction: 'recvonly'});
  session.sendAudio(new Uint8Array([0, 64]));
  session.sendAudio(new Uint8Array([1, 2]));
  session.commit();
  session.sendAudio(new Uint8Array([3, 4]));
  expect(resume).toHaveBeenCalledTimes(4);
  session.sendToolResult('lookup', {ok: true});
  expect(sent).toEqual([
    expect.objectContaining({type: 'session.update'}),
    {type: 'input_audio_buffer.append', audio: 'AEA='},
    {type: 'input_audio_buffer.append', audio: 'AQI='},
    {type: 'input_audio_buffer.commit'}, {type: 'response.create'},
    {type: 'input_audio_buffer.append', audio: 'AwQ='},
    {type: 'conversation.item.create', item: {type: 'function_call_output', call_id: 'lookup', output: '{"ok":true}'}},
    {type: 'response.create'},
  ]);
  expect(setRemoteDescription).toHaveBeenCalledWith({type: 'answer', sdp: 'answer'});
  expect(postSDP).toHaveBeenCalledExactlyOnceWith('https://api.openai.com/v1/realtime/calls', expect.objectContaining({
    method: 'POST', redirect: 'error', body: 'offer',
    headers: {Authorization: 'Bearer ek_customer', 'Content-Type': 'application/sdp'},
  }));
  await session.close();
  expect(channel.close).toHaveBeenCalledOnce();
  expect(close).toHaveBeenCalledOnce();
});

it('accepts a concrete Gemini model chosen by the Cell for auto', async () => {
  vi.stubGlobal('WebSocket', Socket);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url.endsWith('/session-plans')
    ? Response.json(plan()) : new Response(null, {status: 204})));
  const sdk = new Speko({apiKey: 'sk_speko_test', baseUrl: 'https://cell.test'});
  const session = await sdk.realtime.connect({model: 'models/auto', providerToken: 'auth_tokens/customer'});
  await session.close();
});
