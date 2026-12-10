import { SpekoApiError, SpekoConfigError } from './errors.js';
import { parseErrorJson, type HttpClient } from './http.js';
import type {
  AutoRouting,
  CompleteParams,
  Routing,
  CompleteResult,
  CompleteStreamEvent,
  InputItem,
  RouterCallOptions,
  SynthesizeOptions,
  SynthesizeResult,
  SynthesizeStreamResult,
  TranscribeOptions,
  TranscribeResult,
  TranscribeStreamEvent,
  TranscribeStreamOptions,
} from './types/router.js';

const STREAM_EVENTS = new Set([
  'response.created',
  'response.item.added',
  'response.text.delta',
  'response.function_call_arguments.delta',
  'response.item.completed',
  'response.completed',
]);

/**
 * Speech and LLM calls on the router host. The router admits each request
 * against the key's organization, picks a provider and bills it.
 */
export class RouterCalls {
  constructor(private readonly http: HttpClient) {}

  /**
   * `POST /v1/stt/transcriptions`: batch transcription of one PCM16 WAV
   * clip, at most 7,200 seconds and 64 MiB. Other containers are refused
   * here, before any upload.
   */
  async transcribe(audio: Uint8Array, options: TranscribeOptions = {}): Promise<TranscribeResult> {
    if (!isWav(audio)) {
      throw new SpekoConfigError(
        'Speko: transcribe takes a PCM16 WAV clip (RIFF/WAVE). Convert other formats before sending.',
      );
    }
    const { idempotencyKey, signal, routing, language } = options;
    const request: Record<string, unknown> = {};
    if (routing !== undefined) request['routing'] = routingWire(routing);
    if (language) request['language'] = language;
    const { keywords, word_timestamps, diarization } = options.options ?? {};
    const batchOptions = {
      ...(keywords?.length && { keywords }),
      ...(word_timestamps !== undefined && { word_timestamps }),
      ...(diarization !== undefined && { diarization }),
    };
    if (Object.keys(batchOptions).length) request['options'] = batchOptions;

    const form = new FormData();
    // Part order matters: the router hashes `request`, then `audio`.
    form.append(
      'request',
      new Blob([JSON.stringify(request)], { type: 'application/json' }),
      'request.json',
    );
    form.append('audio', new Blob([audio as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' }), 'audio.wav');

    const { body } = await this.http.postMultipart<TranscribeResult>(
      '/v1/stt/transcriptions',
      form,
      idempotency(idempotencyKey),
      signal,
    );
    return body;
  }

  /** Read the router's file transcription events. Sends one upload without retrying it. */
  async *transcribeStream(audio: Uint8Array, options: TranscribeStreamOptions): AsyncIterableIterator<TranscribeStreamEvent> {
    const { language, optimizeFor, contentType, constraints, keywords, wordTimestamps, signal } = options;
    const mediaType = contentType ?? 'audio/wav';
    const headers: Record<string, string> = {
      Accept: 'text/event-stream',
      'Content-Type': mediaType,
      'X-Speko-Intent': JSON.stringify({ language, optimizeFor }),
    };
    if (constraints) headers['X-Speko-Constraints'] = JSON.stringify(constraints);
    if (keywords?.length || wordTimestamps) {
      headers['X-Speko-Stt-Options'] = JSON.stringify({ keywords, wordTimestamps });
    }
    let done: TranscribeStreamEvent | undefined;
    const frames = this.http.requestSse('POST', '/v1/transcribe',
      new Blob([audio as Uint8Array<ArrayBuffer>], { type: mediaType }), signal, headers);
    for await (const { event, data } of frames) {
      if (event === 'error') {
        const { message, code, details } = parseErrorJson(data, 'Transcription stream failed');
        throw new SpekoApiError(message, 0, code, details);
      }
      if (event !== 'meta' && event !== 'transcript' && event !== 'done') continue;
      if (!isPlainObject(data)) throw new SpekoApiError('Malformed transcription event', 0, 'STREAM_MALFORMED');
      const frame = { ...data, type: event } as TranscribeStreamEvent;
      if (frame.type === 'done') {
        if (typeof frame.text !== 'string' || typeof frame.provider !== 'string' || typeof frame.model !== 'string') {
          throw new SpekoApiError('Malformed transcription result', 0, 'STREAM_MALFORMED');
        }
        done = frame;
        break;
      }
      yield frame;
    }
    signal?.throwIfAborted();
    if (!done) throw new SpekoApiError('Transcription stream ended without done', 0, 'STREAM_TRUNCATED');
    yield done;
  }

  /** `POST /v1/tts/speech`: raw audio in the requested format. */
  async synthesize(text: string, options: SynthesizeOptions): Promise<SynthesizeResult> {
    const { idempotencyKey, signal } = options;
    const { bytes, headers } = await this.http.requestBinary(
      'POST', '/v1/tts/speech', speechBody(text, options), signal, idempotency(idempotencyKey),
    );
    return { audio: bytes, ...speechMetadata(headers) };
  }

  /** Read the native speech response as audio arrives. */
  async synthesizeStream(text: string, options: SynthesizeOptions): Promise<SynthesizeStreamResult> {
    const { idempotencyKey, signal } = options;
    const { chunks, headers, close } = await this.http.requestBinaryStream(
      '/v1/tts/speech', speechBody(text, options), signal, idempotency(idempotencyKey),
    );
    return { ...speechMetadata(headers), close, [Symbol.asyncIterator]: () => chunks[Symbol.asyncIterator]() };
  }

  /** `POST /v1/llm/responses` as one JSON body. */
  async complete(params: CompleteParams): Promise<CompleteResult> {
    const { idempotencyKey, signal } = params;
    return this.http.post<CompleteResult>(
      '/v1/llm/responses',
      { ...llmBody(params), stream: false },
      signal,
      idempotency(idempotencyKey),
    );
  }

  /**
   * `POST /v1/llm/responses` with `stream: true`. Yields each event; throws
   * on an `error` event, and when the stream closes without
   * `response.completed` (a truncated stream).
   */
  async *completeStream(params: CompleteParams): AsyncIterableIterator<CompleteStreamEvent> {
    const { idempotencyKey, signal } = params;
    const frames = this.http.requestSse(
      'POST',
      '/v1/llm/responses',
      { ...llmBody(params), stream: true },
      signal,
      { ...idempotency(idempotencyKey), Accept: 'text/event-stream' },
    );
    for await (const frame of frames) {
      if (frame.event === 'error') {
        const { message, code, details } = parseErrorJson(frame.data, 'Stream failed');
        throw new SpekoApiError(message, 0, code, details);
      }
      if (!STREAM_EVENTS.has(frame.event)) continue;
      if (!isPlainObject(frame.data)) {
        throw new SpekoApiError(`Malformed ${frame.event} event in the response stream`, 0, 'STREAM_MALFORMED');
      }
      const event = { ...(frame.data as object), type: frame.event } as CompleteStreamEvent;
      if (event.type === 'response.completed') {
        // The terminal event must carry the stop reason and usage; anything
        // less is a stream cut inside its last frame, not a finished answer.
        const data = frame.data as { stop_reason?: unknown; usage?: unknown };
        if (typeof data.stop_reason !== 'string' || !STOP_REASONS.has(data.stop_reason) || !isPlainObject(data.usage)) {
          throw new SpekoApiError('The response stream ended with an incomplete response.completed', 0, 'STREAM_TRUNCATED');
        }
        yield event;
        return;
      }
      yield event;
    }
    throw new SpekoApiError(
      'The response stream ended without response.completed',
      0,
      'STREAM_TRUNCATED',
    );
  }
}

function speechBody(text: string, options: SynthesizeOptions): Record<string, unknown> {
  const { audio, routing, voice, language, provider_options } = options;
  return {
    input: text,
    audio: { encoding: audio.encoding, sample_rate_hz: audio.sample_rate_hz, channels: audio.channels },
    ...(routing !== undefined && { routing: routingWire(routing) }),
    ...(voice && { voice }),
    ...(language && { language }),
    ...(provider_options && { options: { provider_options } }),
  };
}

function speechMetadata(headers: Record<string, string>): Omit<SynthesizeResult, 'audio'> {
  const characters = headers['speko-usage-characters'];
  return {
    contentType: headers['content-type'] ?? null,
    provider: headers['speko-provider'] ?? null,
    model: headers['speko-model'] ?? null,
    region: headers['speko-region'] ?? null,
    requestId: headers['speko-request-id'] ?? null,
    attemptId: headers['speko-attempt-id'] ?? null,
    characters: characters !== undefined && characters !== '' ? Number(characters) : null,
  };
}

const STOP_REASONS = new Set(['stop', 'max_output_tokens', 'tool_call']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

/**
 * The fields of the chosen routing arm only: the router rejects cross-arm
 * fields. An unknown mode, or explicit routing without a provider (given, or
 * as the `"provider/model"` prefix), is refused here, before anything is
 * billed under a routing the caller did not mean.
 */
export function routingWire(routing: Routing): Record<string, unknown> {
  if (!isPlainObject(routing)) {
    throw new SpekoConfigError(
      `Speko: routing must be an object, got ${JSON.stringify(routing)}. Omit routing for the default.`,
    );
  }
  const loose = routing as { mode?: unknown; provider?: unknown; model?: unknown };
  if (loose.mode === 'explicit') {
    const model = loose.model;
    const slash = typeof model === 'string' ? model.indexOf('/') : -1;
    const combined =
      slash > 0 && nonBlank((model as string).slice(0, slash)) && nonBlank((model as string).slice(slash + 1));
    // The router takes the provider from the model prefix only when the
    // provider field is absent or empty; any other provider must be real.
    const providerGiven = loose.provider !== undefined && loose.provider !== '';
    const providerOk = providerGiven ? nonBlank(loose.provider) : combined;
    if (!nonBlank(model) || !providerOk) {
      throw new SpekoConfigError(
        'Speko: explicit routing needs a provider and a model: { mode: "explicit", provider, model } or model "provider/model".',
      );
    }
    return {
      mode: 'explicit',
      ...(loose.provider !== undefined && { provider: loose.provider }),
      model,
    };
  }
  if (loose.mode !== 'auto') {
    throw new SpekoConfigError(
      `Speko: routing mode must be "auto" or "explicit", got ${JSON.stringify(loose.mode)}. Omit routing for the default.`,
    );
  }
  const auto = routing as unknown as AutoRouting;
  return {
    mode: 'auto',
    ...(auto.objective !== undefined && { objective: auto.objective }),
    ...(auto.allow_providers !== undefined && { allow_providers: auto.allow_providers }),
    ...(auto.deny_providers !== undefined && { deny_providers: auto.deny_providers }),
  };
}

/** The LLMRequest fields only (it is a closed object), without `stream`. */
function llmBody(params: CompleteParams): Record<string, unknown> {
  return {
    input: params.input.map(inputItemWire),
    max_output_tokens: params.max_output_tokens,
    ...(params.routing !== undefined && { routing: routingWire(params.routing) }),
    ...(params.tools !== undefined && {
      tools: params.tools.map((tool) => ({
        name: tool.name,
        ...(tool.description !== undefined && { description: tool.description }),
        ...(tool.parameters !== undefined && { parameters: tool.parameters }),
      })),
    }),
    ...(params.response_format !== undefined && {
      response_format: {
        type: params.response_format.type,
        name: params.response_format.name,
        // The schema itself is the caller's JSON Schema and is sent as is.
        schema: params.response_format.schema,
        ...(params.response_format.strict !== undefined && { strict: params.response_format.strict }),
      },
    }),
    ...(params.temperature !== undefined && { temperature: params.temperature }),
    ...(params.top_p !== undefined && { top_p: params.top_p }),
  };
}

/** An input item's own fields only: every item arm is a closed object. */
function inputItemWire(item: InputItem): Record<string, unknown> {
  switch (item.type) {
    case 'message':
      return {
        type: 'message',
        role: item.role,
        content: item.content.map((part) => ({ type: part.type, text: part.text })),
      };
    case 'function_call':
      return { type: 'function_call', call_id: item.call_id, name: item.name, arguments: item.arguments };
    case 'function_result':
      return {
        type: 'function_result',
        call_id: item.call_id,
        ...(item.result !== undefined && { result: item.result }),
      };
    default:
      throw new SpekoConfigError(
        `Speko: unknown input item type ${JSON.stringify((item as { type?: unknown }).type)}`,
      );
  }
}

function idempotency(key: RouterCallOptions['idempotencyKey']): Record<string, string> {
  return { 'Idempotency-Key': key ?? globalThis.crypto.randomUUID() };
}

/** A RIFF/WAVE header: bytes 0-3 `RIFF`, 8-11 `WAVE`. */
export function isWav(audio: Uint8Array): boolean {
  if (audio.byteLength < 12) return false;
  const tag = (offset: number) =>
    String.fromCharCode(audio[offset]!, audio[offset + 1]!, audio[offset + 2]!, audio[offset + 3]!);
  return tag(0) === 'RIFF' && tag(8) === 'WAVE';
}
