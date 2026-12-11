import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Speko } from '../src/index.js';
import * as cell from './fixtures/cell.js';
import * as router from './fixtures/router.js';

// The contract tests: fixtures against the copied relayapi spec and the cell
// schema field lists, and the bodies the SDK sends against the spec.

type Schema = Record<string, unknown>;
const spec = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures/relayapi-openapi.json'), 'utf8'),
) as { paths: Record<string, Record<string, unknown>>; components: { schemas: Record<string, Schema> } };

function resolve(schema: Schema): Schema {
  const ref = schema['$ref'];
  if (typeof ref !== 'string') return schema;
  const name = ref.replace('#/components/schemas/', '');
  const target = spec.components.schemas[name];
  if (!target) throw new Error(`unknown schema ${ref}`);
  return resolve(target);
}

/** A small JSON Schema check: refs, oneOf with a discriminator, types, enums, required and closed objects. */
function validate(value: unknown, schemaIn: Schema, path = '$'): string[] {
  const schema = resolve(schemaIn);
  const oneOf = schema['oneOf'] as Schema[] | undefined;
  if (oneOf) {
    const discriminator = schema['discriminator'] as
      | { propertyName: string; mapping: Record<string, string> }
      | undefined;
    if (discriminator && value && typeof value === 'object') {
      const tag = (value as Record<string, unknown>)[discriminator.propertyName];
      const ref = discriminator.mapping[String(tag)];
      if (!ref) return [`${path}: no oneOf branch for ${String(tag)}`];
      return validate(value, { $ref: ref }, path);
    }
    const matches = oneOf.filter((branch) => validate(value, branch, path).length === 0);
    return matches.length === 1 ? [] : [`${path}: matches ${matches.length} oneOf branches`];
  }
  const errors: string[] = [];
  const enumValues = schema['enum'] as unknown[] | undefined;
  if (enumValues && !enumValues.includes(value)) errors.push(`${path}: ${String(value)} not in enum`);
  switch (schema['type']) {
    case 'object': {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return [`${path}: not an object`];
      const record = value as Record<string, unknown>;
      const properties = (schema['properties'] ?? {}) as Record<string, Schema>;
      const extra = schema['additionalProperties'];
      const additionalSchema = extra && typeof extra === 'object' ? extra as Schema : undefined;
      for (const key of (schema['required'] ?? []) as string[]) {
        if (!(key in record)) errors.push(`${path}.${key}: required`);
      }
      for (const [key, child] of Object.entries(record)) {
        const childSchema = properties[key] ?? additionalSchema;
        if (!childSchema) {
          if (extra === false) errors.push(`${path}.${key}: not allowed`);
          continue;
        }
        errors.push(...validate(child, childSchema, `${path}.${key}`));
      }
      break;
    }
    case 'array':
      if (!Array.isArray(value)) return [`${path}: not an array`];
      value.forEach((item, i) => errors.push(...validate(item, schema['items'] as Schema, `${path}[${i}]`)));
      break;
    case 'string':
      if (typeof value !== 'string') errors.push(`${path}: not a string`);
      break;
    case 'integer':
      if (!Number.isInteger(value)) errors.push(`${path}: not an integer`);
      break;
    case 'number':
      if (typeof value !== 'number') errors.push(`${path}: not a number`);
      break;
    case 'boolean':
      if (typeof value !== 'boolean') errors.push(`${path}: not a boolean`);
      break;
  }
  return errors;
}

const named = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });

afterEach(() => vi.unstubAllGlobals());

describe('router fixtures follow the relayapi spec', () => {
  it('validates responses, stream events and the error envelope', () => {
    expect(validate(router.transcription, named('TranscriptionResponse'))).toEqual([]);
    expect(validate(router.llmResponse, named('LLMResponse'))).toEqual([]);
    for (const frame of router.llmStream) {
      expect(validate(frame.data, named(frame.schema)), frame.event).toEqual([]);
    }
    expect(validate(router.routerError, named('ErrorEnvelope'))).toEqual([]);
  });
});

describe('router requests follow the relayapi spec', () => {
  function capture(response: Response) {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response);
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }
  const speko = () =>
    new Speko({ apiKey: 'sk_speko_test', baseUrl: 'https://api.test', routerUrl: 'https://router.test' });
  const headersOf = (init: RequestInit | undefined) => new Headers(init?.headers);

  it('sends a SpeechRequest to a spec path with an Idempotency-Key', async () => {
    const fetchMock = capture(new Response(new Uint8Array([0, 0]), { headers: { 'content-type': 'application/octet-stream' } }));
    await speko().synthesize('Hello', {
      audio: { encoding: 'pcm_s16le', sample_rate_hz: 24000, channels: 1 },
      language: 'en',
      routing: { mode: 'auto', objective: 'latency' },
      provider_options: { cartesia: { normalization: 'auto' } },
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://router.test/v1/tts/speech');
    expect(spec.paths['/v1/tts/speech']?.['post']).toBeDefined();
    expect(validate(JSON.parse(String(init?.body)), named('SpeechRequest'))).toEqual([]);
    expect(headersOf(init).get('idempotency-key')).toBeTruthy();
  });

  it('sends an LLMRequest with stream false', async () => {
    const fetchMock = capture(Response.json(router.llmResponse));
    await speko().complete({
      input: [{ type: 'message', role: 'user', content: [{ type: 'text', text: 'Hi' }] }],
      max_output_tokens: 64,
      tools: [{ name: 'lookup', parameters: { type: 'object' } }],
      idempotencyKey: 'key-1',
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://router.test/v1/llm/responses');
    const body = JSON.parse(String(init?.body));
    expect(body.stream).toBe(false);
    expect(validate(body, named('LLMRequest'))).toEqual([]);
    expect(headersOf(init).get('idempotency-key')).toBe('key-1');
  });

  it('sends the TranscriptionRequest part first, then the audio', async () => {
    const fetchMock = capture(Response.json(router.transcription));
    const result = await speko().transcribe(router.emptyWav(), { language: 'en' });
    expect(result).toEqual(router.transcription);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://router.test/v1/stt/transcriptions');
    const form = init?.body as FormData;
    expect([...form.keys()]).toEqual(['request', 'audio']);
    const request = JSON.parse(await (form.get('request') as Blob).text());
    expect(request).toEqual({ language: 'en' });
    expect(validate(request, named('TranscriptionRequest'))).toEqual([]);
    expect(headersOf(init).get('idempotency-key')).toBeTruthy();
    expect(headersOf(init).get('content-type')).toBeNull();
  });

  it('validates the Scribe file request and provider confidence against the pinned relay contract', async () => {
    const response = {
      ...router.transcription,
      confidence: 0,
      route: { ...router.transcription.route, provider: 'elevenlabs', model: 'scribe_v3_live' },
    };
    const fetchMock = capture(Response.json(response));
    const result = await speko().transcribe(router.emptyWav(), {
      routing: { mode: 'explicit', provider: 'elevenlabs', model: 'scribe_v3_live' },
      options: { provider_options: { elevenlabs: { numbers_format: 'digits', secondary_language_codes: ['es', 'fr'] } } },
    });
    const form = fetchMock.mock.calls[0]?.[1]?.body as FormData;
    const request = JSON.parse(await (form.get('request') as Blob).text());
    expect(validate(request, named('TranscriptionRequest'))).toEqual([]);
    expect(validate(result, named('TranscriptionResponse'))).toEqual([]);
    expect(result.confidence).toBe(0);
    request.options.provider_options.elevenlabs.secondary_language_codes = [42];
    expect(validate(request, named('TranscriptionRequest'))).not.toEqual([]);
  });
});

describe('cell fixtures carry exactly the schema fields', () => {
  const keys = (name: keyof typeof cell.CELL_SCHEMA_KEYS) => [...cell.CELL_SCHEMA_KEYS[name].keys].sort();
  const own = (value: object) => Object.keys(value).sort();

  it.each([
    ['Call', cell.call],
    ['Leg', cell.callLeg],
    ['Transfer', cell.warmTransfer],
    ['PhoneSession', cell.phoneSession],
    ['CallEvent', cell.callEvent],
    ['CallbackWire', cell.callback],
    ['CallReportWire', cell.callReport],
    ['CallReportPendingWire', cell.callReportPending],
    ['SessionEndWire', cell.sessionEnd],
    ['PhoneNumberWire', cell.phoneNumber],
    ['SetupStatus', cell.phoneNumber.setupStatus],
    ['AvailableNumberWire', cell.availableNumber],
    ['NumberOrderWire', cell.pendingOrder],
    ['KybOverview', cell.kybOverview],
    ['Attestation', cell.kybOverview.requiredAttestation],
    ['PbxNumberWire', cell.pbxNumber],
    ['Usage', cell.usage],
    ['UsageBreakdown', cell.usage.breakdown[0]!],
    ['WhatsAppNumberWire', cell.whatsappNumber],
    ['ConnectionWire', cell.whatsappConnection],
    ['DisconnectWire', cell.whatsappDisconnect],
  ] as const)('%s', (name, fixture) => {
    expect(own(fixture)).toEqual(keys(name));
  });
});
