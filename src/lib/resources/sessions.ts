import { SpekoApiError, SpekoConfigError } from '../errors.js';
import type { HttpClient } from '../http.js';
import type { EndCallResult, SessionStreamEvent, SessionStreamOptions, SessionTranscript, SessionTranscriptEntry } from '../types/index.js';

const MAX_RECONNECT_ATTEMPTS = 10;

/**
 * Session-scoped reads. A `sessionId` is the id returned by
 * `voice.dial(...)` / session create — the same id `calls.*` accepts.
 */
export class Sessions {
  constructor(private readonly http: HttpClient) {}

  /**
   * End a live session now (kill switch): tears the room down, which drops
   * every participant; the normal close + metering flow runs server-side.
   * Works for any session kind — browser/WebRTC sessions included. Alias of
   * `calls.end()`, which accepts the same session id. Resolves with
   * `status: 'ending'` once teardown is requested, `status: 'already_ended'`
   * if the session was over, or `status: 'ended'` when there was nothing to
   * tear down. Use this from your
   * backend to stop billing for a session your client can no longer reach
   * (for example an abandoned browser tab).
   */
  end(sessionId: string): Promise<EndCallResult> {
    return this.http.post<EndCallResult>(`/v1/calls/${encodeURIComponent(sessionId)}/end`, {});
  }

  /**
   * Transcript snapshot, oldest turn first. Use stream() for live turns.
   */
  transcript(sessionId: string): Promise<SessionTranscript> {
    return this.http.get<SessionTranscript>(
      `/v1/sessions/${encodeURIComponent(sessionId)}/transcript`,
    );
  }

  /** Follow live turns and status over SSE. Reconnects from the last delivered
   * turn until the session ends. Abort the signal to interrupt a pending read. */
  async *stream(
    sessionId: string,
    { cursor, signal }: SessionStreamOptions = {},
  ): AsyncIterableIterator<SessionStreamEvent> {
    let turnIndex = Number(/^(-?\d+):\d+$/.exec(cursor?.trim() ?? '')?.[1] ?? -1);
    if (!Number.isSafeInteger(turnIndex) || turnIndex < -1) turnIndex = -1;
    const path = `/v1/sessions/${encodeURIComponent(sessionId)}/stream`;
    let failures = 0;
    let previousStatus: string | undefined;
    let previousEndedAt: string | null = null;

    while (!signal?.aborted) {
      let ended = false;
      try {
        for await (const frame of this.http.requestSse(
          'GET', `${path}?cursor=${turnIndex}:0`, undefined, signal,
          { Accept: 'text/event-stream' },
        )) {
          if (signal?.aborted) return;
          if (frame.event === 'transcript') {
            const turn = frame.data as SessionTranscriptEntry;
            if (!Number.isSafeInteger(turn?.index) || turn.index <= turnIndex) continue;
            turnIndex = turn.index;
            failures = 0;
            yield { type: 'transcript', turn };
          } else if (frame.event === 'status') {
            const data = frame.data as { status?: string; endedAt?: string | null };
            if (typeof data?.status !== 'string') continue;
            const endedAt = data.endedAt ?? null;
            failures = 0;
            if (data.status === previousStatus && endedAt === previousEndedAt) continue;
            previousStatus = data.status;
            previousEndedAt = endedAt;
            yield { type: 'status', status: data.status, endedAt };
          } else if (frame.event === 'end') {
            const data = frame.data as { reason?: string };
            if (data?.reason === 'session_ended') {
              ended = true;
              break;
            }
            if (data?.reason === 'timeout') {
              failures = 0;
              break;
            }
          }
        }
      } catch (error) {
        if (signal?.aborted) return;
        if (error instanceof SpekoConfigError) throw error;
        if (error instanceof SpekoApiError && error.status >= 400 && error.status < 500) {
          throw error;
        }
      }
      if (signal?.aborted) return;
      if (ended) {
        yield { type: 'end', reason: 'session_ended' };
        return;
      }
      if (++failures >= MAX_RECONNECT_ATTEMPTS) {
        throw new SpekoApiError('Session stream repeatedly disconnected', 0, 'STREAM_DISCONNECTED');
      }
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', finish);
          resolve();
        };
        const timer = setTimeout(finish, 500 * failures);
        signal?.addEventListener('abort', finish, { once: true });
      });
    }
  }
}
