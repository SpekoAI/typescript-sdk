import { SpekoConfigError } from './errors.js';
import { HttpClient } from './http.js';
import { Agents } from './resources/agents.js';
import { Callbacks } from './resources/callbacks.js';
import { Calls } from './resources/calls.js';
import { Credits } from './resources/credits.js';
import { KnowledgeBases } from './resources/knowledge-bases.js';
import { PhoneNumbers } from './resources/phone-numbers.js';
import { Realtime } from './resources/realtime.js';
import { Sessions } from './resources/sessions.js';
import { Sms } from './resources/sms.js';
import { Usage } from './resources/usage.js';
import { CallControl, Voice } from './resources/voice.js';
import { Voices } from './resources/voices.js';
import { Webhooks } from './resources/webhooks.js';
import { WhatsApp } from './resources/whatsapp.js';
import { RouterCalls } from './router.js';
import type { SpekoClientOptions } from './types/index.js';
import type {
  CompleteParams,
  CompleteResult,
  CompleteStreamEvent,
  SynthesizeOptions,
  SynthesizeResult,
  SynthesizeStreamResult,
  TranscribeOptions,
  TranscribeResult,
  TranscribeStreamEvent,
  TranscribeStreamOptions,
} from './types/router.js';
import { BROKER_ID_PATTERN } from './voice-contract.js';

const DEFAULT_TIMEOUT = 30_000;
const KEY_PREFIX = 'sk_speko_';

/**
 * Speko client: build AI phone agents, manage phone numbers, place calls, send
 * SMS, and run speech-to-text, LLM and text-to-speech.
 *
 * Two hosts, one key. Platform resources (agents, calls, numbers, SMS, …) go
 * to the organization's API host, `baseUrl`. Speech and LLM calls
 * (`transcribe`, `synthesize`, `complete`) go to the router, `routerUrl`.
 * Neither has a default: set each option, or `SPEKO_API_URL` and
 * `SPEKO_ROUTER_URL` in the environment.
 *
 * @example
 * ```ts
 * import { Speko } from '@spekoai/sdk';
 *
 * const speko = new Speko({
 *   apiKey: process.env.SPEKO_API_KEY!,
 *   baseUrl: process.env.SPEKO_API_URL,
 *   routerUrl: process.env.SPEKO_ROUTER_URL,
 * });
 *
 * const { text } = await speko.transcribe(wavBytes, { language: 'es-MX' });
 * ```
 */
export class Speko {
  readonly usage: Usage;
  readonly credits: Credits;
  readonly voice: Voice;
  /**
   * Programmable voice: `controlId`-addressed call control for human calls,
   * plus broker presence. See {@link CallControl} for the Telnyx Call Control
   * mapping — including where it deliberately differs.
   */
  readonly callControl: CallControl;
  readonly voices: Voices;
  readonly phoneNumbers: PhoneNumbers;
  readonly agents: Agents;
  readonly knowledgeBases: KnowledgeBases;
  readonly calls: Calls;
  readonly callbacks: Callbacks;
  readonly sessions: Sessions;
  readonly realtime: Realtime;
  readonly webhooks: Webhooks;
  readonly sms: Sms;
  readonly whatsapp: WhatsApp;

  private readonly router: RouterCalls;

  constructor(options: SpekoClientOptions) {
    if (!options.apiKey) {
      throw new SpekoConfigError('Speko: apiKey is required.');
    }
    if (!options.apiKey.startsWith(KEY_PREFIX)) {
      throw new SpekoConfigError(
        `Speko: apiKey must start with "${KEY_PREFIX}". Keys of other formats are refused by the platform; create a new key in the dashboard.`,
      );
    }
    if (options.brokerId !== undefined && !BROKER_ID_PATTERN.test(options.brokerId)) {
      throw new SpekoConfigError(
        'Speko: brokerId must start with a letter or digit and contain only letters, digits, dot, underscore, or hyphen (max 128 characters)',
      );
    }

    const timeout = options.timeout ?? DEFAULT_TIMEOUT;
    const apiOrigin = options.baseUrl ?? options.baseURL ?? env('SPEKO_API_URL');
    const http = new HttpClient({
      baseUrl: apiOrigin,
      apiKey: options.apiKey,
      timeout,
      missingHostMessage:
        'Speko: no API host. Pass baseUrl to new Speko({...}) or set SPEKO_API_URL to your organization\'s API URL.',
    });
    const routerHttp = new HttpClient({
      baseUrl: options.routerUrl ?? env('SPEKO_ROUTER_URL'),
      apiKey: options.apiKey,
      timeout,
      missingHostMessage:
        'Speko: no router host. Pass routerUrl to new Speko({...}) or set SPEKO_ROUTER_URL; transcribe, synthesize and complete run on the router.',
    });

    this.usage = new Usage(http);
    this.credits = new Credits(http);
    this.voice = new Voice(http);
    this.callControl = new CallControl(http, options.brokerId);
    this.voices = new Voices(http);
    this.phoneNumbers = new PhoneNumbers(http);
    this.agents = new Agents(http);
    this.knowledgeBases = new KnowledgeBases(http);
    this.calls = new Calls(http);
    this.callbacks = new Callbacks(http);
    this.sessions = new Sessions(http);
    this.realtime = new Realtime(http, apiOrigin);
    this.webhooks = new Webhooks(http);
    this.sms = new Sms(http);
    this.whatsapp = new WhatsApp(http);
    this.router = new RouterCalls(routerHttp);
  }

  /**
   * Transcribe one PCM16 WAV clip on the router (`POST /v1/stt/transcriptions`).
   * The router picks the provider unless `routing` pins one.
   */
  transcribe(audio: Uint8Array, options: TranscribeOptions = {}): Promise<TranscribeResult> {
    return this.router.transcribe(audio, options);
  }

  /** Upload a file and observe the router's transcription response events. */
  transcribeStream(audio: Uint8Array, options: TranscribeStreamOptions): AsyncIterableIterator<TranscribeStreamEvent> {
    return this.router.transcribeStream(audio, options);
  }

  /**
   * Synthesize text into raw audio in the `audio` format you ask for, on the
   * router (`POST /v1/tts/speech`).
   */
  synthesize(text: string, options: SynthesizeOptions): Promise<SynthesizeResult> {
    return this.router.synthesize(text, options);
  }

  /** Stream raw audio and expose response metadata when the headers arrive. */
  synthesizeStream(text: string, options: SynthesizeOptions): Promise<SynthesizeStreamResult> {
    return this.router.synthesizeStream(text, options);
  }

  /** Run an LLM response on the router (`POST /v1/llm/responses`). */
  complete(params: CompleteParams): Promise<CompleteResult> {
    return this.router.complete(params);
  }

  /** Stream an LLM response from the router as server-sent events. */
  completeStream(params: CompleteParams): AsyncIterableIterator<CompleteStreamEvent> {
    return this.router.completeStream(params);
  }
}

function env(name: string): string | undefined {
  const value = typeof process !== 'undefined' ? process.env?.[name] : undefined;
  return value ? value : undefined;
}
