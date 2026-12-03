import type { HttpClient } from '../http.js';
import type { EndCallResult, SessionTranscript } from '../types/index.js';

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
   * Transcript of a session, oldest turn first. To follow a live call, poll
   * this, or subscribe to the workspace webhooks.
   */
  transcript(sessionId: string): Promise<SessionTranscript> {
    return this.http.get<SessionTranscript>(
      `/v1/sessions/${encodeURIComponent(sessionId)}/transcript`,
    );
  }
}
