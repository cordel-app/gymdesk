import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';

// #4525 — Reconcile Payment Transactions: every 30 minutes, the payment transactions still
// pending on our side are read back from MONEI and settled from its answer.
//
// Integration: POST /payment-transactions/reconcile against the real stack; only MONEI is
// stubbed. A payment is looked up by its own provider payment id (`getPaymentStatus`), a refund
// by the payment it refunds (`getRefundedAmount`). An id the stub does not know throws, so a
// pending row another file left behind counts as `failed` and never as one of ours.
const monei = vi.hoisted(() => ({
  payments: new Map<string, { orderId: string; status: string }>(),
  refunded: new Map<string, number>(),
  down: new Set<string>(),
  lookups: [] as string[],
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
          if (monei.down.has(id)) throw new Error('Monei API error 503');
          const p = monei.payments.get(id);
          if (!p) throw new Error('Monei API error 404');
          return chargePayload({ id, ...p } as any);
        },
        getRefundedAmount: async (id: string) => {
          monei.lookups.push(id);
          if (!monei.refunded.has(id)) throw new Error('Monei API error 404');
          const cents = monei.refunded.get(id)!;
          return { providerStatus: cents > 0 ? 'REFUNDED' : 'SUCCEEDED', refundedAmount: cents };
        },
      });
    },
  };
});

import { cleanupTestGyms, createTestGym, createTestMembership, ensureTestProductSet, request, TEST_AUTH_HEADER } from './helpers';
import { withMemberPay } from './memberPay';
import { selectPendingPayments, selectPendingRefunds } from '../api/payment-transaction-reconcile';
import { SYSTEM_JOBS } from '../domain/systemJobs';

const SECRET = 'test-payment-tx-reconcile';
let gymId: string;
let ctId: number;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const today = () => new Date().toISOString().slice(0, 10);
const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const run = (secret: string | null = SECRET) => {
  const r = request.post('/payment-transactions/reconcile');
  return secret === null ? r : r.set('X-Internal-Secret', secret);
};

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = 'test-payment-tx-reconcile-webhook';
  process.env.INTERNAL_JOBS_SECRET = SECRET;
  gymId = await createTestGym('Payment Tx Reconcile Gym');
  await createTestMembership(gymId, 'admin');
  const { rows } = await db.query<{ id: number }>("SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1");
  ctId = rows[0].id;
});

afterEach(() => {
  monei.payments.clear();
  monei.refunded.clear();
  monei.down.clear();
  monei.lookups = [];
});

afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  delete process.env.INTERNAL_JOBS_SECRET;
  await db.query("DELETE FROM job_run_log WHERE job = 'payment_transaction_reconcile'");
  await db.query('DELETE FROM payment_requests WHERE gym_id = ? AND transaction_type = ?', [gymId, 'refund']);
  await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Reconcile Member', `reconcile-${uniq()}@test.com`]);
  return insertId;
}

async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, NULL, 0, 0)`, [gymId, `Reconcile-Plan-${uniq()}`]);
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, ?, DATE_SUB(CURDATE(), INTERVAL 1 YEAR), 'active')`, [gymId, insertId, price]);
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  return insertId;
}

interface Checkout { setId: number; requestId: number; paymentId: string; orderId: string }

/** A first payment through the real Save & Pay, made `minutes` old so it is past its own call. */
async function checkout(minutes = 30): Promise<Checkout> {
  const created = await auth(request.post('/product-sets'))
    .send({ member_id: await member(), membership_plan_id: await plan(30), starts_at: today() });
  expect(created.status).toBe(201);
  const pay = await withMemberPay(await auth(request.post(`/product-sets/${created.body.id}/save-and-pay`)).send({}));
  expect(pay.status).toBe(201);
  await db.query('UPDATE payment_requests SET created_at = DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE) WHERE id = ?',
    [minutes, pay.body.payment_request_id]);
  const { rows } = await db.query<{ provider_ref: string; provider_order: string }>(
    'SELECT provider_ref, provider_order FROM payment_requests WHERE id = ?', [pay.body.payment_request_id]);
  return { setId: created.body.id, requestId: pay.body.payment_request_id, paymentId: rows[0].provider_ref, orderId: rows[0].provider_order };
}

/** A collected MONEI payment of 40.00 with one provider refund of it still pending, `minutes` old. */
async function pendingRefund(minutes: number): Promise<{ refundId: number; ref: string }> {
  const memberId = await member();
  const psId = await ensureTestProductSet(gymId, memberId);
  const { insertId: eventId } = await db.query(
    `INSERT INTO billing_events (gym_id, product_set_id, member_id, event_type, amount, charge_type_id, source, attempt_count)
     VALUES (?, ?, ?, 'payment_recorded', '40.00', ?, 'system', 1)`, [gymId, psId, memberId, ctId]);
  const ref = `pay_refund_${uniq()}`;
  const { insertId: originalId } = await db.query(
    `INSERT INTO payment_requests
       (gym_id, member_id, amount, currency, charge_type_id, billing_event_id, status, provider, provider_order,
        provider_ref, source, attempt, method, created_at, completed_at)
     VALUES (?, ?, '40.00', 'EUR', ?, ?, 'completed', 'monei', UUID(), ?, 'manual', 1, 'provider',
             DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 DAY), DATE_SUB(UTC_TIMESTAMP(), INTERVAL 2 DAY))`,
    [gymId, memberId, ctId, eventId, ref]);
  const { insertId: refundId } = await db.query(
    `INSERT INTO payment_requests
       (gym_id, member_id, amount, currency, charge_type_id, billing_event_id, status, provider, source, attempt,
        method, transaction_type, refund_of_payment_request_id, created_at)
     VALUES (?, ?, '40.00', 'EUR', ?, NULL, 'pending', 'monei', 'manual', 1, 'provider', 'refund', ?,
             DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? MINUTE))`,
    [gymId, memberId, ctId, originalId, minutes]);
  return { refundId, ref };
}

async function status(id: number): Promise<string> {
  const { rows } = await db.query<{ status: string }>('SELECT status FROM payment_requests WHERE id = ?', [id]);
  return rows[0].status;
}

/** How many transactions the job's own selection takes right now (ours plus any left behind). */
async function inScopeCount(): Promise<number> {
  const payments = await selectPendingPayments();
  const refunds = await selectPendingRefunds();
  return payments.length + refunds.reduce((n, g) => n + g.pending_count, 0);
}

describe('POST /payment-transactions/reconcile — auth', () => {
  it('answers 401 without the right secret and asks MONEI nothing', async () => {
    const c = await checkout();
    monei.payments.set(c.paymentId, { orderId: c.orderId, status: 'SUCCEEDED' });
    expect((await run(null)).status).toBe(401);
    expect((await run('wrong')).status).toBe(401);
    expect(monei.lookups).toEqual([]);
    expect(await status(c.requestId)).toBe('pending');
    monei.payments.delete(c.paymentId);
    await db.query("UPDATE payment_requests SET status = 'expired' WHERE id = ?", [c.requestId]);
  });
});

describe('POST /payment-transactions/reconcile — payments and refunds', () => {
  it('settles each in-scope pending transaction from MONEI and counts each once', async () => {
    const paid = await checkout();
    const declined = await checkout();
    const stillPending = await checkout();
    const unreachable = await checkout();
    const refundDone = await pendingRefund(30);
    const refundWaiting = await pendingRefund(60);
    monei.payments.set(paid.paymentId, { orderId: paid.orderId, status: 'SUCCEEDED' });
    monei.payments.set(declined.paymentId, { orderId: declined.orderId, status: 'FAILED' });
    monei.payments.set(stillPending.paymentId, { orderId: stillPending.orderId, status: 'PENDING' });
    monei.down.add(unreachable.paymentId);
    monei.refunded.set(refundDone.ref, 4000);
    monei.refunded.set(refundWaiting.ref, 0);

    const expectedProcessed = await inScopeCount();
    const res = await run();
    expect(res.status).toBe(200);

    // The provider's answer is now the local transaction's.
    expect(await status(paid.requestId)).toBe('completed');
    expect(await status(declined.requestId)).toBe('failed');
    expect(await status(refundDone.refundId)).toBe('completed');
    // No final outcome yet, or MONEI unreachable: still pending, never marked complete.
    expect(await status(stillPending.requestId)).toBe('pending');
    expect(await status(refundWaiting.refundId)).toBe('pending');
    expect(await status(unreachable.requestId)).toBe('pending');
    // The unreachable payment did not stop the ones after it.
    expect(monei.lookups).toEqual(expect.arrayContaining([
      paid.paymentId, declined.paymentId, stillPending.paymentId, unreachable.paymentId, refundDone.ref, refundWaiting.ref,
    ]));

    // The completed payment activated what it paid for, as a webhook would have.
    const { rows: set } = await db.query<{ status: string }>('SELECT status FROM product_sets WHERE id = ?', [paid.setId]);
    expect(set[0].status).not.toBe('pending_payment');

    const m = res.body.metrics;
    expect(m.processed).toBe(expectedProcessed);
    expect(m.processed).toBe(m.created + m.updated + m.skipped + m.failed + m.deleted);
    expect(m).toMatchObject({ created: 0, deleted: 0, updated: 3, skipped: 2 });
    expect(m.failed).toBeGreaterThanOrEqual(1);
    expect(res.body.payments).toMatchObject({ updated: 2, skipped: 1 });
    expect(res.body.refunds).toMatchObject({ updated: 1, skipped: 1 });

    // The run is in the Jobs history with its metrics.
    const { rows: log } = await db.query<{ status: string; details: any }>(
      "SELECT status, details FROM job_run_log WHERE job = 'payment_transaction_reconcile' ORDER BY id DESC LIMIT 1");
    expect(log[0].status).toBe('completed');
    const details = typeof log[0].details === 'string' ? JSON.parse(log[0].details) : log[0].details;
    expect(details.metrics).toEqual(m);

    // A second run settles nothing twice: the settled ones left the scope.
    monei.lookups = [];
    const again = await run();
    expect(again.status).toBe(200);
    expect(monei.lookups).not.toContain(paid.paymentId);
    expect(monei.lookups).not.toContain(declined.paymentId);
    expect(monei.lookups).not.toContain(refundDone.ref);
    expect(monei.lookups).toContain(stillPending.paymentId);

    for (const c of [stillPending, unreachable]) {
      await db.query("UPDATE payment_requests SET status = 'expired' WHERE id = ?", [c.requestId]);
    }
    await db.query("UPDATE payment_requests SET status = 'failed' WHERE id = ?", [refundWaiting.refundId]);
  });

  it('neither reads, changes nor counts a transaction outside its scope', async () => {
    const young = await checkout(1);
    const youngRefund = await pendingRefund(1);
    const done = await checkout();
    await db.query("UPDATE payment_requests SET status = 'completed', completed_at = UTC_TIMESTAMP() WHERE id = ?", [done.requestId]);
    const cash = await checkout();
    await db.query("UPDATE payment_requests SET method = 'cash' WHERE id = ?", [cash.requestId]);
    for (const c of [young, done, cash]) monei.payments.set(c.paymentId, { orderId: c.orderId, status: 'FAILED' });
    monei.refunded.set(youngRefund.ref, 4000);

    const expectedProcessed = await inScopeCount();
    const res = await run();
    expect(res.status).toBe(200);
    expect(res.body.metrics.processed).toBe(expectedProcessed);
    for (const id of [young.paymentId, done.paymentId, cash.paymentId, youngRefund.ref]) {
      expect(monei.lookups).not.toContain(id);
    }
    expect(await status(young.requestId)).toBe('pending');
    expect(await status(youngRefund.refundId)).toBe('pending');
    expect(await status(done.requestId)).toBe('completed');
    expect(await status(cash.requestId)).toBe('pending');

    for (const c of [young, cash]) await db.query("UPDATE payment_requests SET status = 'expired' WHERE id = ?", [c.requestId]);
    await db.query("UPDATE payment_requests SET status = 'failed' WHERE id = ?", [youngRefund.refundId]);
  });
});

describe('Reconcile Payment Transactions — schedule', () => {
  it('runs every 30 minutes and can be started from Cordel → Jobs', () => {
    const job = SYSTEM_JOBS.find((j) => j.job === 'payment_transaction_reconcile');
    expect(job).toMatchObject({ path: '/payment-transactions/reconcile', manual: true });
    // Every cron fires on two minutes of the hour, 30 minutes apart.
    expect(job!.schedule).toHaveLength(1);
    const [minutes, ...rest] = job!.schedule[0].split(' ');
    expect(rest).toEqual(['*', '*', '*', '*']);
    const [a, b] = minutes.split(',').map(Number);
    expect(b - a).toBe(30);
  });
});
