import { SpekoApiError, SpekoConfigError } from './errors.js';
import { parseErrorJson, type HttpClient } from './http.js';
import type {
  CompleteParams,
  CompleteResult,
  CompleteStreamEvent,
  RouterCallOptions,
  SynthesizeOptions,
  SynthesizeResult,
  TranscribeOptions,
  TranscribeResult,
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
    const { idempotencyKey, signal, routing, language, ...features } = options;
    const request: Record<string, unknown> = {};
    if (routing) request['routing'] = routing;
    if (language) request['language'] = language;
    if (Object.keys(features).length > 0) request['options'] = features;

    const form = new FormData();
    // Part order matters: the router hashes `request`, then `audio`.
    form.append(
      'request',
      new Blob([JSON.stringify(request)], { type: 'application/json' }),
      'request.json',
    );
    form.append('audio', new Blob([audio as Uint8Array<ArrayBuffer>], { type: 'audio/wav' }), 'audio.wav');

    const { body } = await this.http.postMultipart<TranscribeResult>(
      '/v1/stt/transcriptions',
      form,
      idempotency(idempotencyKey),
      signal,
    );
    return body;
  }

  /** `POST /v1/tts/speech`: raw audio in the requested format. */
  async synthesize(text: string, options: SynthesizeOptions): Promise<SynthesizeResult> {
    const { idempotencyKey, signal, audio, routing, voice, language, provider_options } = options;
    const body: Record<string, unknown> = { input: text, audio };
    if (routing) body['routing'] = routing;
    if (voice) body['voice'] = voice;
    if (language) body['language'] = language;
    if (provider_options) body['options'] = { provider_options };

    const { bytes, headers } = await this.http.requestBinary(
      'POST',
      '/v1/tts/speech',
      body,
      signal,
      idempotency(idempotencyKey),
    );
    const characters = headers['speko-usage-characters'];
    return {
      audio: bytes,
      contentType: headers['content-type'] ?? null,
      provider: headers['speko-provider'] ?? null,
      model: headers['speko-model'] ?? null,
      region: headers['speko-region'] ?? null,
      requestId: headers['speko-request-id'] ?? null,
      attemptId: headers['speko-attempt-id'] ?? null,
      characters: characters !== undefined && characters !== '' ? Number(characters) : null,
    };
  }

  /** `POST /v1/llm/responses` as one JSON body. */
  complete(params: CompleteParams): Promise<CompleteResult> {
    const { idempotencyKey, signal, ...body } = params;
    return this.http.post<CompleteResult>(
      '/v1/llm/responses',
      { ...body, stream: false },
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
    const { idempotencyKey, signal, ...body } = params;
    const frames = this.http.requestSse(
      'POST',
      '/v1/llm/responses',
      { ...body, stream: true },
      signal,
      { ...idempotency(idempotencyKey), Accept: 'text/event-stream' },
    );
    for await (const frame of frames) {
      if (frame.event === 'error') {
        const { message, code, details } = parseErrorJson(frame.data, 'Stream failed');
        throw new SpekoApiError(message, 0, code, details);
      }
      if (!STREAM_EVENTS.has(frame.event)) continue;
      const event = { ...(frame.data as object), type: frame.event } as CompleteStreamEvent;
      yield event;
      if (event.type === 'response.completed') return;
    }
    throw new SpekoApiError(
      'The response stream ended without response.completed',
      0,
      'STREAM_TRUNCATED',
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
