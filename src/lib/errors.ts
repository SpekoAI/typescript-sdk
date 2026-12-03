/** Extra detail the router's error envelope carries. */
export interface SpekoErrorDetails {
  /** Router-authored remediation hint. */
  hint?: string;
  /** Whether the router says the same request may succeed if retried. */
  retryable?: boolean;
  /** The router request id, when one was minted before the failure. */
  requestId?: string;
}

export class SpekoApiError extends Error {
  readonly status: number;
  /**
   * The error code. The cell sends upper-case codes (`PHONE_NUMBER_NOT_FOUND`);
   * the router sends lower-case ones (`insufficient_credit`).
   */
  readonly code: string;
  readonly hint?: string;
  readonly retryable?: boolean;
  readonly requestId?: string;

  constructor(message: string, status: number, code: string, details: SpekoErrorDetails = {}) {
    super(message);
    this.name = 'SpekoApiError';
    this.status = status;
    this.code = code;
    if (details.hint !== undefined) this.hint = details.hint;
    if (details.retryable !== undefined) this.retryable = details.retryable;
    if (details.requestId !== undefined) this.requestId = details.requestId;
  }
}

export class SpekoAuthError extends SpekoApiError {
  constructor(message = 'Invalid or missing API key', code = 'AUTH_ERROR', details: SpekoErrorDetails = {}) {
    super(message, 401, code, details);
    this.name = 'SpekoAuthError';
  }
}

export class SpekoRateLimitError extends SpekoApiError {
  readonly retryAfter: number | null;

  constructor(
    message = 'Rate limit exceeded',
    retryAfter: number | null = null,
    code = 'RATE_LIMITED',
    details: SpekoErrorDetails = {},
  ) {
    super(message, 429, code, details);
    this.name = 'SpekoRateLimitError';
    this.retryAfter = retryAfter;
  }
}

/** The client is missing configuration a call needs, such as a host URL. Nothing was sent. */
export class SpekoConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SpekoConfigError';
  }
}
