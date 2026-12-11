// Router (data plane) wire types: SpekoAI/gateway `relayapi/openapi.json`,
// the contract the router edge serves byte for byte. Field names are the
// wire's (snake_case) so a body can be compared with the spec directly.

/** `auto` lets the router rank providers; `explicit` pins `provider` and `model`. */
export type RoutingMode = 'auto' | 'explicit';
export type RoutingObjective = 'balanced' | 'quality' | 'latency' | 'cost';

/** The router ranks candidates. An omitted `objective` means `balanced`. */
export interface AutoRouting {
  mode: 'auto';
  objective?: RoutingObjective;
  /** Only these providers. Ids must not be blank. */
  allow_providers?: string[];
  /** Never these providers. Ids must not be blank. */
  deny_providers?: string[];
}

/**
 * One provider and model. `provider` may be omitted only when `model` is the
 * combined `"provider/model"` form, e.g. `{ mode: 'explicit', model: 'openai/gpt-5.2' }`.
 * A bare model without a provider is refused before the request.
 */
export type ExplicitRouting =
  | { mode: 'explicit'; provider: string; model: string }
  | { mode: 'explicit'; provider?: undefined; model: `${string}/${string}` };

/**
 * How the router picks a provider: a tagged union on `mode`. Fields of the
 * other arm are rejected by the router, so the SDK sends only the fields of
 * the chosen arm. Omitted entirely, routing means `{mode: 'auto', objective: 'balanced'}`.
 */
export type Routing = AutoRouting | ExplicitRouting;

/** Where the router sent the request. */
export interface Route {
  provider: string;
  model: string;
  region: string;
  attempt_id: string;
}

/** Units the router measured. Which fields appear depends on the route. */
export interface RouterUsage {
  duration_ms?: number;
  characters?: number;
  input_tokens?: number;
  cached_input_tokens?: number;
  cache_write_5m_tokens?: number;
  cache_write_1h_tokens?: number;
  incomplete?: boolean;
  output_tokens?: number;
  reasoning_tokens?: number;
  tool_calls?: number;
}

/** Vendor settings, namespaced by provider: `{ cartesia: { normalization: 'auto' } }`. */
export type ProviderOptions = Record<string, Record<string, boolean | number | string>>;

/** Options every router call takes. */
export interface RouterCallOptions {
  /**
   * The router requires an `Idempotency-Key` on every POST. The SDK sends a
   * random one when this is omitted. Pass your own to make a retry of the
   * same request safe: the router refuses a second run of a key it has seen.
   */
  idempotencyKey?: string;
  signal?: AbortSignal;
}

// --- Transcription (POST /v1/stt/transcriptions) -----------------------------

/** Options forwarded to eligible native batch transcription models. */
export interface BatchTranscriptionOptions {
  keywords?: string[];
  word_timestamps?: boolean;
  diarization?: boolean;
  /** Provider-specific settings for the Scribe v3 file route. */
  provider_options?: {
    elevenlabs?: {
      numbers_format?: 'digits' | 'words';
      secondary_language_codes?: readonly string[];
    };
  };
}

export interface TranscribeOptions extends RouterCallOptions {
  routing?: Routing;
  /** Language hint (BCP-47). */
  language?: string;
  options?: BatchTranscriptionOptions;
}

/** Inputs for the router's file transcription event endpoint. */
export interface TranscribeStreamOptions {
  language: string;
  optimizeFor?: 'balanced' | 'accuracy' | 'latency' | 'cost';
  constraints?: { allowedProviders?: { stt?: string[] } };
  contentType?: string;
  /** Compatibility hint reported in done.warnings. Use native transcribe for keyword bias. */
  keywords?: string[];
  /** Compatibility hint reported in done.warnings. Use native transcribe for word timings. */
  wordTimestamps?: boolean;
  signal?: AbortSignal;
}

interface TranscribeStreamRoute {
  provider: string;
  model: string;
  providerPath?: string;
  failoverCount?: number;
}

export type TranscribeStreamEvent =
  | ({ type: 'meta' } & TranscribeStreamRoute)
  | { type: 'transcript'; text: string; isFinal: boolean }
  | ({ type: 'done'; text: string; warnings?: Array<{ kind: string; provider: string; model: string; param: string; reason: string; message: string }> } & TranscribeStreamRoute);

export interface TranscriptWord {
  text: string;
  start_ms: number;
  end_ms: number;
  speaker?: string;
}

export interface TranscriptSegment {
  text: string;
  start_ms: number;
  end_ms: number;
  speaker?: string;
  language?: string;
}

export interface TranscribeResult {
  text: string;
  /** Provider confidence when available. */
  confidence?: number;
  segments?: TranscriptSegment[];
  words?: TranscriptWord[];
  translation?: string;
  route: Route;
  usage: RouterUsage;
}

// --- Speech (POST /v1/tts/speech) --------------------------------------------

export interface AudioConfig {
  encoding: 'pcm_s16le' | 'opus';
  /** 8000 to 192000. */
  sample_rate_hz: number;
  /** 1 to 8. */
  channels: number;
}

export interface SynthesizeOptions extends RouterCallOptions {
  /** The output format. Required: the router returns raw audio in exactly this format. */
  audio: AudioConfig;
  routing?: Routing;
  /** Optional in auto mode: the router picks a default voice for the provider. */
  voice?: string;
  /** Language hint; omitted means English. */
  language?: string;
  provider_options?: ProviderOptions;
}

export interface SynthesizeResult {
  /** Raw audio in the requested `audio` format. */
  audio: Uint8Array;
  contentType: string | null;
  provider: string | null;
  model: string | null;
  region: string | null;
  requestId: string | null;
  attemptId: string | null;
  /** Characters billed (`Speko-Usage-Characters`). */
  characters: number | null;
}

export interface SynthesizeStreamResult extends Omit<SynthesizeResult, 'audio'>, AsyncIterable<Uint8Array> {
  /** Close a response you do not intend to consume. */
  close(): void;
}

// --- LLM (POST /v1/llm/responses) ---------------------------------------------

export interface ContentPart {
  type: 'text';
  text: string;
}

export interface MessageItem {
  type: 'message';
  role: 'system' | 'user' | 'assistant';
  content: ContentPart[];
}

export interface AssistantMessageItem {
  type: 'message';
  role: 'assistant';
  content: ContentPart[];
}

export interface FunctionCallItem {
  type: 'function_call';
  call_id: string;
  name: string;
  /** JSON-encoded arguments. */
  arguments: string;
}

export interface FunctionResultItem {
  type: 'function_result';
  call_id: string;
  result?: string;
}

export interface StructuredJsonItem {
  type: 'structured_json';
  json: unknown;
}

/** History items: resend the whole conversation on every request. */
export type InputItem = MessageItem | FunctionCallItem | FunctionResultItem;
export type OutputItem = AssistantMessageItem | FunctionCallItem | StructuredJsonItem;

/** A tool the model may call. Your code runs it and sends a `function_result`. */
export interface FunctionTool {
  name: string;
  description?: string;
  /** JSON Schema of the arguments. */
  parameters?: unknown;
}

export interface ResponseFormat {
  type: 'json_schema';
  name: string;
  schema: unknown;
  strict?: boolean;
}

export type StopReason = 'stop' | 'max_output_tokens' | 'tool_call';

export interface CompleteParams extends RouterCallOptions {
  input: InputItem[];
  /** Required: the router reserves credit for the longest possible answer. */
  max_output_tokens: number;
  routing?: Routing;
  tools?: FunctionTool[];
  response_format?: ResponseFormat;
  /** 0 to 2. */
  temperature?: number;
  /** Above 0, at most 1. */
  top_p?: number;
}

export interface CompleteResult {
  id: string;
  route: Route;
  output: OutputItem[];
  stop_reason: StopReason;
  usage: RouterUsage;
}

/**
 * One server-sent event of a streamed response. Every stream ends with
 * exactly one `response.completed`; an `error` event is thrown as a
 * `SpekoApiError` instead of yielded.
 */
export type CompleteStreamEvent =
  | { type: 'response.created'; response_id: string }
  | { type: 'response.item.added'; output_index: number; item: Record<string, unknown> }
  | { type: 'response.text.delta'; output_index: number; delta: string }
  | { type: 'response.function_call_arguments.delta'; output_index: number; delta: string }
  | { type: 'response.item.completed'; output_index: number; item: OutputItem }
  | { type: 'response.completed'; stop_reason: StopReason; usage: RouterUsage };
