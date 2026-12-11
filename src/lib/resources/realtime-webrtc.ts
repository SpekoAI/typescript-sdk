import type { RealtimeFrame } from './realtime.js';

const sampleRate = 24000;
const setupTimeout = 10_000;

/**
 * Browser media primitives are described structurally so importing the SDK
 * remains type-safe in Node-only projects whose TypeScript libs omit `dom`.
 * The constructors are still resolved from the real browser global at runtime.
 */
interface BrowserMediaStreamTrack {
  readonly kind?: string;
  stop(): void;
}

interface BrowserMediaStream {
  getAudioTracks(): BrowserMediaStreamTrack[];
}

interface BrowserAudioBuffer {
  readonly duration: number;
  getChannelData(channel: number): Float32Array;
}

interface BrowserAudioBufferSource {
  buffer: BrowserAudioBuffer | null;
  connect(destination: unknown): void;
  disconnect(): void;
  start(when?: number): void;
  addEventListener(
    type: 'ended',
    listener: () => void,
    options?: { readonly once?: boolean },
  ): void;
}

interface BrowserAudioSource {
  connect(destination: unknown): void;
  disconnect(): void;
}

interface BrowserAudioProcessor {
  onaudioprocess:
    | ((event: { readonly inputBuffer: { getChannelData(channel: number): Float32Array } }) => void)
    | null;
  connect(destination: unknown): void;
  disconnect(): void;
}

interface BrowserAudioDestination {
  readonly stream: BrowserMediaStream;
}

interface BrowserAudioContext {
  readonly currentTime: number;
  readonly destination: unknown;
  readonly sampleRate: number;
  createBuffer(channels: number, length: number, sampleRate: number): BrowserAudioBuffer;
  createBufferSource(): BrowserAudioBufferSource;
  createMediaStreamDestination(): BrowserAudioDestination;
  createMediaStreamSource(stream: unknown): BrowserAudioSource;
  createScriptProcessor(
    bufferSize: number,
    inputChannels: number,
    outputChannels: number,
  ): BrowserAudioProcessor;
  close(): Promise<void>;
  resume(): Promise<void>;
}

interface BrowserDataChannel {
  readonly readyState: string;
  addEventListener(type: string, listener: (event: { readonly data?: unknown }) => void): void;
  close(): void;
  send(data: string): void;
}

interface BrowserPeerConnection {
  readonly connectionState: string;
  readonly localDescription: { readonly sdp?: string } | null;
  addEventListener(
    type: string,
    listener: (event: { readonly track?: BrowserMediaStreamTrack }) => void,
  ): void;
  addTrack(track: BrowserMediaStreamTrack, stream: BrowserMediaStream): void;
  close(): void;
  createDataChannel(label: string): BrowserDataChannel;
  createOffer(): Promise<unknown>;
  setLocalDescription(description: unknown): Promise<void>;
  setRemoteDescription(description: {
    readonly type: 'answer';
    readonly sdp: string;
  }): Promise<void>;
}

interface BrowserRealtimeGlobals {
  readonly AudioContext?: new (options?: { readonly sampleRate?: number }) => BrowserAudioContext;
  readonly MediaStream?: new (tracks?: readonly BrowserMediaStreamTrack[]) => unknown;
  readonly RTCPeerConnection?: new () => BrowserPeerConnection;
}

function browserRealtimeGlobals(): BrowserRealtimeGlobals {
  return globalThis as unknown as BrowserRealtimeGlobals;
}

export class OpenAIWebRTC {
  #channel?: BrowserDataChannel;
  #context?: BrowserAudioContext;
  #input?: BrowserAudioDestination;
  #output?: BrowserAudioSource;
  #processor?: BrowserAudioProcessor;
  #scheduledAt = 0;
  #lastInput?: BrowserAudioBufferSource;
  #closed = false;

  private constructor(private readonly peer: BrowserPeerConnection, private readonly onClose: () => void) {}

  static requireSupport() {
    const {RTCPeerConnection, AudioContext, MediaStream} = browserRealtimeGlobals();
    if (!RTCPeerConnection || !AudioContext || !MediaStream) {
      throw new Error('OpenAI Realtime requires browser WebRTC and Web Audio support.');
    }
    return {RTCPeerConnection, AudioContext, MediaStream};
  }

  static async open(
    endpoint: string, token: string, model: string, setup: string,
    onEvent: (frame: RealtimeFrame) => void, onClose: () => void,
  ): Promise<OpenAIWebRTC> {
    const {RTCPeerConnection, AudioContext, MediaStream} = this.requireSupport();
    const peer = new RTCPeerConnection();
    const connection = new OpenAIWebRTC(peer, onClose);
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const context = new AudioContext({sampleRate});
      connection.#context = context;
      const input = context.createMediaStreamDestination();
      connection.#input = input;
      const track = input.stream.getAudioTracks()[0];
      if (!track) throw new Error('Unable to create the OpenAI Realtime audio track.');
      peer.addTrack(track, input.stream);

      const channel = peer.createDataChannel('oai-events');
      connection.#channel = channel;
      let ready = false;
      let activeModel: unknown;
      const accepted = new Promise<void>((resolve, reject) => {
        const fail = (error: Error) => {
          if (ready) { connection.close(); return; }
          reject(error);
          abort.abort();
        };
        timer = setTimeout(() => fail(new Error('OpenAI Realtime session setup timed out.')), setupTimeout);
        channel.addEventListener('open', () => {
          try { connection.send(setup); }
          catch { fail(new Error('Could not configure the OpenAI Realtime session.')); }
        });
        channel.addEventListener('message', event => {
          if (connection.#closed || typeof event.data !== 'string') return;
          let frame: RealtimeFrame;
          try {
            frame = JSON.parse(event.data);
            if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return;
          } catch { return; }
          if (!ready) {
            if (frame.type === 'error') fail(new Error('OpenAI Realtime did not accept the session setup.'));
            if (frame.type === 'session.created' || frame.type === 'session.updated') {
              const reported = (frame.session as {model?: unknown} | undefined)?.model;
              activeModel = reported ?? activeModel;
              if (activeModel !== undefined && !matchesModel(model, activeModel)) {
                fail(new Error('OpenAI Realtime session model differs from the Cell plan.'));
                return;
              }
            }
            if (frame.type === 'session.updated') {
              if (!matchesModel(model, activeModel)) {
                fail(new Error('OpenAI Realtime did not confirm the session model.'));
                return;
              }
              ready = true;
              clearTimeout(timer);
              resolve();
            }
            return;
          }
          onEvent(frame);
        });
        const channelError = () => fail(new Error('OpenAI Realtime control channel closed.'));
        channel.addEventListener('close', channelError);
        channel.addEventListener('error', channelError);
        peer.addEventListener('connectionstatechange', () => {
          if (peer.connectionState === 'failed' || peer.connectionState === 'closed') channelError();
        });
      });
      peer.addEventListener('track', event => {
        if (event.track?.kind !== 'audio' || connection.#closed || connection.#output) return;
        connection.#output = context.createMediaStreamSource(new MediaStream([event.track]));
        const processor = context.createScriptProcessor(2048, 1, 1);
        connection.#processor = processor;
        processor.onaudioprocess = event => {
          if (!ready || connection.#closed) return;
          const pcm = toPCM16(event.inputBuffer.getChannelData(0), context.sampleRate);
          if (pcm) onEvent({type: 'response.output_audio.delta', delta: pcm});
        };
        connection.#output.connect(processor);
        processor.connect(context.destination);
      });
      await Promise.all([accepted, exchangeSDP(peer, endpoint, token, abort.signal)]);
      connection.assertOpen();
      void context.resume().catch(() => undefined);
      return connection;
    } catch (error) {
      connection.close(false);
      throw error;
    } finally {
      clearTimeout(timer);
      abort.abort();
    }
  }

  assertOpen(): void {
    if (this.#closed || this.#channel?.readyState !== 'open') throw new Error('Realtime session is closed.');
  }

  send(payload: string): void {
    this.assertOpen();
    this.#channel!.send(payload);
  }

  sendAudio(pcm: Uint8Array): void {
    this.assertOpen();
    const context = this.#context!;
    const count = pcm.byteLength / 2;
    const buffer = context.createBuffer(1, count, sampleRate);
    const samples = buffer.getChannelData(0);
    const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    for (let i = 0; i < count; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.#input!);
    this.#lastInput = source;
    source.addEventListener('ended', () => {
      if (this.#lastInput === source) this.#lastInput = undefined;
      source.disconnect();
    }, {once: true});
    const startAt = Math.max(context.currentTime + 0.005, this.#scheduledAt);
    source.start(startAt);
    this.#scheduledAt = startAt + buffer.duration;
    void context.resume().catch(() => undefined);
  }

  commitAudio(): void {
    this.assertOpen();
    const commit = () => {
      if (this.#closed || this.#channel?.readyState !== 'open') return;
      this.send('{"type":"input_audio_buffer.commit"}');
      this.send('{"type":"response.create"}');
    };
    // RTP and the data channel are separate. Let the queued Web Audio input
    // finish before submitting the control messages for that turn.
    if (this.#lastInput) this.#lastInput.addEventListener('ended', commit, {once: true});
    else commit();
  }

  close(notify = true): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#channel?.close();
    this.peer.close();
    this.#input?.stream.getAudioTracks().forEach(track => track.stop());
    this.#output?.disconnect();
    this.#processor?.disconnect();
    void this.#context?.close().catch(() => undefined);
    if (notify) this.onClose();
  }
}

async function exchangeSDP(peer: BrowserPeerConnection, endpoint: string, token: string, signal: AbortSignal): Promise<void> {
  await peer.setLocalDescription(await peer.createOffer());
  const offer = peer.localDescription?.sdp;
  if (!offer) throw new Error('OpenAI Realtime offer has no SDP.');
  signal.throwIfAborted();
  const response = await fetch(endpoint, {
    method: 'POST', redirect: 'error', signal,
    headers: {Authorization: `Bearer ${token}`, 'Content-Type': 'application/sdp'},
    body: offer,
  });
  if (!response.ok) throw new Error(`OpenAI Realtime setup failed with HTTP ${response.status}.`);
  const sdp = await response.text();
  if (!sdp || sdp.length > 128 * 1024) throw new Error('Invalid OpenAI Realtime SDP answer.');
  signal.throwIfAborted();
  await peer.setRemoteDescription({type: 'answer', sdp});
}

// Web Audio can choose a hardware rate even when asked for 24 kHz.
function toPCM16(samples: Float32Array, inputRate: number): string {
  const ratio = inputRate / sampleRate;
  const bytes = new Uint8Array(Math.floor(samples.length / ratio) * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < bytes.length / 2; i++) {
    const value = Math.max(-1, Math.min(1, samples[Math.floor(i * ratio)] ?? 0));
    view.setInt16(i * 2, value * (value < 0 ? 32768 : 32767), true);
  }
  return btoa(String.fromCharCode(...bytes));
}

function matchesModel(expected: string, actual: unknown): boolean {
  if (actual === expected) return true;
  return typeof actual === 'string' && actual.startsWith(expected + '-') &&
    /^\d{4}-\d{2}-\d{2}$/.test(actual.slice(expected.length + 1));
}
