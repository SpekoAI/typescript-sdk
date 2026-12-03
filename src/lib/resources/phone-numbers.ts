import type { HttpClient } from '../http.js';
import type {
  AvailablePhoneNumber,
  PbxNumber,
  PhoneNumberCreateParams,
  PhoneNumberImportParams,
  PhoneNumberKybDraftParams,
  PhoneNumberKybOverview,
  PhoneNumberKybSubmission,
  PhoneNumberKybSubmitParams,
  PhoneNumberOrder,
  PhoneNumberRow,
  PhoneNumberSearchParams,
  PhoneNumberUpdateParams,
} from '../types/index.js';

/**
 * The workspace's phone numbers: list, search, buy, link to an agent, release.
 *
 * Buying is an order. `create` resolves with the order: `completed` with a
 * `phoneNumberId`, or `pending` while the carrier finishes (poll
 * `getOrder(order.id)`), or `failed` with a `failureReason`.
 *
 * @example
 * ```ts
 * const [candidate] = await speko.phoneNumbers.searchAvailable({ areaCode: '415' });
 * let order = await speko.phoneNumbers.create({
 *   e164: candidate.e164,
 *   expectedSetupPriceMicroUsd: candidate.setupPriceMicroUsd,
 *   expectedMonthlyPriceMicroUsd: candidate.monthlyPriceMicroUsd,
 * });
 * while (order.status === 'pending') {
 *   await new Promise((r) => setTimeout(r, 2000));
 *   order = await speko.phoneNumbers.getOrder(order.id);
 * }
 * ```
 */
export class PhoneNumbers {
  constructor(private readonly http: HttpClient) {}

  list(): Promise<PhoneNumberRow[]> {
    return this.http.get<PhoneNumberRow[]>('/v1/phone-numbers');
  }

  /**
   * Numbers you can buy, with their prices as micro-USD strings. Pass the
   * prices to {@link create}: the order is refused if the price rose.
   */
  searchAvailable(params: PhoneNumberSearchParams = {}): Promise<AvailablePhoneNumber[]> {
    const query = new URLSearchParams();
    if (params.country) query.set('country', params.country);
    if (params.areaCode) query.set('areaCode', params.areaCode);
    if (params.locality) query.set('locality', params.locality);
    if (params.state) query.set('state', params.state);
    if (params.contains) query.set('contains', params.contains);
    if (params.limit !== undefined) query.set('limit', String(params.limit));
    const qs = query.toString();
    return this.http.get<AvailablePhoneNumber[]>(
      `/v1/phone-numbers/available${qs ? `?${qs}` : ''}`,
    );
  }

  get(id: string): Promise<PhoneNumberRow> {
    return this.http.get<PhoneNumberRow>(`/v1/phone-numbers/${encodeURIComponent(id)}`);
  }

  /**
   * Buy a number. Resolves with the order: `completed` (HTTP 201),
   * `pending` (202) while the carrier finishes, or `failed`. Pass an
   * `idempotencyKey` to make a retry return the same order instead of buying
   * twice.
   */
  create(params: PhoneNumberCreateParams, options: { idempotencyKey?: string } = {}): Promise<PhoneNumberOrder> {
    return this.http.post<PhoneNumberOrder>(
      '/v1/phone-numbers',
      params,
      undefined,
      options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : undefined,
    );
  }

  /** One number order, to follow a `pending` purchase. */
  getOrder(orderId: string): Promise<PhoneNumberOrder> {
    return this.http.get<PhoneNumberOrder>(
      `/v1/phone-numbers/orders/${encodeURIComponent(orderId)}`,
    );
  }

  /** The workspace's number orders. */
  listOrders(): Promise<PhoneNumberOrder[]> {
    return this.http.get<PhoneNumberOrder[]>('/v1/phone-numbers/orders');
  }

  /** Add a number that rings on your own PBX trunk, answered by `agentId`. */
  importNumber(params: PhoneNumberImportParams): Promise<PbxNumber> {
    return this.http.post<PbxNumber>('/v1/phone-numbers/import', params);
  }

  update(id: string, params: PhoneNumberUpdateParams): Promise<PhoneNumberRow> {
    return this.http.patch<PhoneNumberRow>(`/v1/phone-numbers/${encodeURIComponent(id)}`, params);
  }

  delete(id: string): Promise<{ released: boolean }> {
    return this.http.delete<{ released: boolean }>(`/v1/phone-numbers/${encodeURIComponent(id)}`);
  }

  /**
   * Read business verification state used to gate managed phone-number purchases.
   */
  getKyb(): Promise<PhoneNumberKybOverview> {
    return this.http.get<PhoneNumberKybOverview>('/v1/phone-numbers/kyb');
  }

  /**
   * Save a draft business verification submission without sending it for review.
   */
  saveKybDraft(params: PhoneNumberKybDraftParams): Promise<PhoneNumberKybSubmission> {
    return this.http.put<PhoneNumberKybSubmission>('/v1/phone-numbers/kyb/draft', params);
  }

  /**
   * Submit a business declaration for review; the submission starts as
   * `submitted`. Purchasing opens once it is approved, with the current
   * `attestationVersion` (from `getKyb()`) and no access hold. Both the
   * minimal declaration and the legacy full profile need `attestationVersion`;
   * a stale one is refused with 409.
   */
  submitKyb(params: PhoneNumberKybSubmitParams): Promise<PhoneNumberKybSubmission> {
    return this.http.post<PhoneNumberKybSubmission>('/v1/phone-numbers/kyb/submit', params);
  }
}
