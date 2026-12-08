import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';

// #4123: a Payment Transaction's Last Updated (`payment_requests.updated_at`)
// is set at creation, advances on every change of its data, and advances on a
// provider read-back that was received and processed even when it changed
// nothing — never on a lookup that failed. MONEI is stubbed as in
// payment-confirm.test.ts (`monei.down` makes every lookup throw).
const monei = vi.hoisted(() => ({
  payments: new Map<string, { orderId: string; status: string; paymentToken?: string; sequenceId?: string }>(),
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
        createPaymentRequest: async (p: { orderId: string }) => ({
          providerOrderId: `pay_${p.orderId.replace(/-/g, '')}`, checkoutUrl: 'https://pay.test/x',
        }),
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

import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';
import { withMemberPay } from './memberPay';

const WEBHOOK_SECRET = 'test-tx-updated-at-webhook';
const BILLING_SECRET = 'test-tx-updated-at-billing';
let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const today = () => new Date().toISOString().slice(0, 10);
const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = WEBHOOK_SECRET;
  process.env.INTERNAL_JOBS_SECRET = BILLING_SECRET;
  gymId = await createTestGym('Tx Updated At Gym');
  await createTestMembership(gymId, 'admin');
});

afterEach(() => {
  monei.payments.clear();
  monei.lookups = [];
  monei.down = false;
});

afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  delete process.env.INTERNAL_JOBS_SECRET;
  await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'TxUpd Member', `txupd-${uniq()}@test.com`]);
  return insertId;
}

async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, NULL, 0, 0)`, [gymId, `TxUpd-Plan-${uniq()}`]);
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, ?, DATE_SUB(CURDATE(), INTERVAL 1 YEAR), 'active')`, [gymId, insertId, price]);
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  return insertId;
}

interface Checkout {
  setId: number;
  requestId: number;
  paymentId: string;
  orderId: string;
}

/** A first payment through the real Save & Pay: a Pending Payment set with its initial event. */
async function checkout(): Promise<Checkout> {
  const created = await auth(request.post('/product-sets'))
    .send({ member_id: await member(), membership_plan_id: await plan(30), starts_at: today() });
  expect(created.status).toBe(201);
  const pay = await withMemberPay(await auth(request.post(`/product-sets/${created.body.id}/save-and-pay`)).send({}));
  expect(pay.status).toBe(201);
  const { rows } = await db.query<{ provider_ref: string; provider_order: string }>(
    'SELECT provider_ref, provider_order FROM payment_requests WHERE id = ?', [pay.body.payment_request_id]);
  return {
    setId: created.body.id, requestId: pay.body.payment_request_id,
    paymentId: rows[0].provider_ref, orderId: rows[0].provider_order,
  };
}

function confirm(paymentId: string) {
  return request.post(`/payment-page/payments/${paymentId}/confirm`).send({});
}

const PAST = '2020-01-01 00:00:00';

async function updatedAt(id: number): Promise<number> {
  const { rows } = await db.query<{ updated_at: Date }>('SELECT updated_at FROM payment_requests WHERE id = ?', [id]);
  return new Date(rows[0].updated_at).getTime();
}

/** Puts a transaction's Last Updated in the past, so a later advance is visible. */
async function age(id: number) {
  await db.query('UPDATE payment_requests SET updated_at = ? WHERE id = ?', [PAST, id]);
  expect(await updatedAt(id)).toBe(new Date(`${PAST}Z`).getTime());
}

describe('Payment Transaction Last Updated (#4123)', () => {
  it('is set when the transaction is created and reported by the Billing Event\'s transactions', async () => {
    const before = Date.now() - 5_000;
    const c = await checkout();
    expect(await updatedAt(c.requestId)).toBeGreaterThanOrEqual(before);

    const { rows } = await db.query<{ billing_event_id: number }>(
      'SELECT billing_event_id FROM payment_requests WHERE id = ?', [c.requestId]);
    const res = await auth(request.get(`/payments/billing-events/${rows[0].billing_event_id}/transactions`));
    expect(res.status).toBe(200);
    const tx = res.body.items.find((t: any) => t.id === c.requestId);
    expect(tx.updated_at).toBeTruthy();
    expect(new Date(tx.updated_at).getTime()).toBeGreaterThanOrEqual(before);
  });

  it('advances when the transaction\'s data changes, a cancellation included', async () => {
    const c = await checkout();
    await age(c.requestId);
    await db.query("UPDATE payment_requests SET status = 'cancelled' WHERE id = ?", [c.requestId]);
    expect(await updatedAt(c.requestId)).toBeGreaterThan(new Date(`${PAST}Z`).getTime());
  });

  it('advances on a processed provider answer that changes nothing', async () => {
    const c = await checkout();
    monei.payments.set(c.paymentId, { orderId: c.orderId, status: 'PENDING' });
    await age(c.requestId);
    const { rows: beforeRows } = await db.query<any>(
      'SELECT status, provider_status FROM payment_requests WHERE id = ?', [c.requestId]);

    const res = await confirm(c.paymentId);
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('pending');

    const { rows: afterRows } = await db.query<any>(
      'SELECT status, provider_status FROM payment_requests WHERE id = ?', [c.requestId]);
    expect(afterRows[0]).toEqual(beforeRows[0]);
    expect(await updatedAt(c.requestId)).toBeGreaterThan(new Date(`${PAST}Z`).getTime());
  });

  it('does not advance when the provider lookup fails', async () => {
    const c = await checkout();
    monei.down = true;
    await age(c.requestId);

    const res = await confirm(c.paymentId);
    expect(res.status).toBe(502);
    expect(await updatedAt(c.requestId)).toBe(new Date(`${PAST}Z`).getTime());
  });

  it('does not advance when the provider answers for another order', async () => {
    const c = await checkout();
    monei.payments.set(c.paymentId, { orderId: 'someone-else', status: 'SUCCEEDED' });
    await age(c.requestId);

    const res = await confirm(c.paymentId);
    expect(res.status).toBe(409);
    expect(await updatedAt(c.requestId)).toBe(new Date(`${PAST}Z`).getTime());
  });
});
