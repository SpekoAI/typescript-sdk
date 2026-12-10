import { USER_AGENT, type HttpClient } from '../http.js';

const adapter = 'google.live.v1';
const providerEndpoint = 'wss://generativelanguage.googleapis.com/ws/' +
  'google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
const validModel = /^(?:models\/)?[a-zA-Z0-9._-]{1,128}$/;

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
    readonly provider: 'google';
    readonly adapter: typeof adapter;
    readonly transport: 'websocket';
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
  readonly providerToken?: string;
  /** Send BYOK lifecycle events. Managed sessions always report usage. Browser apps need a signed CORS origin. */
  readonly reportLifecycle?: boolean;
  readonly instructions?: string;
  readonly tools?: readonly { readonly name: string; readonly description?: string; readonly parameters: object }[];
  readonly onEvent?: (frame: RealtimeFrame) => void;
}
export interface RealtimeConnectParams extends RealtimeOptions {
  readonly model: string;
  readonly idempotencyKey?: string;
}

function validatePlan(plan: RealtimePlan, apiOrigin: string): URL {
  const route = plan?.route;
  if (plan?.execution?.placement !== 'client' || plan.execution.provider_route !== 'provider_direct' ||
      route?.provider !== 'google' || route.adapter !== adapter ||
      route.transport !== 'websocket' || route.endpoint !== providerEndpoint || !validModel.test(route.model) ||
      !(Date.parse(plan.expires_at) > Date.now())) {
    throw new TypeError('The cell did not issue a usable Gemini Live client plan.');
  }
  if (plan.execution.credential_source === 'managed') {
    const credential = route.credential;
    const usage = plan.reservation?.usage;
    const interval = plan.telemetry.flush_interval_ms;
    if (credential?.kind !== 'bearer' || !(Date.parse(credential.expires_at) > Date.now()) ||
        usage?.unit !== 'duration_seconds' || !Number.isSafeInteger(usage.authorized_units * 1000) ||
        usage.authorized_units <= 0 || interval === undefined || !Number.isInteger(interval) ||
        interval < 1000 || interval > 60_000) {
      throw new TypeError('The cell did not issue a usable managed Gemini Live credential and allowance.');
    }
  } else if (plan.execution.credential_source !== 'byok' || route.credential !== undefined) {
    throw new TypeError('The cell did not issue a usable BYOK Gemini Live client plan.');
  }
  const telemetry = new URL(plan.telemetry.endpoint);
  if (telemetry.protocol !== 'https:' || telemetry.origin !== new URL(apiOrigin).origin ||
      telemetry.pathname !== '/v1/runtime-events' ||
      telemetry.username || telemetry.password || telemetry.search || telemetry.hash) {
    throw new TypeError('The telemetry endpoint is outside the API origin.');
  }
  return telemetry;
}

/** Provider-direct Gemini Live PCM16 and tool control with a cell-issued or customer token. */
export class RealtimeSession {
  readonly inputSampleRate = 16000;
  readonly outputSampleRate = 24000;
  #socket: WebSocket;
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

  private constructor(socket: WebSocket, plan: RealtimePlan, endpoint: URL, reportLifecycle: boolean) {
    this.#socket = socket;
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
    validateProviderToken(token);
    const url = new URL(providerEndpoint);
    url.searchParams.set('access_token', token);
    const generationConfig = {
      responseModalities: ['AUDIO'],
      ...(plan.route.model.endsWith('-extended-thinking') ? {thinkingConfig: {thinkingLevel: 'low'}} : {}),
      ...(plan.route.voice ? {speechConfig: {voiceConfig: {prebuiltVoiceConfig: {voiceName: plan.route.voice}}}} : {}),
    };
    const payload = JSON.stringify({setup: {
      model: `models/${plan.route.model.replace(/^models\//, '')}`,
      generationConfig, inputAudioTranscription: {}, outputAudioTranscription: {},
      ...(options.instructions === undefined ? {} : {systemInstruction: {parts: [{text: options.instructions}]}}),
      ...(options.tools?.length ? {tools: [{functionDeclarations: options.tools}]} : {}),
    }});
    const started = performance.now();
    const flushInterval = plan.telemetry.flush_interval_ms;
    const socket = new WebSocket(url);
    socket.binaryType = 'arraybuffer';
    const session = new RealtimeSession(socket, plan, telemetry, options.reportLifecycle === true);
    await new Promise<void>((resolve, reject) => {
      const fail = () => {
        clearTimeout(timer);
        reject(new Error('Gemini Live did not accept the session setup.'));
      };
      const timer = setTimeout(() => {
        fail();
        socket.close();
      }, 10_000);
      socket.addEventListener('error', () => { if (!session.#ready) fail(); });
      socket.addEventListener('close', () => {
        if (!session.#ready) fail();
        if (session.#ready || (managed && session.#connectedAt !== undefined)) void session.#finish();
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
          if (!Object.hasOwn(frame, 'setupComplete')) { fail(); socket.close(); return; }
          session.#ready = true;
          clearTimeout(timer);
          void session.#report(() => [session.#event('session.opened', {
            provider_open_ms: Math.max(0, Math.floor(performance.now() - started)),
          })]);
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
    if (!pcm.byteLength || pcm.byteLength % 2) throw new TypeError('Expected nonempty mono PCM16 at 16000 Hz.');
    let binary = '';
    for (let offset = 0; offset < pcm.length; offset += 8192) {
      binary += String.fromCharCode(...pcm.subarray(offset, offset + 8192));
    }
    this.#send({realtimeInput: {audio: {mimeType: 'audio/pcm;rate=16000', data: btoa(binary)}}});
  }

  commit(): void { this.#send({realtimeInput: {audioStreamEnd: true}}); }

  sendToolResult(callId: string, output: unknown): void {
    const name = this.#tools.get(callId);
    if (!name) throw new TypeError('Unknown or cancelled Gemini Live tool call.');
    const response = output && typeof output === 'object' && !Array.isArray(output) ? output : {result: output};
    this.#send({toolResponse: {functionResponses: [{id: callId, name, response}]}});
    this.#tools.delete(callId);
  }

  async close(): Promise<void> {
    const finished = this.#finish();
    try { this.#socket.close(1000, 'client_closed'); } finally { await finished; }
  }

  #send(frame: RealtimeFrame): void {
    if (this.#finished || this.#socket.readyState !== WebSocket.OPEN) throw new Error('Realtime session is closed.');
    this.#socket.send(JSON.stringify(frame));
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
    if (typeof WebSocket === 'undefined') throw new Error('Realtime requires the global WebSocket API.');
    if (params.providerToken !== undefined) validateProviderToken(params.providerToken);
    const credentialSource = params.providerToken === undefined ? 'managed' : 'byok';
    const plan = await this.createPlan({...params, credentialSource});
    if (plan.execution.credential_source !== credentialSource) throw new TypeError('Unexpected realtime credential source.');
    return RealtimeSession.open(plan, this.apiOrigin!, {reportLifecycle: true, ...params});
  }

  /** Server-side operation. Return only this short-lived plan to your browser. */
  createPlan(params: Pick<RealtimeConnectParams, 'model' | 'idempotencyKey'> & {readonly credentialSource?: 'managed' | 'byok'}): Promise<RealtimePlan> {
    if (!this.apiOrigin || new URL(this.apiOrigin).protocol !== 'https:') {
      throw new TypeError('Provider-direct realtime requires an HTTPS API host.');
    }
    if (!validModel.test(params.model)) throw new TypeError('Expected a Gemini Live model name.');
    return this.http.post<RealtimePlan>('/v1/session-plans', {
      kind: 'realtime', protocol: 'speko.voice.v0', protocol_revision: 3,
      runtime: {
        name: 'typescript-sdk-realtime', version: USER_AGENT.split('/').at(-1),
        instance_id: 'typescript-sdk-realtime', placement: 'client',
        provider_routes: ['provider_direct'], adapters: [adapter],
      },
      execution: {provider_route: 'provider_direct', credential_source: params.credentialSource ?? 'byok', relay_policy: 'forbidden'},
      request: {provider: 'google', model: params.model.replace(/^models\//, '')},
      media: {encoding: 'pcm_s16le', sample_rate_hz: 16000, channels: 1},
    }, undefined, {
      'Idempotency-Key': params.idempotencyKey ?? crypto.randomUUID(),
      'Speko-Protocol-Revision': '3',
    });
  }
}

function validateProviderToken(token: string | undefined): asserts token is string {
  if (typeof token !== 'string' || !/^auth_tokens\/[^\s/?#]+$/.test(token)) {
    throw new TypeError('Expected a Gemini Live ephemeral token.');
  }
}
