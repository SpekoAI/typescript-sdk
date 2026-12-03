import type { HttpClient } from '../http.js';
import type {
  WhatsAppConnection,
  WhatsAppConnectParams,
  WhatsAppDisconnectResult,
  WhatsAppNumber,
  WhatsAppNumberUpdateParams,
} from '../types/index.js';

/**
 * WhatsApp numbers connected through your own Meta app. Calls reach the agent
 * over SIP on a Speko SIP edge: no app secret or webhook is needed. Speko
 * stores the token encrypted and never returns it.
 *
 * @example
 * ```ts
 * const connection = await speko.whatsapp.connect({
 *   accessToken: process.env.META_SYSTEM_USER_TOKEN!,
 *   phoneNumberId: '123456789012345',
 *   agentId: 'agent_123',
 * });
 * console.log(connection.number.status); // 'staged' until the SIP edge holds it
 * ```
 */
export class WhatsApp {
  constructor(private readonly http: HttpClient) {}

  /**
   * Retrying with the same phone number ID and token is safe: it returns the
   * live connection unchanged.
   */
  connect(params: WhatsAppConnectParams): Promise<WhatsAppConnection> {
    return this.http.post<WhatsAppConnection>('/v1/whatsapp/connections', params);
  }

  /** The workspace's WhatsApp numbers, with each one's status and calling status. */
  listNumbers(): Promise<{ data: WhatsAppNumber[] }> {
    return this.http.get<{ data: WhatsAppNumber[] }>('/v1/whatsapp/numbers');
  }

  /** Sets the agent that answers a number, or `null` to stop answering. */
  updateNumber(id: string, params: WhatsAppNumberUpdateParams): Promise<WhatsAppNumber> {
    return this.http.patch<WhatsAppNumber>(
      `/v1/whatsapp/numbers/${encodeURIComponent(id)}`,
      params,
    );
  }

  /**
   * Turns SIP calling off at Meta, deletes the stored token and removes the
   * number. While the SIP edge still holds the number this answers
   * `WHATSAPP_NUMBER_ON_EDGE`: retry shortly.
   */
  disconnect(connectionId: string): Promise<WhatsAppDisconnectResult> {
    return this.http.delete<WhatsAppDisconnectResult>(
      `/v1/whatsapp/connections/${encodeURIComponent(connectionId)}`,
    );
  }
}
