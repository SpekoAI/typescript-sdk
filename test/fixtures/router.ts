// Wire fixtures for the router, built from the relayapi contract that the
// router edge serves byte for byte: SpekoAI/gateway relayapi/openapi.json at
// commit 0e0f0052dd40c8cdd6aa20e0314e2f3bbfa7bc32, copied unchanged to ./relayapi-openapi.json.
// test/wire.spec.ts validates each fixture, and each body the SDK sends,
// against that copy.
import type { CompleteResult, TranscribeResult } from '../../src/index.js';

export const RELAYAPI_SOURCE_COMMIT = '0e0f0052dd40c8cdd6aa20e0314e2f3bbfa7bc32';

const route = { provider: 'deepgram', model: 'nova-3', region: 'eu-west-1', attempt_id: 'att_1' };

/** `TranscriptionResponse`. */
export const transcription = {
  text: 'hello world',
  segments: [{ text: 'hello world', start_ms: 0, end_ms: 900 }],
  route,
  usage: { duration_ms: 900 },
} satisfies TranscribeResult;

/** `LLMResponse`. */
export const llmResponse = {
  id: 'resp_1',
  route: { provider: 'openai', model: 'gpt-4.1-mini', region: 'eu-west-1', attempt_id: 'att_2' },
  output: [{ type: 'message', role: 'assistant', content: [{ type: 'text', text: 'Hi!' }] }],
  stop_reason: 'stop',
  usage: { input_tokens: 5, output_tokens: 2 },
} satisfies CompleteResult;

/** One SSE frame per stream event schema, in order, ending with `response.completed`. */
export const llmStream: Array<{ event: string; schema: string; data: Record<string, unknown> }> = [
  { event: 'response.created', schema: 'ResponseCreated', data: { response_id: 'resp_1' } },
  {
    event: 'response.item.added',
    schema: 'ResponseItemAdded',
    data: { output_index: 0, item: { type: 'message', role: 'assistant', content: [] } },
  },
  { event: 'response.text.delta', schema: 'ResponseTextDelta', data: { output_index: 0, delta: 'Hi' } },
  {
    event: 'response.item.completed',
    schema: 'ResponseItemCompleted',
    data: {
      output_index: 0,
      item: { type: 'message', role: 'assistant', content: [{ type: 'text', text: 'Hi' }] },
    },
  },
  {
    event: 'response.completed',
    schema: 'ResponseCompleted',
    data: { stop_reason: 'stop', usage: { input_tokens: 5, output_tokens: 1 } },
  },
];

/** `ErrorEnvelope`. */
export const routerError = {
  error: {
    code: 'insufficient_credit',
    message: 'The organization has no credit left.',
    hint: 'Top up the workspace balance.',
    retryable: false,
    request_id: 'req_1',
  },
};

export function sse(frames: Array<{ event: string; data: unknown }>): string {
  return frames.map((f) => `event: ${f.event}\ndata: ${JSON.stringify(f.data)}\n\n`).join('');
}

/** A 44-byte PCM16 WAV header with no samples. */
export function emptyWav(): Uint8Array {
  const bytes = new Uint8Array(44);
  const ascii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i);
  };
  ascii(0, 'RIFF');
  ascii(8, 'WAVE');
  ascii(12, 'fmt ');
  ascii(36, 'data');
  return bytes;
}
