// #3612 — cancelling a Billing Event that belongs to a cart awaiting payment
// (`POST /payments/billing-events/:id/cancel`).
//
// Integration: without `cancel_cart` the route answers a 409 naming the cart (name, date) and changes
// nothing; with it the event and its cart are cancelled together (the cart kept as `cancelled`, its
// items cancelled, the plan its checkout marked restored); a settled payment refuses both; an event
// with no cart keeps #2480's cancel. Only the provider is stubbed.
import { withMemberCartPay } from './memberPay';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';

const lookups = new Map<string, string>();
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
        getPaymentStatus: async (ref: string) => {
          const { rows } = await (await import('../infra/db')).db.query<any>(
            'SELECT provider_order FROM payment_requests WHERE provider_ref = ?', [ref]);
          const providerStatus = lookups.get(ref);
          if (!providerStatus) throw new Error('provider unreachable');
          return { orderId: rows[0].provider_order, providerRef: ref, providerStatus,
            status: providerStatus === 'SUCCEEDED' ? 'completed' : 'failed' };
        },
      });
    },
  };
});

import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, activateTestAssignment, cleanupTestGyms, createTestDraftAssignment, createTestGym,
  createTestMembership, request,
} from './helpers';
import { withMemberPay } from './memberPay';

const SECRET = 'test-event-cart-cancel';
let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const auth = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const one = async (sql: string, params: unknown[]) => (await db.query<any>(sql, params)).rows[0];
const cancelEvent = (eventId: number, body: Record<string, unknown> = {}, gym = gymId) =>
  auth(request.post(`/payments/billing-events/${eventId}/cancel`), gym).send(body);

function signed(payload: unknown) {
  const raw = JSON.stringify(payload);
  const t = String(Math.floor(Date.now() / 1000));
  const v1 = crypto.createHmac('sha256', SECRET).update(`${t}.${raw}`).digest('hex');
  return request.post('/webhooks/payment').set({ 'monei-signature': `t=${t},v1=${v1}` })
    .set('Content-Type', 'application/json').send(raw);
}
async function pay(paymentRequestId: number) {
  const { provider_order } = await one('SELECT provider_order FROM payment_requests WHERE id = ?', [paymentRequestId]);
  const id = crypto.randomBytes(12).toString('hex');
  return signed({ id: `evt_${id}`, type: 'charge.succeeded', objectId: id, objectType: 'charge',
    object: { id, orderId: provider_order, status: 'SUCCEEDED' } });
}

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Event Cart Cancel Member', `ecc-${uniq()}@test.com`]);
  return insertId;
}
async function product(frequency: 'once' | 'month', amount = '30.00'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, is_system, currency, amount, tax_behavior)
     VALUES (?, ?, ?, ?, 'active', 'public', 0, 'EUR', ?, 'inclusive')`,
    [gymId, `PC Product ${uniq()}`, frequency === 'once' ? 'fee' : 'service', frequency, amount]);
  return insertId;
}

/** A one-time Product staff bought and sent for payment: a pending purchase with its own Billing Event. */
async function pendingOneTime() {
  const m = await member();
  const res = await withMemberCartPay(await auth(request.post(`/members/${m}/product-purchases`)).send({ product_id: await product('once') }));
  expect(res.status).toBe(201);
  const line = await one(
    'SELECT id, source_id, purchase_id, status FROM product_oneoff_snapshots WHERE gym_id = ? AND member_id = ? AND source_id IS NOT NULL',
    [gymId, m]);
  const ev = await one(
    `SELECT be.id FROM billing_events be JOIN billing_event_oneoff_snapshots j ON j.billing_event_id = be.id
      WHERE j.product_oneoff_snapshot_id = ?`, [line.id]);
  const pr = await one('SELECT id, provider_ref FROM payment_requests WHERE billing_event_id = ?', [ev.id]);
  // The provider answers that nobody has paid yet (an unknown outcome would be refused).
  lookups.set(pr.provider_ref, 'PENDING');
  return { memberId: m, purchaseId: Number(line.purchase_id), lineSourceId: Number(line.source_id), eventId: Number(ev.id), request: pr };
}

/**
 * A running plan marked `to_be_canceled` in the owner's cart, plus a recurring Product added to that
 * cart and sent for payment: one Pending Payment Product Set with its initial Billing Event.
 */
async function pendingSetWithMarkedPlan() {
  const m = await member();
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status) VALUES (?, ?, 'active', 'staff_only')`,
    [gymId, `PC Plan ${uniq()}`]);
  const umId = await createTestDraftAssignment(gymId, m, planId, { startsAt: '2026-01-01' });
  await activateTestAssignment(gymId, umId);
  await db.query('UPDATE plan_snapshots SET ends_at = ? WHERE gym_id = ? AND anchor_plan_snapshot_id = ?', ['2027-06-30', gymId, umId]);
  const mark = await auth(request.post(`/user-memberships/${umId}/mark-cancel`));
  expect(mark.status).toBe(200);
  const add = await auth(request.post(`/members/${m}/product-purchases`)).send({ product_id: await product('month', '20.00') });
  expect(add.status).toBe(201);
  expect(Number(add.body.product_set_id)).toBe(Number(mark.body.product_set_id));
  const sp = await withMemberPay(await auth(request.post(`/product-sets/${mark.body.product_set_id}/save-and-pay`)).send({}));
  expect(sp.status).toBe(201);
  expect(sp.body.status).toBe('pending_payment');
  const set = await one('SELECT id, purchase_id FROM product_sets WHERE id = ?', [mark.body.product_set_id]);
  const pr = await one('SELECT provider_ref FROM payment_requests WHERE id = ?', [sp.body.payment_request_id]);
  if (pr?.provider_ref) lookups.set(pr.provider_ref, 'PENDING');
  return { memberId: m, umId, setId: Number(set.id), purchaseId: Number(set.purchase_id), paymentRequestId: Number(sp.body.payment_request_id) };
}

const planState = (umId: number) => one(
  'SELECT status, ends_at, previous_end_date FROM plan_snapshots WHERE gym_id = ? AND anchor_plan_snapshot_id = ? ORDER BY id DESC LIMIT 1',
  [gymId, umId]);

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = SECRET;
  gymId = await createTestGym('Event Cart Cancel Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Event Cart Cancel Other Gym');
  await createTestMembership(otherGymId, 'admin');
});
afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  await db.query('DELETE FROM payment_requests WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await cleanupTestGyms();
  await db.end();
});

const eventCancelled = async (id: number) => (await one('SELECT cancelled_at FROM billing_events WHERE id = ?', [id])).cancelled_at != null;
const cartStatus = async (id: number) => (await one('SELECT status FROM purchases WHERE id = ?', [id]))?.status ?? null;

describe('#3612 — a Billing Event linked to a pending cart', () => {
  it('asks for confirmation, naming the cart and its date, and changes nothing', async () => {
    const p = await pendingOneTime();
    const cart = await one("SELECT name, DATE_FORMAT(created_at, '%Y-%m-%dT%H:%i:%sZ') AS created_at FROM purchases WHERE id = ?", [p.purchaseId]);
    const res = await cancelEvent(p.eventId);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('cart_cancellation_confirmation_required');
    expect(res.body.cart).toEqual({ id: p.purchaseId, name: cart.name, created_at: cart.created_at });
    expect(await eventCancelled(p.eventId)).toBe(false);
    expect(await cartStatus(p.purchaseId)).toBe('pending_payment');
    const pr = await one('SELECT status FROM payment_requests WHERE id = ?', [p.request.id]);
    expect(pr.status).toBe('pending');
  });

  it('cancels the event and its cart together on confirmation', async () => {
    const p = await pendingOneTime();
    const res = await cancelEvent(p.eventId, { cancel_cart: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ billing_event_id: p.eventId, new_status: 'cancelled', cart: { id: p.purchaseId, mode: 'kept' } });
    expect(await eventCancelled(p.eventId)).toBe(true);
    expect(await cartStatus(p.purchaseId)).toBe('cancelled');
    const line = await one('SELECT status FROM product_oneoff_snapshots WHERE source_id = ?', [p.lineSourceId]);
    expect(line.status).toBe('cancelled');
    const pr = await one('SELECT status FROM payment_requests WHERE id = ?', [p.request.id]);
    expect(pr.status).toBe('expired');
    const again = await cancelEvent(p.eventId, { cancel_cart: true });
    expect(again.status).toBe(409);
  });

  it('cancels a Pending Payment Product Set cart and restores the plan its checkout marked', async () => {
    const s = await pendingSetWithMarkedPlan();
    const ev = await one('SELECT billing_event_id FROM payment_requests WHERE id = ?', [s.paymentRequestId]);
    const first = await cancelEvent(Number(ev.billing_event_id));
    expect(first.status).toBe(409);
    expect(first.body.cart.id).toBe(s.purchaseId);
    const res = await cancelEvent(Number(ev.billing_event_id), { cancel_cart: true });
    expect(res.status).toBe(200);
    expect(await eventCancelled(Number(ev.billing_event_id))).toBe(true);
    expect(await cartStatus(s.purchaseId)).toBe('cancelled');
    expect((await one('SELECT status FROM product_sets WHERE id = ?', [s.setId])).status).toBe('cancelled');
    expect((await planState(s.umId)).status).toBe('active');
  });

  it('refuses both when the payment has settled with the provider', async () => {
    const p = await pendingOneTime();
    lookups.set(p.request.provider_ref, 'SUCCEEDED');
    const res = await cancelEvent(p.eventId, { cancel_cart: true });
    expect(res.status).toBe(409);
    expect(res.body.error).not.toBe('cart_cancellation_confirmation_required');
    expect(await eventCancelled(p.eventId)).toBe(false);
    expect(await cartStatus(p.purchaseId)).not.toBe('cancelled');
  });

  it('rejects a non-boolean confirmation and another gym\'s event', async () => {
    const p = await pendingOneTime();
    expect((await cancelEvent(p.eventId, { cancel_cart: 'yes' })).status).toBe(400);
    const other = await cancelEvent(p.eventId, { cancel_cart: true }, otherGymId);
    expect(other.status).toBe(404);
    expect(await eventCancelled(p.eventId)).toBe(false);
    expect(await cartStatus(p.purchaseId)).toBe('pending_payment');
  });

  it('keeps the Billing Event-only cancel for an event with no cart', async () => {
    const m = await member();
    const { rows } = await db.query<{ id: number }>("SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1");
    const { insertId: setId } = await db.query(
      `INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at, pending_at)
       VALUES (?, ?, 'pending_payment', CURDATE(), UTC_TIMESTAMP())`, [gymId, m]);
    const { insertId: eventId } = await db.query(
      `INSERT INTO billing_events (gym_id, product_set_id, member_id, event_type, amount, charge_type_id, source, attempt_count)
       VALUES (?, ?, ?, 'payment_recorded', '40.00', ?, 'system', 1)`, [gymId, setId, m, rows[0].id]);
    await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, amount, currency, charge_type_id, billing_event_id, status, provider,
         provider_order, source, attempt, method, created_at)
       VALUES (?, ?, '40.00', 'EUR', ?, ?, 'pending', 'monei', ?, 'customer', 1, 'provider', UTC_TIMESTAMP())`,
      [gymId, m, rows[0].id, eventId, `ecc-${uniq()}`]);
    const res = await cancelEvent(Number(eventId));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ billing_event_id: Number(eventId), new_status: 'cancelled', expired_attempts: 1 });
    expect(res.body.cart).toBeUndefined();
  });
});
