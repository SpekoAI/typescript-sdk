import {
  SpekoApiError,
  SpekoAuthError,
  SpekoConfigError,
  SpekoRateLimitError,
  type SpekoErrorDetails,
} from './errors.js';

export interface HttpClientOptions {
  /** The host's origin. Undefined when the client was built without it: every request then throws. */
  baseUrl: string | undefined;
  apiKey: string;
  timeout: number;
  /** How the caller sets this host, for the error when it is missing. */
  missingHostMessage?: string;
}

interface RequestSignal {
  signal: AbortSignal;
  /** Restart the timeout window. */
  arm: () => void;
  /** Stop the timer until the next `arm()`. */
  disarm: () => void;
  /** Stop the timer and detach from the external signal. */
  cleanup: () => void;
}

export const USER_AGENT = '@spekoai/sdk/1.0.0';

export interface SseFrame {
  event: string;
  id?: string;
  data: unknown;
}

/**
 * One host: the cell API (`baseUrl`) or the router (`routerUrl`). Both take
 * the same `Authorization: Bearer sk_speko_…` key. Error bodies differ by
 * host and both are parsed here: the cell sends `{error, code}`, the router
 * `{error: {code, message, hint, retryable, request_id}}`.
 */
export class HttpClient {
  private readonly baseUrl: string | undefined;
  private readonly missingHostMessage: string;
  private readonly authHeader: string;
  private readonly jsonHeaders: Record<string, string>;
  private readonly timeout: number;

  constructor(options: HttpClientOptions) {
    this.baseUrl = options.baseUrl?.replace(/\/+$/, '');
    this.missingHostMessage = options.missingHostMessage ?? 'Speko: no base URL is configured.';
    this.authHeader = `Bearer ${options.apiKey}`;
    this.jsonHeaders = {
      Authorization: this.authHeader,
      'Content-Type': 'application/json',
      'User-Agent': USER_AGENT,
    };
    this.timeout = options.timeout;
  }

  private url(path: string): string {
    if (!this.baseUrl) throw new SpekoConfigError(this.missingHostMessage);
    // Only an absolute http(s) URL: a relative one would resolve against a
    // browser page's origin and send the key there.
    // The request is built from the parsed URL, never the raw string, so a
    // malformed host cannot be re-read as relative by the fetch that sends it.
    let parsed: URL | undefined;
    try {
      parsed = new URL(this.baseUrl);
    } catch {
      parsed = undefined;
    }
    // Backslashes, whitespace and control characters are separators or are
    // dropped by the parser ("https:/\\host", "https:\t//host"), so they could
    // hide an empty authority and move the key to a host the string does not show.
    const authority = /^https?:\/\/[^/?#]/i.test(this.baseUrl) && !/[\\\s\x00-\x1f\x7f]/.test(this.baseUrl);
    if (!parsed || (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.host || !authority) {
      throw new SpekoConfigError(`Speko: the host must be an absolute http(s) URL, got "${this.baseUrl}".`);
    }
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}${path}`;
  }

  async request<T>(
    method: string,
    path: string,
    body?: unknown,
    externalSignal?: AbortSignal,
    extraHeaders?: Record<string, string>,
  ): Promise<T> {
    const url = this.url(path);
    const { signal, cleanup } = this.buildSignal(externalSignal);

    try {
      const response = await fetch(url, {
        method,
        headers: { ...this.jsonHeaders, ...extraHeaders },
        body: body ? JSON.stringify(body) : undefined,
        signal,
      });

      if (!response.ok) {
        await this.handleError(response);
      }

      if (response.status === 204) return undefined as T;
      return (await response.json()) as T;
    } finally {
      cleanup();
    }
  }
  async get<T>(path: string, externalSignal?: AbortSignal): Promise<T> {
    return this.request<T>('GET', path, undefined, externalSignal);
  }

  async post<T>(
    path: string,
    body: unknown,
    externalSignal?: AbortSignal,
    extraHeaders?: Record<string, string>,
  ): Promise<T> {
    return this.request<T>('POST', path, body, externalSignal, extraHeaders);
  }

  async put<T>(path: string, body: unknown, externalSignal?: AbortSignal): Promise<T> {
    return this.request<T>('PUT', path, body, externalSignal);
  }

  async delete<T>(path: string, externalSignal?: AbortSignal): Promise<T> {
    return this.request<T>('DELETE', path, undefined, externalSignal);
  }

  async patch<T>(path: string, body: unknown, externalSignal?: AbortSignal): Promise<T> {
    return this.request<T>('PATCH', path, body, externalSignal);
  }

  /**
   * POST a multipart body and parse a JSON response. Used by
   * `speko.transcribe()` for the router's `request` + `audio` parts.
   */
  async postMultipart<T>(
    path: string,
    form: FormData,
    extraHeaders: Record<string, string>,
    externalSignal?: AbortSignal,
  ): Promise<{ body: T; headers: Record<string, string> }> {
    const url = this.url(path);
    const { signal, cleanup } = this.buildSignal(externalSignal);

    try {
      // No Content-Type: fetch sets the multipart boundary itself.
      const response = await fetch(url, {
        method: 'POST',
        headers: { Authorization: this.authHeader, 'User-Agent': USER_AGENT, ...extraHeaders },
        body: form,
        signal,
      });

      if (!response.ok) {
        await this.handleError(response);
      }

      return { body: (await response.json()) as T, headers: headerRecord(response.headers) };
    } finally {
      cleanup();
    }
  }

  /**
   * Send JSON and receive a binary response (e.g. synthesized audio).
   * Returns the raw bytes plus the response headers.
   */
  async requestBinary(
    method: string,
    path: string,
    body: unknown,
    externalSignal?: AbortSignal,
    extraHeaders?: Record<string, string>,
  ): Promise<{ bytes: Uint8Array; headers: Record<string, string> }> {
    const url = this.url(path);
    const { signal, cleanup } = this.buildSignal(externalSignal);

    try {
      const response = await fetch(url, {
        method,
        headers: { ...this.jsonHeaders, ...extraHeaders },
        body: body ? JSON.stringify(body) : undefined,
        signal,
      });

      if (!response.ok) {
        await this.handleError(response);
      }

      const buffer = await response.arrayBuffer();
      return { bytes: new Uint8Array(buffer), headers: headerRecord(response.headers) };
    } finally {
      cleanup();
    }
  }

  async requestBinaryStream(
    path: string,
    body: unknown,
    externalSignal?: AbortSignal,
    extraHeaders?: Record<string, string>,
  ): Promise<{ chunks: AsyncIterable<Uint8Array>; headers: Record<string, string>; close: () => void }> {
    const url = this.url(path);
    const { signal, arm, disarm, cleanup } = this.buildSignal(externalSignal);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: { ...this.jsonHeaders, ...extraHeaders },
        body: JSON.stringify(body),
        signal,
      });
      if (!response.ok) await this.handleError(response);
      if (!response.body) throw new SpekoApiError('Response body is empty', response.status, 'EMPTY_BODY');
      disarm();
      const reader = response.body.getReader();
      let closed = false;
      const close = () => {
        if (closed) return;
        closed = true;
        signal.removeEventListener('abort', close);
        reader.cancel().catch(() => undefined);
        reader.releaseLock();
        cleanup();
      };
      signal.addEventListener('abort', close, { once: true });
      if (signal.aborted) close();
      const chunks = (async function* () {
        try {
          while (!closed) {
            arm();
            const { done, value } = await reader.read();
            disarm();
            if (signal.aborted) throw signal.reason;
            if (done) return;
            yield value;
          }
          if (signal.aborted) throw signal.reason;
        } finally {
          close();
        }
      })();
      return { chunks, headers: headerRecord(response.headers), close };
    } catch (error) {
      cleanup();
      throw error;
    }
  }

  async *requestSse(
    method: string,
    path: string,
    body: unknown,
    externalSignal?: AbortSignal,
    extraHeaders?: Record<string, string>,
    /** Per-request override of the client timeout. */
    timeoutMs?: number,
  ): AsyncIterableIterator<SseFrame> {
    const url = this.url(path);
    const { signal, arm, disarm, cleanup } = this.buildSignal(externalSignal, timeoutMs);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

    try {
      const response = await fetch(url, {
        method,
        headers: { ...this.jsonHeaders, ...extraHeaders },
        body: body instanceof Blob ? body : body === undefined ? undefined : JSON.stringify(body),
        signal,
      });

      if (!response.ok) {
        await this.handleError(response);
      }

      if (!response.body) {
        throw new SpekoApiError('Response body is empty', response.status, 'EMPTY_BODY');
      }

      reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        arm();
        const { done, value } = await reader.read();
        disarm();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = drainSseEvents(buffer);
        buffer = events.remainder;
        for (const event of events.items) {
          signal.throwIfAborted();
          yield event;
        }
      }

      // A frame not closed by a blank line before EOF is incomplete (the
      // connection dropped inside it). Per the SSE rules it is discarded.
    } finally {
      // Cancel the body, so a consumer that stops early (or a return at the
      // terminal event) closes the connection instead of leaving it running.
      // Not awaited: a cancel that never settles must not hold the iterator open.
      if (reader) {
        reader.cancel().catch(() => undefined);
        try {
          reader.releaseLock();
        } catch {
          // Already released.
        }
      }
      cleanup();
    }
  }

  /**
   * Compose the internal timeout signal with an optional external signal so
   * that callers can cancel in-flight requests while still enforcing the
   * client's configured timeout.
   *
   * The timer starts armed and covers the wait for response headers. Buffered
   * calls keep it running through the body read. Streaming readers re-arm it
   * before each body read and disarm it while the consumer holds a chunk, so
   * the timeout bounds the gap between chunks, not the stream length.
   */
  private buildSignal(externalSignal?: AbortSignal, timeoutMs?: number): RequestSignal {
    const controller = new AbortController();
    const effectiveTimeout = timeoutMs ?? this.timeout;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const disarm = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const arm = () => {
      disarm();
      if (effectiveTimeout > 0 && !controller.signal.aborted) {
        timer = setTimeout(() => controller.abort(), effectiveTimeout);
      }
    };
    arm();

    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason);
      } else {
        const onAbort = () => controller.abort(externalSignal.reason);
        externalSignal.addEventListener('abort', onAbort, { once: true });
        return {
          signal: controller.signal,
          arm,
          disarm,
          cleanup: () => {
            disarm();
            externalSignal.removeEventListener('abort', onAbort);
          },
        };
      }
    }

    return { signal: controller.signal, arm, disarm, cleanup: disarm };
  }

  private async handleError(response: Response): Promise<never> {
    const text = await response.text();
    const { message, code, details } = parseErrorBody(text, response.statusText);

    if (response.status === 401) {
      throw new SpekoAuthError(message, code === 'UNKNOWN' ? 'AUTH_ERROR' : code, details);
    }

    if (response.status === 429) {
      const retryAfter = response.headers.get('Retry-After');
      const seconds = retryAfter ? parseInt(retryAfter, 10) : NaN;
      throw new SpekoRateLimitError(
        message,
        Number.isFinite(seconds) ? seconds : null,
        code === 'UNKNOWN' ? 'RATE_LIMITED' : code,
        details,
      );
    }

    throw new SpekoApiError(message, response.status, code, details);
  }
}

/**
 * Read either error body: the cell's `{error: string, code: string}` or the
 * router's `{error: {code, message, hint?, retryable?, request_id?}}`.
 */
export function parseErrorBody(
  text: string,
  fallbackMessage: string,
): { message: string; code: string; details: SpekoErrorDetails } {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { message: text || fallbackMessage, code: 'UNKNOWN', details: {} };
  }
  return parseErrorJson(json, text || fallbackMessage);
}

export function parseErrorJson(
  json: unknown,
  fallbackMessage: string,
): { message: string; code: string; details: SpekoErrorDetails } {
  if (!json || typeof json !== 'object') {
    return { message: fallbackMessage, code: 'UNKNOWN', details: {} };
  }
  const body = json as { error?: unknown; code?: unknown };
  if (body.error && typeof body.error === 'object') {
    const routerError = body.error as {
      code?: unknown;
      message?: unknown;
      hint?: unknown;
      retryable?: unknown;
      request_id?: unknown;
    };
    const details: SpekoErrorDetails = {};
    if (typeof routerError.hint === 'string') details.hint = routerError.hint;
    if (typeof routerError.retryable === 'boolean') details.retryable = routerError.retryable;
    if (typeof routerError.request_id === 'string') details.requestId = routerError.request_id;
    return {
      message: typeof routerError.message === 'string' ? routerError.message : fallbackMessage,
      code: typeof routerError.code === 'string' ? routerError.code : 'UNKNOWN',
      details,
    };
  }
  return {
    message: typeof body.error === 'string' ? body.error : fallbackMessage,
    code: typeof body.code === 'string' ? body.code : 'UNKNOWN',
    details: {},
  };
}

function headerRecord(headers: Headers): Record<string, string> {
  const record: Record<string, string> = {};
  headers.forEach((value, key) => {
    record[key] = value;
  });
  return record;
}

function drainSseEvents(buffer: string): {
  items: SseFrame[];
  remainder: string;
} {
  const items: SseFrame[] = [];
  let cursor = 0;
  const normalized = buffer.replace(/\r\n/g, '\n');

  while (true) {
    const next = normalized.indexOf('\n\n', cursor);
    if (next === -1) break;
    const block = normalized.slice(cursor, next);
    cursor = next + 2;
    if (!block.trim()) continue;

    let event = 'message';
    let id: string | undefined;
    const dataLines: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) {
        event = line.slice('event:'.length).trim();
      } else if (line.startsWith('id:')) {
        id = line.slice('id:'.length).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice('data:'.length).trimStart());
      }
    }
    const rawData = dataLines.join('\n');
    let data: unknown = rawData;
    try {
      data = JSON.parse(rawData);
    } catch {
      // Keep non-JSON SSE payloads as strings.
    }
    items.push({ event, ...(id ? { id } : {}), data });
  }

  return { items, remainder: normalized.slice(cursor) };
}
