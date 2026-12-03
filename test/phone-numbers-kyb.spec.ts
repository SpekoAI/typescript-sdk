import { afterEach, describe, expect, it, vi } from 'vitest';
import { Speko } from '../src/lib/client.js';
import { completedOrder, kybOverview, pbxNumber, pendingOrder } from './fixtures/cell.js';

afterEach(() => vi.unstubAllGlobals());

describe('speko.phoneNumbers.submitKyb', () => {
  it('serializes the minimal declaration contract', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ status: 'submitted' }), {
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const speko = new Speko({ apiKey: 'sk_speko_test', baseUrl: 'https://api.test' });

    await speko.phoneNumbers.submitKyb({
      declaration: {
        businessName: 'Acme Inc.',
        useCase: 'Inbound support and opted-in reminders',
      },
      attestationAccepted: true,
      attestationVersion: 'phone-communications-v1',
    });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({
      declaration: {
        businessName: 'Acme Inc.',
        useCase: 'Inbound support and opted-in reminders',
      },
      attestationAccepted: true,
      attestationVersion: 'phone-communications-v1',
    });
  });
});

function stub(body: unknown, status = 200) {
  const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json(body, { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const speko = () => new Speko({ apiKey: 'sk_speko_test', baseUrl: 'https://api.test' });

describe('speko.phoneNumbers buying', () => {
  it('posts the order with the quoted micro-USD prices and the Idempotency-Key, and returns the pending order', async () => {
    const fetchMock = stub(pendingOrder, 202);
    const order = await speko().phoneNumbers.create(
      {
        e164: '+14155550123',
        agentId: 'agent_1',
        expectedSetupPriceMicroUsd: '1000000',
        expectedMonthlyPriceMicroUsd: '2000000',
      },
      { idempotencyKey: 'buy-+14155550123-1' },
    );
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://api.test/v1/phone-numbers');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual({
      e164: '+14155550123',
      agentId: 'agent_1',
      expectedSetupPriceMicroUsd: '1000000',
      expectedMonthlyPriceMicroUsd: '2000000',
    });
    expect(new Headers(init?.headers).get('idempotency-key')).toBe('buy-+14155550123-1');
    expect(order).toEqual(pendingOrder);
  });

  it('sends no Idempotency-Key when none is given', async () => {
    const fetchMock = stub(pendingOrder, 202);
    await speko().phoneNumbers.create({ e164: '+14155550123' });
    expect(new Headers(fetchMock.mock.calls[0]![1]?.headers).get('idempotency-key')).toBeNull();
  });

  it('follows an order by id', async () => {
    const fetchMock = stub(completedOrder);
    expect(await speko().phoneNumbers.getOrder('order/1')).toEqual(completedOrder);
    expect(String(fetchMock.mock.calls[0]![0])).toBe('https://api.test/v1/phone-numbers/orders/order%2F1');
  });

  it('imports a PBX number', async () => {
    const fetchMock = stub(pbxNumber, 201);
    expect(await speko().phoneNumbers.importNumber({ e164: '+442071234567', agentId: 'agent_1' })).toEqual(
      pbxNumber,
    );
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://api.test/v1/phone-numbers/import');
    expect(JSON.parse(String(init?.body))).toEqual({ e164: '+442071234567', agentId: 'agent_1' });
  });

  it('reads the KYB overview', async () => {
    stub(kybOverview);
    expect(await speko().phoneNumbers.getKyb()).toEqual(kybOverview);
  });
});
