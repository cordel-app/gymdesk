// #4570 — cancelling a plan or a recurring Product marks the future `scheduled` / `failed` Billing
// Events it leaves behind that hold a Payment Transaction as `cancelled` (their transactions kept),
// where until now only the ones without a transaction were handled (deleted) and these stayed
// open, to be collected for a plan or Product that had ended. Events without a transaction are
// still deleted, an `overdue` event is untouched, and an attempted event whose period the new
// version still bills is left as it was.
//
// Integration: the rule under test is what the commit of a cancelling version leaves in
// `billing_events` and `payment_requests`. Only the provider's `createPaymentRequest` is stubbed.

import crypto from 'crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';

vi.mock('../payments', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../payments')>();
  return {
    ...mod,
    getPaymentProvider: () => {
      const real = mod.getPaymentProvider();
      return Object.assign(Object.create(real), {
        createPaymentRequest: async (p: { orderId: string }) => ({
          providerOrderId: `monei-${p.orderId}`, checkoutUrl: 'https://pay.test/x',
        }),
      });
    },
  };
});

import { cleanupTestGyms, createTestGym, createTestMembership, fillWindowFromTomorrow, request, TEST_AUTH_HEADER } from './helpers';
import { withMemberPay } from './memberPay';
import { syncBillingEventStatuses } from '../api/billing-event-persisted-status';

const SECRET = 'test-4570-webhook';
let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const day = (n: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const TODAY = day(0);

const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const base = (memberId: number) => `/members/${memberId}/product-purchases`;

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Cancel Future Member', `cf-${uniq()}@test.com`]);
  return insertId;
}

async function product(name: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, is_system,
        currency, amount, tax_behavior)
     VALUES (?, ?, 'service', 'year', 'active', 'public', 0, 'EUR', '20.00', 'inclusive')`,
    [gymId, name]);
  return insertId;
}

async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, NULL, 0, 0)`, [gymId, `CF-Plan-${uniq()}`]);
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, ?, 'active')`,
    [gymId, insertId, price, day(-365)]);
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return insertId;
}

function webhook(payload: unknown) {
  const raw = JSON.stringify(payload);
  const t = String(Math.floor(Date.now() / 1000));
  const v1 = crypto.createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
  return request.post('/webhooks/payment').set({ 'monei-signature': `t=${t},v1=${v1}` })
    .set('Content-Type', 'application/json').send(raw);
}

async function pay(paymentRequestId: number) {
  const { rows } = await db.query<any>('SELECT provider_order FROM payment_requests WHERE id = ?', [paymentRequestId]);
  const id = crypto.randomBytes(12).toString('hex');
  return webhook({
    id: `evt_${id}`, type: 'charge.succeeded', objectId: id, objectType: 'charge',
    object: { id, orderId: rows[0].provider_order, status: 'SUCCEEDED' },
  });
}

/** A member with a paid monthly plan; returns the plan's assignment id. */
async function memberWithPlan(): Promise<{ memberId: number; umId: number }> {
  const memberId = await member();
  const planId = await plan(40);
  const set = await auth(request.post('/product-sets')).send({ member_id: memberId, membership_plan_id: planId, starts_at: TODAY });
  expect(set.status, JSON.stringify(set.body)).toBeLessThan(300);
  const first = await withMemberPay(await auth(request.post(`/product-sets/${set.body.id}/save-and-pay`)).send({}));
  expect(first.status, JSON.stringify(first.body)).toBeLessThan(300);
  expect((await pay(first.body.payment_request_id)).status).toBe(200);
  await fillWindowFromTomorrow(gymId, Number(set.body.id));
  const { rows } = await db.query<any>(
    `SELECT s.anchor_plan_snapshot_id AS um FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
      WHERE j.product_set_id = ? ORDER BY s.id LIMIT 1`, [set.body.id]);
  return { memberId, umId: Number(rows[0].um ?? 0) };
}

/** The recurring row of `GET /members/:id/products` for one Product. */
async function line(memberId: number, productId: number) {
  const list = await auth(request.get(`/members/${memberId}/products`));
  expect(list.status).toBe(200);
  const rows = (list.body.items as any[]).filter((r) => r.source === 'recurring' && r.product_id === productId);
  expect(rows).toHaveLength(1);
  return rows[0];
}

/** Adds a yearly recurring Product to the member's plan, paid. */
async function addLine(memberId: number): Promise<number> {
  const productId = await product(`CF Locker ${uniq()}`);
  const add = await auth(request.post(base(memberId))).send({ product_id: productId });
  expect(add.status, JSON.stringify(add.body)).toBeLessThan(300);
  const sp = await withMemberPay(await auth(request.post(`/product-sets/${add.body.product_set_id}/save-and-pay`)).send({}));
  expect(sp.status, JSON.stringify(sp.body)).toBeLessThan(300);
  expect((await pay(sp.body.payment_request_id)).status).toBe(200);
  return productId;
}

/** Removes the line through the cart and commits it, as the Admin's Cancel does. */
async function cancelLine(memberId: number, productId: number) {
  const d = await auth(request.post('/product-sets/draft')).send({ member_id: memberId });
  expect(d.status, JSON.stringify(d.body)).toBeLessThan(300);
  const carried = await line(memberId, productId);
  const removed = await auth(request.delete(`${base(memberId)}/recurring/${carried.draft_line_id}`));
  expect(removed.status, JSON.stringify(removed.body)).toBe(200);
  await commitDraft(memberId);
}

async function commitDraft(memberId: number) {
  const { rows } = await db.query<any>(
    `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'in_cart' ORDER BY id DESC LIMIT 1`,
    [gymId, memberId]);
  expect(rows[0]).toBeTruthy();
  const out = await auth(request.post(`/product-sets/${rows[0].id}/activate`)).send({});
  expect(out.status, JSON.stringify(out.body)).toBeLessThan(300);
}

/** The member's future scheduled obligations, oldest first. */
async function futureObligations(memberId: number) {
  return (await db.query<any>(
    `SELECT id, schedule_id, DATE_FORMAT(billing_date, '%Y-%m-%d') AS billing_date, status, cancelled_at
       FROM billing_events
      WHERE gym_id = ? AND member_id = ? AND event_type = 'charge_created' AND billing_date > UTC_DATE()
      ORDER BY billing_date, id`, [gymId, memberId])).rows;
}

/** A Payment Transaction on the event (a Pay now that failed), its status re-derived as every writer does. */
async function failedAttempt(memberId: number, eventId: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO payment_requests
       (gym_id, member_id, amount, currency, billing_event_id, status, provider, source, attempt, method, created_at)
     VALUES (?, ?, '40.00', 'EUR', ?, 'failed', 'monei', 'customer', 1, 'provider', UTC_TIMESTAMP())`,
    [gymId, memberId, eventId]);
  await db.transaction((tx) => syncBillingEventStatuses(tx, [eventId]));
  return insertId;
}

const eventRow = async (id: number) => (await db.query<any>(
  'SELECT id, status, cancelled_at FROM billing_events WHERE id = ?', [id])).rows[0];
const attemptRow = async (id: number) => (await db.query<any>(
  'SELECT id, status, billing_event_id FROM payment_requests WHERE id = ?', [id])).rows[0];

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = SECRET;
  gymId = await createTestGym('Cancel Attempted Future Events Gym');
  await createTestMembership(gymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('#4896 a payment method chosen for a future event', () => {
  it('stays on that date when a new version of the Product Set replaces the event', async () => {
    const { memberId } = await memberWithPlan();
    const scheduled = async () => (await db.query<any>(
      `SELECT id, DATE_FORMAT(billing_date, '%Y-%m-%d') AS date, payment_method FROM billing_events
        WHERE gym_id = ? AND member_id = ? AND status = 'scheduled' AND billing_date > ? ORDER BY billing_date, id`,
      [gymId, memberId, TODAY])).rows;
    const before = await scheduled();
    expect(before.length).toBeGreaterThan(1);
    const put = await auth(request.put(`/payments/billing-events/${before[0].id}/payment-method`)).send({ payment_method: 'cash' });
    expect(put.status, JSON.stringify(put.body)).toBe(200);

    await addLine(memberId);

    const after = await scheduled();
    expect(after.some((e: any) => e.id === before[0].id)).toBe(false);
    expect(after.filter((e: any) => e.date === before[0].date).map((e: any) => e.payment_method)).toEqual(['cash']);
    expect(after.filter((e: any) => e.date !== before[0].date).every((e: any) => e.payment_method === 'automated')).toBe(true);
  });
});

describe('#4570 — cancelling a plan', () => {
  it('cancels the future attempted obligations, keeps their transactions, and still deletes the unattempted ones', async () => {
    const { memberId, umId } = await memberWithPlan();
    expect(umId).toBeGreaterThan(0);
    const future = await futureObligations(memberId);
    expect(future.length).toBeGreaterThanOrEqual(2);
    const [attempted, untouched] = future;
    const attemptId = await failedAttempt(memberId, Number(attempted.id));
    expect(['scheduled', 'failed']).toContain((await eventRow(Number(attempted.id))).status);

    // Cancel now: the plan ends today, so it owes no future period.
    const del = await auth(request.delete(`/user-memberships/${umId}`));
    expect(del.status, JSON.stringify(del.body)).toBeLessThan(300);
    const mark = await auth(request.post(`/user-memberships/${umId}/mark-cancel-immediately`));
    if (mark.status === 200) await commitDraft(memberId);

    const after = await eventRow(Number(attempted.id));
    expect(after.cancelled_at).not.toBeNull();
    expect(after.status).toBe('cancelled');
    // Its transaction and history are kept.
    expect(await attemptRow(attemptId)).toEqual(expect.objectContaining({ status: 'failed', billing_event_id: Number(attempted.id) }));
    // The one nobody attempted is deleted, as before.
    expect(await eventRow(Number(untouched.id))).toBeUndefined();
    // Nothing future is left to collect.
    expect((await futureObligations(memberId)).filter((e) => e.cancelled_at == null)).toEqual([]);
  });
});

describe('#4570 — cancelling a recurring Product', () => {
  it('cancels the Product\'s future attempted obligation and leaves the running plan\'s attempted one open', async () => {
    const { memberId } = await memberWithPlan();
    const productId = await addLine(memberId);

    // The plan keeps billing: its next attempted obligation must stay as it is.
    const planEvent = (await futureObligations(memberId))[0];
    const planAttempt = await failedAttempt(memberId, Number(planEvent.id));
    const planStatus = (await eventRow(Number(planEvent.id))).status;

    // The Product's next yearly period, attempted ahead of its date (a failed Pay now).
    const { rows: sch } = await db.query<any>(
      `SELECT schedule_id FROM product_periodical_snapshots
        WHERE gym_id = ? AND member_id = ? AND product_id = ? AND schedule_id IS NOT NULL
        ORDER BY id DESC LIMIT 1`, [gymId, memberId, productId]);
    const scheduleId = Number(sch[0].schedule_id);
    const { rows: active } = await db.query<any>(
      `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'`, [gymId, memberId]);
    const periodStart = day(400);
    const { insertId: productEvent } = await db.query(
      `INSERT INTO billing_events
         (gym_id, member_id, event_type, name, source, amount, product_set_id, schedule_id,
          period_start, period_end, billing_date, status, created_by)
       VALUES (?, ?, 'charge_created', 'CF Locker', 'system', 20, ?, ?, ?, ?, ?, 'scheduled', 'System')`,
      [gymId, memberId, active[0].id, scheduleId, periodStart, day(764), periodStart]);
    await db.query(
      `INSERT INTO billing_event_lines (gym_id, billing_event_id, kind, source, product_id, item_name, quantity,
          regular_unit_price, treatment_action, amount, schedule_id, period_start, period_end)
       VALUES (?, ?, 'product', 'product', ?, 'CF Locker', 1, 20, 'no_benefit', 20, ?, ?, ?)`,
      [gymId, productEvent, productId, scheduleId, periodStart, day(764)]);
    const productAttempt = await failedAttempt(memberId, productEvent);

    await cancelLine(memberId, productId);

    const cancelled = await eventRow(productEvent);
    expect(cancelled.cancelled_at).not.toBeNull();
    expect(cancelled.status).toBe('cancelled');
    expect(await attemptRow(productAttempt)).toEqual(expect.objectContaining({ status: 'failed', billing_event_id: productEvent }));

    const kept = await eventRow(Number(planEvent.id));
    expect(kept.cancelled_at).toBeNull();
    expect(kept.status).toBe(planStatus);
    expect(await attemptRow(planAttempt)).toEqual(expect.objectContaining({ status: 'failed' }));
  });
});

describe('#4570 — an overdue obligation', () => {
  it('is neither cancelled nor deleted when the plan is cancelled', async () => {
    const { memberId, umId } = await memberWithPlan();
    const [future] = await futureObligations(memberId);
    const attemptId = await failedAttempt(memberId, Number(future.id));
    // Marked Overdue (the status the billing run gives a due charge of a non-Automated payer).
    await db.query('UPDATE billing_events SET overdue_at = UTC_TIMESTAMP() WHERE id = ?', [future.id]);
    await db.transaction((tx) => syncBillingEventStatuses(tx, [Number(future.id)]));
    expect((await eventRow(Number(future.id))).status).toBe('overdue');

    const del = await auth(request.delete(`/user-memberships/${umId}`));
    expect(del.status, JSON.stringify(del.body)).toBeLessThan(300);
    const mark = await auth(request.post(`/user-memberships/${umId}/mark-cancel-immediately`));
    if (mark.status === 200) await commitDraft(memberId);

    const after = await eventRow(Number(future.id));
    expect(after).toBeDefined();
    expect(after.cancelled_at).toBeNull();
    expect(await attemptRow(attemptId)).toBeDefined();
  });
});
