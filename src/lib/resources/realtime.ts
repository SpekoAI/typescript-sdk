import { USER_AGENT, type HttpClient } from '../http.js';
import { OpenAIWebRTC } from './realtime-webrtc.js';

const routes = {
  google: {
    adapter: 'google.live.v1', transport: 'websocket', rate: 16000,
    endpoint: 'wss://generativelanguage.googleapis.com/ws/' +
      'google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained',
  },
  xai: {adapter: 'xai.realtime.v1', transport: 'websocket', rate: 24000, endpoint: 'wss://api.x.ai/v1/realtime'},
  openai: {adapter: 'openai.realtime.v1', transport: 'webrtc', rate: 24000, endpoint: 'https://api.openai.com/v1/realtime/calls'},
} as const;

export type RealtimeProvider = keyof typeof routes;
const validModel = /^[a-zA-Z0-9._-]{1,128}$/;

function modelName(provider: RealtimeProvider, model: string): string {
  return provider === 'google' ? model.replace(/^models\//, '') : model;
}

export interface RealtimePlan {
  readonly session_id: string;
  readonly attempt_id: string;
  readonly expires_at: string;
  readonly execution: {
    readonly placement: 'client';
    readonly provider_route: 'provider_direct';
    readonly credential_source: 'byok' | 'managed';
  };
  readonly route: {
    readonly provider: RealtimeProvider;
    readonly adapter: typeof routes[RealtimeProvider]['adapter'];
    readonly transport: 'websocket' | 'webrtc';
    readonly endpoint: string;
    readonly model: string;
    readonly voice?: string;
    readonly credential?: {readonly kind: 'bearer'; readonly value: string; readonly expires_at: string};
  };
  readonly reservation?: {
    readonly usage: {readonly unit: 'duration_seconds'; readonly authorized_units: number};
  };
  readonly telemetry: { readonly endpoint: string; readonly token: string; readonly flush_interval_ms?: number };
}

export type RealtimeFrame = Record<string, unknown>;
export interface RealtimeOptions {
  /** Short-lived token minted by your provider account. */
  readonly providerToken?: string;
  /** Send BYOK lifecycle events. Managed sessions always report usage. Browser apps need a signed CORS origin. */
  readonly reportLifecycle?: boolean;
  /** xAI uses server VAD by default. Enable this to control turns with commit(). */
  readonly manualTurns?: boolean;
  readonly instructions?: string;
  readonly tools?: readonly { readonly name: string; readonly description?: string; readonly parameters: object }[];
  readonly onEvent?: (frame: RealtimeFrame) => void;
}
export interface RealtimeConnectParams extends RealtimeOptions {
  readonly provider?: RealtimeProvider;
  readonly model: string;
  readonly idempotencyKey?: string;
}

function validatePlan(plan: RealtimePlan, apiOrigin: string): URL {
  const route = plan?.route;
  const spec = route && Object.hasOwn(routes, route.provider) ? routes[route.provider] : undefined;
  const label = route?.provider === 'google' ? 'Gemini Live' : 'provider-direct';
  if (plan?.execution?.placement !== 'client' || plan.execution.provider_route !== 'provider_direct' ||
      !route || !spec || route.adapter !== spec.adapter ||
      route.transport !== spec.transport || route.endpoint !== spec.endpoint ||
      typeof route.model !== 'string' || !validModel.test(modelName(route.provider, route.model)) ||
      !(Date.parse(plan.expires_at) > Date.now())) {
    throw new TypeError(`The cell did not issue a usable ${label} client plan.`);
  }
  if (plan.execution.credential_source === 'managed') {
    if (route.provider !== 'google') throw new TypeError('Managed direct realtime is supported only for Gemini Live.');
    const credential = route.credential;
    const usage = plan.reservation?.usage;
    const interval = plan.telemetry?.flush_interval_ms;
    if (credential?.kind !== 'bearer' || !(Date.parse(credential.expires_at) > Date.now()) ||
        usage?.unit !== 'duration_seconds' || !Number.isSafeInteger(usage.authorized_units * 1000) ||
        usage.authorized_units <= 0 || interval === undefined || !Number.isInteger(interval) ||
        interval < 1000 || interval > 60_000) {
      throw new TypeError('The cell did not issue a usable managed Gemini Live credential and allowance.');
    }
  } else if (plan.execution.credential_source !== 'byok' || route.credential !== undefined) {
    throw new TypeError(`The cell did not issue a usable BYOK ${label} client plan.`);
  }
  const telemetry = new URL(plan.telemetry.endpoint);
  if (telemetry.protocol !== 'https:' || telemetry.origin !== new URL(apiOrigin).origin ||
      telemetry.pathname !== '/v1/runtime-events' ||
      telemetry.username || telemetry.password || telemetry.search || telemetry.hash) {
    throw new TypeError('The telemetry endpoint is outside the API origin.');
  }
  return telemetry;
}

/** Provider-direct PCM16 and tool control. */
export class RealtimeSession {
  readonly inputSampleRate: 16000 | 24000;
  readonly outputSampleRate = 24000;
  #socket?: WebSocket;
  #webrtc?: OpenAIWebRTC;
  #provider: RealtimeProvider;
  #manualTurns: boolean;
  #sessionId: string;
  #attemptId: string;
  #expiresAt: string;
  #telemetry: Readonly<{endpoint: string; token: string}> | undefined;
  #tools = new Map<string, string>();
  #finished: Promise<void> | undefined;
  #connectedAt: number | undefined;
  #ready = false;
  #authorizedMillis: number | undefined;
  #reportTimer: ReturnType<typeof setInterval> | undefined;
  #sequence = 1;

  private constructor(plan: RealtimePlan, endpoint: URL, reportLifecycle: boolean, manualTurns: boolean) {
    this.#provider = plan.route.provider;
    this.#manualTurns = manualTurns;
    this.inputSampleRate = routes[this.#provider].rate;
    this.#sessionId = plan.session_id;
    this.#attemptId = plan.attempt_id;
    this.#expiresAt = plan.expires_at;
    const managed = plan.execution.credential_source === 'managed';
    this.#telemetry = managed || reportLifecycle ? {endpoint: endpoint.href, token: plan.telemetry.token} : undefined;
    this.#authorizedMillis = managed ? plan.reservation!.usage.authorized_units * 1000 : undefined;
  }

  /** In a browser, pass only a short-lived plan obtained by your backend. */
  static async open(plan: RealtimePlan, apiOrigin: string, options: RealtimeOptions = {}): Promise<RealtimeSession> {
    const telemetry = validatePlan(plan, apiOrigin);
    const managed = plan.execution.credential_source === 'managed';
    if (managed && options.providerToken !== undefined) throw new TypeError('A managed plan supplies its own provider token.');
    const token = managed ? plan.route.credential?.value : options.providerToken;
    const {provider, model, endpoint} = plan.route;
    validateProviderToken(provider, token);
    const session = new RealtimeSession(plan, telemetry, options.reportLifecycle === true, options.manualTurns === true);
    const started = performance.now();
    if (provider === 'openai') {
      session.#webrtc = await OpenAIWebRTC.open(endpoint, token, model, JSON.stringify(sessionUpdate(plan, options)),
        frame => options.onEvent?.(frame), () => {
          void session.#finish();
          options.onEvent?.({type: 'close', reason: 'webrtc_disconnected'});
        });
      session.#reportOpened(started);
      return session;
    }
    const url = new URL(endpoint);
    url.searchParams.set(provider === 'google' ? 'access_token' : 'model', provider === 'google' ? token : model);
    const generationConfig = {
      responseModalities: ['AUDIO'],
      ...(plan.route.model.endsWith('-extended-thinking') ? {thinkingConfig: {thinkingLevel: 'low'}} : {}),
      ...(plan.route.voice ? {speechConfig: {voiceConfig: {prebuiltVoiceConfig: {voiceName: plan.route.voice}}}} : {}),
    };
    const payload = JSON.stringify(provider === 'xai' ? sessionUpdate(plan, options) : {setup: {
      model: `models/${plan.route.model.replace(/^models\//, '')}`,
      generationConfig, inputAudioTranscription: {}, outputAudioTranscription: {},
      ...(options.instructions === undefined ? {} : {systemInstruction: {parts: [{text: options.instructions}]}}),
      ...(options.tools?.length ? {tools: [{functionDeclarations: options.tools}]} : {}),
    }});
    const flushInterval = plan.telemetry.flush_interval_ms;
    const socket = provider === 'xai' ? new WebSocket(url, [`xai-client-secret.${token}`]) : new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    session.#socket = socket;
    await new Promise<void>((resolve, reject) => {
      const fail = () => {
        clearTimeout(timer);
        reject(new Error(`${provider === 'google' ? 'Gemini Live' : 'xAI Realtime'} did not accept the session setup.`));
      };
      const timer = setTimeout(() => {
        fail();
        socket.close();
      }, 10_000);
      socket.addEventListener('error', () => {
        if (!session.#ready) { fail(); socket.close(); }
        else if (provider === 'xai') options.onEvent?.({type: 'error', code: 'WS_ERROR'});
      });
      socket.addEventListener('close', event => {
        if (!session.#ready) fail();
        const notify = provider === 'xai' && session.#ready && !session.#finished;
        if (session.#ready || (managed && session.#connectedAt !== undefined)) void session.#finish();
        if (notify) options.onEvent?.({type: 'close', code: event.code, reason: event.reason});
      });
      socket.addEventListener('open', () => {
        session.#connectedAt = performance.now();
        if (managed) session.#reportTimer = setInterval(() => {
          void session.#report(() => [session.#usageEvent(performance.now())]);
        }, flushInterval);
        try { socket.send(payload); } catch { fail(); socket.close(); }
      }, {once: true});
      socket.addEventListener('message', (event) => {
        let frame: RealtimeFrame;
        try {
          const raw = typeof event.data === 'string' ? event.data : new TextDecoder().decode(event.data);
          frame = JSON.parse(raw) as RealtimeFrame;
          if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return;
        } catch { return; }
        if (!session.#ready) {
          if (provider === 'xai' && frame.type !== 'session.updated' && frame.type !== 'error') return;
          if (provider === 'google' ? !Object.hasOwn(frame, 'setupComplete') : frame.type === 'error') {
            fail(); socket.close(); return;
          }
          session.#ready = true;
          clearTimeout(timer);
          session.#reportOpened(started);
          resolve();
          return;
        }
        const calls = (frame.toolCall as {functionCalls?: unknown} | undefined)?.functionCalls;
        if (Array.isArray(calls)) {
          for (const call of calls) {
            if (typeof call?.id === 'string' && typeof call.name === 'string') session.#tools.set(call.id, call.name);
          }
        }
        const cancelled = (frame.toolCallCancellation as {ids?: unknown} | undefined)?.ids;
        if (Array.isArray(cancelled)) {
          for (const id of cancelled) if (typeof id === 'string') session.#tools.delete(id);
        }
        options.onEvent?.(frame);
      });
    });
    return session;
  }

  get sessionId(): string { return this.#sessionId; }
  get expiresAt(): string { return this.#expiresAt; }

  sendAudio(pcm: Uint8Array): void {
    if (!pcm.byteLength || pcm.byteLength % 2) {
      throw new TypeError(`Expected nonempty mono PCM16 at ${this.inputSampleRate} Hz.`);
    }
    if (this.#webrtc) {
      // Keep each message inside the peer's data-channel message size and
      // on the same ordered channel as commit() and response.create.
      for (let offset = 0; offset < pcm.length; offset += 8192) {
        const audio = btoa(String.fromCharCode(...pcm.subarray(offset, offset + 8192)));
        this.#send({type: 'input_audio_buffer.append', audio});
      }
      return;
    }
    let binary = '';
    for (let offset = 0; offset < pcm.length; offset += 8192) {
      binary += String.fromCharCode(...pcm.subarray(offset, offset + 8192));
    }
    this.#send(this.#provider === 'xai'
      ? {type: 'input_audio_buffer.append', audio: btoa(binary)}
      : {realtimeInput: {audio: {mimeType: 'audio/pcm;rate=16000', data: btoa(binary)}}});
  }

  /** Signal the end of an input turn. With xAI VAD, speech can also end a turn. */
  commit(): void {
    if (this.#provider !== 'google') {
      this.#send({type: 'input_audio_buffer.commit'});
      if (this.#provider === 'openai' || this.#manualTurns) this.#send({type: 'response.create'});
      return;
    }
    this.#send({realtimeInput: {audioStreamEnd: true}});
  }

  sendToolResult(callId: string, output: unknown): void {
    if (this.#provider !== 'google') {
      this.#send({type: 'conversation.item.create', item: {
        type: 'function_call_output', call_id: callId,
        output: typeof output === 'string' ? output : JSON.stringify(output ?? null),
      }});
      this.#send({type: 'response.create'});
      return;
    }
    const name = this.#tools.get(callId);
    if (!name) throw new TypeError('Unknown or cancelled Gemini Live tool call.');
    const response = output && typeof output === 'object' && !Array.isArray(output) ? output : {result: output};
    this.#send({toolResponse: {functionResponses: [{id: callId, name, response}]}});
    this.#tools.delete(callId);
  }

  async close(): Promise<void> {
    const finished = this.#finish();
    try {
      this.#webrtc?.close(false);
      this.#socket?.close(1000, 'client_closed');
    } finally { await finished; }
  }

  #send(frame: RealtimeFrame): void {
    if (this.#finished) throw new Error('Realtime session is closed.');
    if (this.#webrtc) { this.#webrtc.send(JSON.stringify(frame)); return; }
    if (this.#socket?.readyState !== WebSocket.OPEN) throw new Error('Realtime session is closed.');
    this.#socket.send(JSON.stringify(frame));
  }

  #reportOpened(started: number): void {
    void this.#report(() => [this.#event('session.opened', {
      provider_open_ms: Math.max(0, Math.floor(performance.now() - started)),
    })]);
  }

  #finish(): Promise<void> {
    if (!this.#finished) {
      clearInterval(this.#reportTimer);
      this.#tools.clear();
      const closedAt = performance.now();
      this.#finished = this.#report(() => {
        const events = this.#authorizedMillis === undefined ? [] : [this.#usageEvent(closedAt)];
        events.push(this.#event('session.closed'));
        return events;
      }, this.#authorizedMillis !== undefined);
    }
    return this.#finished;
  }

  #usageEvent(at: number): RealtimeFrame {
    const elapsed = this.#connectedAt === undefined ? 0 : Math.max(0, Math.floor(at - this.#connectedAt));
    return this.#event('usage.reported', {
      unit: 'duration_seconds', quantity_millis: Math.min(this.#authorizedMillis!, elapsed),
    });
  }

  #event(type: string, data?: RealtimeFrame): RealtimeFrame {
    return {
      type, sequence: this.#sequence++, data, event_id: crypto.randomUUID(), created_at_ms: Date.now(),
      session_id: this.#sessionId, attempt_id: this.#attemptId,
    };
  }

  async #report(events: () => RealtimeFrame[], terminalUsage = false): Promise<void> {
    const telemetry = this.#telemetry;
    if (!telemetry) return;
    let body: string;
    try { body = JSON.stringify({events: events()}); } catch { return; }
    for (let attempt = 0; attempt < (terminalUsage ? 2 : 1); attempt++) {
      try {
        const response = await fetch(telemetry.endpoint, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(2000), keepalive: terminalUsage,
          headers: {Authorization: `Bearer ${telemetry.token}`, 'Content-Type': 'application/json'},
          body,
        });
        if (response.ok || (response.status < 500 && response.status !== 429)) return;
      } catch { /* The cell can still settle from an earlier report. */ }
    }
  }
}

export class Realtime {
  constructor(private readonly http: HttpClient, private readonly apiOrigin: string | undefined) {}

  async connect(params: RealtimeConnectParams): Promise<RealtimeSession> {
    const provider = params.provider ?? 'google';
    if (provider === 'openai') OpenAIWebRTC.requireSupport();
    else if (typeof WebSocket === 'undefined') throw new Error('Realtime requires the global WebSocket API.');
    const credentialSource = params.providerToken === undefined ? 'managed' : 'byok';
    if (credentialSource === 'byok') validateProviderToken(provider, params.providerToken);
    const plan = await this.createPlan({...params, credentialSource});
    const requestedModel = modelName(provider, params.model);
    if (plan.execution.credential_source !== credentialSource || plan.route.provider !== provider ||
        (requestedModel !== 'auto' && modelName(provider, plan.route.model) !== requestedModel)) {
      throw new TypeError('Unexpected realtime plan route or credential source.');
    }
    return RealtimeSession.open(plan, this.apiOrigin!, {reportLifecycle: true, ...params});
  }

  /** Server-side operation. Return only this short-lived plan to your browser. */
  createPlan(params: Pick<RealtimeConnectParams, 'provider' | 'model' | 'idempotencyKey'> & {readonly credentialSource?: 'managed' | 'byok'}): Promise<RealtimePlan> {
    if (!this.apiOrigin || new URL(this.apiOrigin).protocol !== 'https:') {
      throw new TypeError('Provider-direct realtime requires an HTTPS API host.');
    }
    const provider = params.provider ?? 'google';
    if (!Object.hasOwn(routes, provider)) throw new TypeError('Unsupported realtime provider.');
    const route = routes[provider];
    const model = modelName(provider, params.model);
    if (!validModel.test(model)) throw new TypeError('Invalid realtime model name.');
    if (params.credentialSource === 'managed' && provider !== 'google') {
      throw new TypeError('Managed direct realtime is supported only for Gemini Live.');
    }
    return this.http.post<RealtimePlan>('/v1/session-plans', {
      kind: 'realtime', protocol: 'speko.voice.v0', protocol_revision: 3,
      runtime: {
        name: 'typescript-sdk-realtime', version: USER_AGENT.split('/').at(-1),
        instance_id: 'typescript-sdk-realtime', placement: 'client',
        provider_routes: ['provider_direct'], adapters: [route.adapter],
      },
      execution: {provider_route: 'provider_direct', credential_source: params.credentialSource ?? 'byok', relay_policy: 'forbidden'},
      request: {provider, model},
      media: {encoding: 'pcm_s16le', sample_rate_hz: route.rate, channels: 1},
    }, undefined, {
      'Idempotency-Key': params.idempotencyKey ?? crypto.randomUUID(),
      'Speko-Protocol-Revision': '3',
    });
  }
}

function validateProviderToken(provider: RealtimeProvider, token: string | undefined): asserts token is string {
  const pattern = provider === 'google' ? /^auth_tokens\/[^\s/?#]+$/ :
    provider === 'openai' ? /^ek_[a-zA-Z0-9_-]+$/ : /^(?!sk[_-]|ek_|gwt1\.|Bearer\.)[a-zA-Z0-9._~-]+$/;
  if (typeof token !== 'string' || !pattern.test(token)) {
    throw new TypeError(provider === 'google' ? 'Expected a Gemini Live ephemeral token.' : 'Expected a provider ephemeral token.');
  }
}

function sessionUpdate(plan: RealtimePlan, options: RealtimeOptions): RealtimeFrame {
  const {provider, voice} = plan.route;
  const format = {type: 'audio/pcm', rate: 24000};
  const tools = options.tools?.map(tool => ({...tool, type: 'function'}));
  const audio = provider === 'xai'
    ? {input: {format, transcription: {model: 'grok-transcribe'}}, output: {format}}
    : {input: {format, transcription: {model: 'gpt-4o-mini-transcribe'}, turn_detection: null},
        output: {format, ...(voice ? {voice} : {})}};
  return {type: 'session.update', session: {
    ...(provider === 'xai' ? {turn_detection: options.manualTurns ? null : {type: 'server_vad'}, ...(voice ? {voice} : {})} :
      {type: 'realtime', output_modalities: ['audio']}),
    audio,
    ...(options.instructions === undefined ? {} : {instructions: options.instructions}),
    ...(tools?.length ? {tools, tool_choice: 'auto'} : {}),
  }};
}
