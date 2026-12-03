import type { HttpClient } from '../http.js';
import type {
  BlindTransferParams,
  Call,
  CallEvent,
  CallListenCredentials,
  CallRecording,
  CallReport,
  CancelWarmTransferParams,
  EndCallResult,
  FinalizeCallReportResult,
  SendCallMessageParams,
  SendCallMessageResult,
  WarmTransfer,
  WarmTransferParams,
  WebJoinParams,
  WebJoinResult,
} from '../types/index.js';

export class Calls {
  constructor(private readonly http: HttpClient) {}

  /**
   * The telephony call and its legs. `callId` is the call's id or its
   * session id. The transcript is `sessions.transcript(call.sessionId)`.
   */
  get(callId: string): Promise<Call> {
    return this.http.get<Call>(`/v1/calls/${encodeURIComponent(callId)}`);
  }

  events(callId: string): Promise<{ events: CallEvent[] }> {
    return this.http.get<{ events: CallEvent[] }>(`/v1/calls/${encodeURIComponent(callId)}/events`);
  }

  report(callId: string): Promise<CallReport> {
    return this.http.get<CallReport>(`/v1/calls/${encodeURIComponent(callId)}/report`);
  }

  /**
   * The report once the post-call job wrote it, or `{status: 'pending',
   * available_at}` (HTTP 202) while it is due. It never writes the report sooner.
   */
  finalizeReport(callId: string): Promise<FinalizeCallReportResult> {
    return this.http.post<FinalizeCallReportResult>(
      `/v1/calls/${encodeURIComponent(callId)}/report/finalize`,
      {},
    );
  }

  recording(callId: string): Promise<CallRecording> {
    return this.http.get<CallRecording>(`/v1/calls/${encodeURIComponent(callId)}/recording`);
  }

  /**
   * Take a live call over from the browser: mint a short-lived token for
   * `CallTakeover.connect({ url, token })` from `@spekoai/client`. Once the
   * browser's microphone reaches the call, the caller hears it and the agent
   * goes silent; when the browser leaves, the agent takes the call back.
   *
   * Mint at click time; the token is accepted for 60 seconds. Rejects with a
   * `SpekoApiError` whose `code` is `CALL_NOT_LIVE` (409), `CALL_NOT_ANSWERED`
   * (409, an outbound call still ringing), `WEB_JOIN_UNSUPPORTED` (409, no
   * LiveKit room, e.g. a Pipecat call) or `RATE_LIMITED` (429: 10 a minute for
   * a call, 60 for the organization). Rejoining after a drop calls this again.
   */
  webJoin(callId: string, params: WebJoinParams = {}): Promise<WebJoinResult> {
    return this.http.post<WebJoinResult>(
      `/v1/calls/${encodeURIComponent(callId)}/web-join`,
      params,
    );
  }

  /**
   * Mint a credential that lets one browser hear THIS live call without
   * taking part in it. Pass `token` and `url` to `@spekoai/client`'s
   * `CallListener.connect({ url, token })`.
   *
   * The token can only join the call and receive its audio. It cannot publish
   * audio or data, the people on the call cannot see the listener, and the
   * agent keeps talking (unlike `webJoin`, which mutes it). The token is
   * accepted for 60 seconds, so mint one per click on your backend and never
   * store it. The server removes every listener when the call ends.
   *
   * `callId` is the same id `sessions.*` accepts. Rejects with a
   * `SpekoApiError` whose `code` is `NOT_FOUND` (404), `CALL_NOT_LIVE` (409,
   * the call ended), `LISTEN_NOT_SUPPORTED` (409, this call type has no audio
   * to join), `LISTENER_LIMIT_REACHED` (409, five listeners per call) or
   * `LISTEN_DISABLED` (503).
   */
  listen(callId: string): Promise<CallListenCredentials> {
    return this.http.post<CallListenCredentials>(
      `/v1/calls/${encodeURIComponent(callId)}/listen`,
      {},
    );
  }

  /**
   * End a live call now (kill switch): tears the room down, which hangs up
   * every leg. Resolves with `status: 'ending'` once teardown is requested,
   * `status: 'already_ended'` if the call was over, or `status: 'ended'` when
   * there was nothing to tear down.
   *
   * Takes the session id (`sessionId` from `voice.dial` or `calls.get`), not
   * the telephony `callId`: the cell ends sessions and answers 404 for a
   * telephony id, which would leave the call running.
   */
  end(sessionId: string): Promise<EndCallResult> {
    return this.http.post<EndCallResult>(`/v1/calls/${encodeURIComponent(sessionId)}/end`, {});
  }

  /**
   * Push an update from your backend into a live call — for results that
   * finish after the tool call that started them returned. In `respond` mode
   * (default) the agent tells the caller at the next gap in the conversation;
   * in `context` mode it only adds the text to the agent's context. In
   * `instruct` mode the text steers the agent: it follows it for the rest of
   * the call without saying it. A `409` means the call is no longer live
   * (`CALL_NOT_LIVE`) or cannot take messages (`MESSAGES_UNSUPPORTED`).
   */
  sendMessage(callId: string, params: SendCallMessageParams): Promise<SendCallMessageResult> {
    return this.http.post<SendCallMessageResult>(
      `/v1/calls/${encodeURIComponent(callId)}/messages`,
      params,
    );
  }

  /** Transfer the caller to `to`. Resolves with the call after the transfer was admitted. */
  blindTransfer(callId: string, params: BlindTransferParams): Promise<Call> {
    return this.http.post<Call>(`/v1/calls/${encodeURIComponent(callId)}/transfers/blind`, params);
  }

  /** Start a warm transfer: a consult leg is bridged to the caller once it answers. */
  warmTransfer(callId: string, params: WarmTransferParams): Promise<WarmTransfer> {
    return this.http.post<WarmTransfer>(
      `/v1/calls/${encodeURIComponent(callId)}/transfers/warm`,
      params,
    );
  }

  completeWarmTransfer(callId: string, transferId: string): Promise<WarmTransfer> {
    return this.http.post<WarmTransfer>(
      `/v1/calls/${encodeURIComponent(callId)}/transfers/${encodeURIComponent(transferId)}/complete`,
      {},
    );
  }

  cancelWarmTransfer(
    callId: string,
    transferId: string,
    params: CancelWarmTransferParams = {},
  ): Promise<WarmTransfer> {
    return this.http.post<WarmTransfer>(
      `/v1/calls/${encodeURIComponent(callId)}/transfers/${encodeURIComponent(transferId)}/cancel`,
      params,
    );
  }
}
