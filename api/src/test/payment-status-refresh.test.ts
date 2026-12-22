import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';

// #4122: *Refresh payment status* reads one provider Payment Transaction back
// from the provider and stores only what the provider answers. MONEI is
// stubbed: `monei.payments` is what a lookup answers, keyed by our
// `provider_ref`; `monei.down` makes every lookup throw.
const monei = vi.hoisted(() => ({
  payments: new Map<string, { orderId: string; status: string; statusCode?: string; statusMessage?: string }>(),
  lookups: [] as string[],
  down: false,
}));

vi.mock('../payments', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../payments')>();
  const { chargePayload } = await import('../payments/providers/monei/webhook');
  return {
    ...mod,
    getPaymentProvider: () => {
      const real = mod.getPaymentProvider();
      return Object.assign(Object.create(real), {
        getPaymentStatus: async (id: string) => {
          monei.lookups.push(id);
          if (monei.down) throw new Error('Monei API error 503');
          const p = monei.payments.get(id);
          if (!p) throw new Error('Monei API error 404');
          return chargePayload({ id, ...p } as any);
        },
      });
    },
  };
});

import { cleanupTestGyms, createTestGym, createTestMembership, ensureTestProductSet, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
let otherGymId: string;
let readOnlyGymId: string;
let memberId: number;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const as = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = 'test-refresh-webhook';
  gymId = await createTestGym('Refresh Status Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Refresh Status Other Gym');
  await createTestMembership(otherGymId, 'admin');
  readOnlyGymId = await createTestGym('Refresh Status Accountant Gym');
  await createTestMembership(readOnlyGymId, 'accountant');
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Refresh Member', `refresh-${uniq()}@test.com`]);
  memberId = Number(insertId);
});

afterEach(() => {
  monei.payments.clear();
  monei.lookups = [];
  monei.down = false;
});

afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  for (const g of [gymId, otherGymId, readOnlyGymId]) {
    await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [g]);
    await db.query('DELETE FROM billing_events WHERE gym_id = ?', [g]);
  }
  await cleanupTestGyms();
  await db.end();
});

async function event(): Promise<number> {
  const psId = await ensureTestProductSet(gymId, memberId);
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, product_set_id, member_id, event_type, amount, source)
     VALUES (?, ?, ?, 'payment_recorded', '20.00', 'system')`, [gymId, psId, memberId]);
  return Number(insertId);
}

/** A provider attempt the provider knows (`ref`/`order`), or a cash one when `method` says so. */
async function attempt(eventId: number, opts: { status?: string; providerStatus?: string | null; method?: string; source?: string } = {}) {
  const method = opts.method ?? 'provider';
  const ref = method === 'provider' ? `pay_${uniq()}` : null;
  const order = method === 'provider' ? `ord-${uniq()}` : null;
  const { insertId } = await db.query(
    `INSERT INTO payment_requests (gym_id, member_id, amount, currency, billing_event_id, status, provider, source,
        method, provider_ref, provider_order, provider_status)
     VALUES (?, ?, '20.00', 'EUR', ?, ?, 'monei', ?, ?, ?, ?, ?)`,
    [gymId, memberId, eventId, opts.status ?? 'pending', opts.source ?? 'billing_run', method, ref, order, opts.providerStatus ?? null]);
  return { id: Number(insertId), ref: ref!, order: order! };
}

async function row(id: number) {
  const { rows } = await db.query<{ status: string; provider_status: string | null }>(
    'SELECT status, provider_status FROM payment_requests WHERE id = ?', [id]);
  return rows[0];
}

async function requestCount(): Promise<number> {
  const { rows } = await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM payment_requests WHERE gym_id = ?', [gymId]);
  return Number(rows[0].n);
}

describe('POST /payments/transactions/:id/refresh-status', () => {
  it('stores an in-flight provider status without moving the transaction, and creates nothing', async () => {
    const ev = await event();
    const a = await attempt(ev);
    monei.payments.set(a.ref, { orderId: a.order, status: 'PENDING_PROCESSING' });
    const before = await requestCount();

    const res = await as(request.post(`/payments/transactions/${a.id}/refresh-status`));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: a.id, status: 'pending', provider_status: 'PENDING_PROCESSING', normalized_payment_status: 'pending' });
    expect(monei.lookups).toEqual([a.ref]);
    expect(await row(a.id)).toMatchObject({ status: 'pending', provider_status: 'PENDING_PROCESSING' });
    expect(await requestCount()).toBe(before);
  });

  it('settles a definitive failure through the settle path', async () => {
    const ev = await event();
    const a = await attempt(ev);
    monei.payments.set(a.ref, { orderId: a.order, status: 'FAILED' });

    const res = await as(request.post(`/payments/transactions/${a.id}/refresh-status`));
    expect(res.status).toBe(200);
    expect(await row(a.id)).toMatchObject({ status: 'failed', provider_status: 'FAILED' });
  });

  it('refreshes the provider status of a completed transaction without reopening it', async () => {
    const ev = await event();
    const a = await attempt(ev, { status: 'completed', providerStatus: 'SUCCEEDED' });
    monei.payments.set(a.ref, { orderId: a.order, status: 'REFUNDED' });

    const res = await as(request.post(`/payments/transactions/${a.id}/refresh-status`));
    expect(res.status).toBe(200);
    expect(await row(a.id)).toMatchObject({ status: 'completed', provider_status: 'REFUNDED' });
  });

  it('keeps the last known provider status when the lookup fails', async () => {
    const ev = await event();
    const a = await attempt(ev, { providerStatus: 'PENDING' });
    monei.down = true;

    const res = await as(request.post(`/payments/transactions/${a.id}/refresh-status`));
    expect(res.status).toBe(502);
    expect(res.body.error).toBe('lookup_failed');
    expect(await row(a.id)).toMatchObject({ status: 'pending', provider_status: 'PENDING' });
  });

  it('refuses an answer for another order and writes nothing', async () => {
    const ev = await event();
    const a = await attempt(ev, { providerStatus: 'PENDING' });
    monei.payments.set(a.ref, { orderId: 'someone-else', status: 'SUCCEEDED' });

    const res = await as(request.post(`/payments/transactions/${a.id}/refresh-status`));
    expect(res.status).toBe(409);
    expect(await row(a.id)).toMatchObject({ status: 'pending', provider_status: 'PENDING' });
  });

  it('refuses a cash transaction without asking the provider', async () => {
    const ev = await event();
    const cash = await attempt(ev, { method: 'cash', status: 'completed' });
    const res = await as(request.post(`/payments/transactions/${cash.id}/refresh-status`));
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('not_refreshable');
    expect(monei.lookups).toEqual([]);
  });

  it('is tenant-scoped and needs Payments write access', async () => {
    const ev = await event();
    const a = await attempt(ev);
    monei.payments.set(a.ref, { orderId: a.order, status: 'SUCCEEDED' });
    expect((await as(request.post(`/payments/transactions/${a.id}/refresh-status`), otherGymId)).status).toBe(404);
    expect((await as(request.post(`/payments/transactions/${a.id}/refresh-status`), readOnlyGymId)).status).toBe(403);
    expect((await request.post(`/payments/transactions/${a.id}/refresh-status`).set('x-gym-id', gymId)).status).toBe(401);
    expect(monei.lookups).toEqual([]);
  });

  it('reports which transactions may be refreshed', async () => {
    const ev = await event();
    const cash = await attempt(ev, { method: 'cash', status: 'completed' });
    const prov = await attempt(ev);
    const res = await as(request.get(`/payments/billing-events/${ev}/transactions`));
    expect(res.status).toBe(200);
    const byId = new Map(res.body.items.map((t: any) => [t.id, t.can_refresh_status]));
    expect(byId.get(cash.id)).toBe(false);
    expect(byId.get(prov.id)).toBe(true);
  });
});

describe('#4694 response code and message', () => {
  const E202 = { statusCode: 'E202', statusMessage: 'Transacción rechazada por el banco emisor' };
  const E000 = { statusCode: 'E000', statusMessage: 'Transaction approved' };
  const refresh = async (id: number) => expect((await as(request.post(`/payments/transactions/${id}/refresh-status`))).status).toBe(200);
  const listed = async (ev: number, id: number) =>
    (await as(request.get(`/payments/billing-events/${ev}/transactions`))).body.items.find((t: any) => t.id === id);

  it.each(['billing_run', 'card_update'])('serves them apart after a %s is settled by a read-back', async (source) => {
    const ev = await event();
    const failed = await attempt(ev, { source });
    const paid = await attempt(ev, { source });
    monei.payments.set(failed.ref, { orderId: failed.order, status: 'FAILED', ...E202 });
    monei.payments.set(paid.ref, { orderId: paid.order, status: 'SUCCEEDED', ...E000 });
    await refresh(failed.id);
    await refresh(paid.id);
    expect(await listed(ev, failed.id)).toMatchObject({ status: 'failed', response_code: E202.statusCode, response_message: E202.statusMessage });
    expect(await listed(ev, paid.id)).toMatchObject({ status: 'completed', response_code: E000.statusCode, response_message: E000.statusMessage });
  });

  it('fills a transaction settled before they were kept, and a later answer without them erases nothing', async () => {
    const ev = await event();
    const a = await attempt(ev, { status: 'failed', providerStatus: 'FAILED', source: 'card_update' });
    monei.payments.set(a.ref, { orderId: a.order, status: 'FAILED', ...E202 });
    await refresh(a.id);
    expect(await listed(ev, a.id)).toMatchObject({ status: 'failed', provider_status: 'FAILED', response_code: 'E202' });
    monei.payments.set(a.ref, { orderId: a.order, status: 'FAILED' });
    await refresh(a.id);
    expect(await listed(ev, a.id)).toMatchObject({ response_code: 'E202', response_message: E202.statusMessage });
  });

  it('stores none from an answer that is no outcome', async () => {
    const ev = await event();
    const a = await attempt(ev);
    monei.payments.set(a.ref, { orderId: a.order, status: 'AUTHORIZED', ...E000 });
    await refresh(a.id);
    expect(await listed(ev, a.id)).toMatchObject({ status: 'pending', response_code: null, response_message: null });
  });

  it("does not report a successful payment's code as the event's failure reason", async () => {
    const ev = await event();
    const a = await attempt(ev);
    monei.payments.set(a.ref, { orderId: a.order, status: 'SUCCEEDED', ...E000 });
    await refresh(a.id);
    expect((await as(request.get(`/payments/billing-events/${ev}`))).body.failure_reason).toBeNull();
  });
});

describe('POST /payments/billing-events/:id/refresh-status', () => {
  it('refreshes the latest transaction when it is a provider one', async () => {
    const ev = await event();
    await attempt(ev, { status: 'failed', providerStatus: 'FAILED' });
    const latest = await attempt(ev);
    monei.payments.set(latest.ref, { orderId: latest.order, status: 'PENDING_PROCESSING' });

    const detail = await as(request.get(`/payments/billing-events/${ev}`));
    expect(detail.body.refresh_status_transaction_id).toBe(latest.id);

    const res = await as(request.post(`/payments/billing-events/${ev}/refresh-status`));
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(latest.id);
    expect(monei.lookups).toEqual([latest.ref]);
    expect(await row(latest.id)).toMatchObject({ provider_status: 'PENDING_PROCESSING' });
  });

  it('is not offered when the latest transaction is not a provider one, or there is none', async () => {
    const ev = await event();
    await attempt(ev, { status: 'failed', providerStatus: 'FAILED' });
    await attempt(ev, { method: 'cash', status: 'completed' });
    const detail = await as(request.get(`/payments/billing-events/${ev}`));
    expect(detail.body.refresh_status_transaction_id).toBeNull();
    const res = await as(request.post(`/payments/billing-events/${ev}/refresh-status`));
    expect(res.status).toBe(409);

    const empty = await event();
    expect((await as(request.get(`/payments/billing-events/${empty}`))).body.refresh_status_transaction_id).toBeNull();
    expect((await as(request.post(`/payments/billing-events/${empty}/refresh-status`))).status).toBe(409);
    expect(monei.lookups).toEqual([]);
  });
});

describe('#4142 GET /payments/billing-events refresh_status_action', () => {
  async function listed(ev: number) {
    const res = await as(request.get(`/payments/billing-events?member_id=${memberId}&limit=200`));
    expect(res.status).toBe(200);
    return res.body.items.find((i: any) => i.id === ev);
  }

  it('enables the menu item for a latest provider transaction with a provider reference', async () => {
    const ev = await event();
    await attempt(ev, { method: 'cash', status: 'failed' });
    await attempt(ev);
    expect((await listed(ev)).refresh_status_action).toBe('enabled');
  });

  it('disables it for a latest provider transaction with no provider reference', async () => {
    const ev = await event();
    const before = await requestCount();
    await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, amount, currency, billing_event_id, status, provider, source, method)
       VALUES (?, ?, '20.00', 'EUR', ?, 'failed', 'monei', 'billing_run', 'provider')`, [gymId, memberId, ev]);
    expect((await listed(ev)).refresh_status_action).toBe('disabled');
    expect(await requestCount()).toBe(before + 1);
    expect(monei.lookups).toEqual([]);
  });

  it('offers nothing with no transaction or a latest non-provider one', async () => {
    const none = await event();
    expect((await listed(none)).refresh_status_action).toBeNull();
    const cash = await event();
    await attempt(cash, { status: 'failed', providerStatus: 'FAILED' });
    await attempt(cash, { method: 'cash', status: 'completed' });
    expect((await listed(cash)).refresh_status_action).toBeNull();
  });
});
