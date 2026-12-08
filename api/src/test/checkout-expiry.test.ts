// #3865 — the 24-hour checkout expiry is driven by the Billing Event's own deadline
// (`billing_events.expires_at`): set 24 hours after a checkout event is created, moved to 24 hours
// after each new Payment Transaction, and swept by `expireDueCheckouts()` from due events — never
// from a Product Set's clock or a payment request's. Integration against the real stack; only the
// provider is stubbed (`createPaymentRequest`, and `getPaymentStatus` from a lookup table).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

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
          return {
            orderId: rows[0].provider_order, providerRef: ref, providerStatus,
            status: providerStatus === 'SUCCEEDED' ? 'completed' : providerStatus === 'FAILED' ? 'failed' : 'pending',
          };
        },
      });
    },
  };
});

import { verifyToken } from '@clerk/backend';
import { withMemberPay } from './memberPay';
import { db } from '../infra/db';
import { expireDueCheckouts, selectDueCheckoutEvents } from '../api/checkout-expiry';
import { recordPaymentAttempt } from '../api/payment-attempt';
import { runBillingCleanup } from '../api/billing-cleanup';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';
import { TEST_PURCHASES } from './productSnapshotReads';

let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const log = { info: () => {}, warn: () => {}, error: () => {} } as any;
const staff = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const asMember = (clerk: string, method: 'get' | 'post', path: string) => {
  vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any);
  return (request as any)[method](`/me/cart${path}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
};
const one = async (sql: string, params: unknown[]) => (await db.query<any>(sql, params)).rows[0];

async function member(): Promise<{ clerk: string; id: number }> {
  const clerk = `co-exp-${uniq()}`;
  await createTestMembership(gymId, 'member', clerk);
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'Checkout Member', `${clerk}@t.com`, clerk]);
  return { clerk, id: insertId };
}

async function product(amount: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
     VALUES (?, ?, 'fee', 'once', 'active', 'public', 'EUR', ?, 'inclusive')`,
    [gymId, `P-${uniq()}`, amount]);
  return insertId;
}

async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit) VALUES (?, ?, 'active', 'public', '1')`,
    [gymId, `Plan-${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`, [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  return insertId;
}

/**
 * Staff send a member's Product Set to the Members App (Pending Payment, no Billing Event, #4121) and
 * the member clicks Pay, which writes the initial event and its first attempt.
 */
async function sentSet(memberId: number): Promise<{ setId: number; eventId: number }> {
  const d = await staff(request.post('/product-sets')).send({ member_id: memberId, membership_plan_id: await plan(30), starts_at: TODAY });
  expect(d.status).toBe(201);
  const res = await withMemberPay(await staff(request.post(`/product-sets/${d.body.id}/pay`)).send({ method: 'members_app' }));
  expect(res.status).toBe(201);
  // The member opened the hosted page and never paid: the provider reports it `PENDING`.
  const attempt = await one('SELECT provider_ref FROM payment_requests WHERE id = ?', [res.body.payment_request_id]);
  if (attempt?.provider_ref) lookups.set(attempt.provider_ref, 'PENDING');
  return { setId: Number(d.body.id), eventId: Number(res.body.billing_event_id) };
}

/** A member's standalone cart checkout of `count` one-time Products (and, optionally, more left in the cart). */
async function standalone(count: number, leftInCart = 0) {
  const m = await member();
  const paid: number[] = [];
  for (let i = 0; i < count; i += 1) {
    paid.push(Number((await asMember(m.clerk, 'post', '/purchases').send({ product_id: await product('5.00') })).body.purchase_id));
  }
  const kept: number[] = [];
  for (let i = 0; i < leftInCart; i += 1) {
    kept.push(Number((await asMember(m.clerk, 'post', '/purchases').send({ product_id: await product('7.00') })).body.purchase_id));
  }
  const res = await asMember(m.clerk, 'post', '/checkout').send(leftInCart > 0 ? { purchase_ids: paid } : {});
  expect(res.status).toBe(201);
  const eventId = Number(res.body.billingEventId);
  const attempt = await one('SELECT id, provider_order, provider_ref FROM payment_requests WHERE billing_event_id = ? ORDER BY id DESC', [eventId]);
  // The member opened the hosted page and never paid: the provider reports it `PENDING`.
  if (attempt.provider_ref) lookups.set(attempt.provider_ref, 'PENDING');
  return { member: m, eventId, attemptId: Number(attempt.id), order: attempt.provider_order as string, paid, kept };
}

/** Inserts another Payment Transaction on an event, dated `offsetHours` from now, the way every writer does. */
async function addAttempt(eventId: number, offsetHours: number, ref: string | null = null): Promise<number> {
  const ev = await one('SELECT member_id, amount FROM billing_events WHERE id = ?', [eventId]);
  const { insertId } = await db.query(
    `INSERT INTO payment_requests (gym_id, member_id, billing_event_id, amount, currency, status, provider, provider_order,
                                   provider_ref, source, created_by, created_at)
     VALUES (?, ?, ?, ?, 'EUR', 'pending', 'monei', ?, ?, 'product_purchase', 'Test', UTC_TIMESTAMP() + INTERVAL ? HOUR)`,
    [gymId, ev.member_id, eventId, ev.amount, `order-${uniq()}`, ref, offsetHours]);
  await recordPaymentAttempt(db, insertId);
  return insertId;
}

const hoursToDeadline = async (eventId: number) =>
  Number((await one('SELECT TIMESTAMPDIFF(MINUTE, created_at, expires_at) AS m FROM billing_events WHERE id = ?', [eventId])).m);
const deadlineMinusAttempt = async (eventId: number, attemptId: number) =>
  Number((await one(
    `SELECT TIMESTAMPDIFF(MINUTE, pr.created_at, be.expires_at) AS m
       FROM billing_events be JOIN payment_requests pr ON pr.id = ? WHERE be.id = ?`, [attemptId, eventId])).m);
const age = (eventId: number) =>
  db.query('UPDATE billing_events SET expires_at = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE id = ?', [eventId]);
const purchaseStatus = async (id: number) =>
  (await one(`SELECT status FROM ${TEST_PURCHASES} AS legacy WHERE id = ?`, [id]))?.status ?? null;
const eventStatus = async (id: number) => (await one('SELECT status, expired_at, expires_at FROM billing_events WHERE id = ?', [id]));

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = 'test-3865';
  gymId = await createTestGym('Checkout expiry gym');
  await createTestMembership(gymId, 'admin');
});
afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('the deadline lives on the Billing Event', () => {
  it('a hand-off to the Members App the member has not paid holds no event, so nothing is due to expire (#4121)', async () => {
    const m = await member();
    const d = await staff(request.post('/product-sets')).send({ member_id: m.id, membership_plan_id: await plan(30), starts_at: TODAY });
    const res = await staff(request.post(`/product-sets/${d.body.id}/pay`)).send({ method: 'members_app' });
    expect(res.status).toBe(201);
    expect(res.body.billing_event_id).toBeNull();
    await db.query('UPDATE product_sets SET pending_at = UTC_TIMESTAMP() - INTERVAL 25 HOUR WHERE id = ?', [d.body.id]);
    await expireDueCheckouts(log, { gymId });
    expect((await one('SELECT status FROM product_sets WHERE id = ?', [d.body.id])).status).toBe('pending_payment');
    expect((await one('SELECT COUNT(*) AS n FROM billing_events WHERE product_set_id = ?', [d.body.id])).n).toBe(0);
  });

  it('a checkout event with no attempt gets 24 hours from its creation; each new attempt restarts them', async () => {
    const m = await member();
    const { eventId } = await sentSet(m.id);
    expect(await hoursToDeadline(eventId)).toBe(24 * 60);

    const first = await addAttempt(eventId, 2);
    expect(await deadlineMinusAttempt(eventId, first)).toBe(24 * 60);
    const later = await addAttempt(eventId, 5);
    expect(await deadlineMinusAttempt(eventId, later)).toBe(24 * 60);
    // The older attempt no longer decides it.
    expect(await deadlineMinusAttempt(eventId, first)).toBe(27 * 60);
    // There is no deadline on the attempt itself.
    const cols = await db.query<any>(
      `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payment_requests' AND COLUMN_NAME = 'expires_at'`, []);
    expect(Number(cols.rows[0].n)).toBe(0);
  });

  it('a hosted standalone checkout is given its deadline from its attempt', async () => {
    const s = await standalone(1);
    expect(await deadlineMinusAttempt(s.eventId, s.attemptId)).toBe(24 * 60);
    expect((await staff(request.get(`/payments/billing-events/${s.eventId}`))).body.expires_at).toBeTruthy();
  });

  it('a recurring obligation never gets a deadline, even when an attempt is made on it', async () => {
    const m = await member();
    const { setId } = await sentSet(m.id);
    const { insertId: eventId } = await db.query(
      `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, billing_date, created_by)
       VALUES (?, ?, 'charge_created', 'system', '30.00', ?, ?, 'Test')`, [gymId, m.id, setId, TODAY]);
    await addAttempt(eventId, 0);
    await db.query(`UPDATE payment_requests SET status = 'expired' WHERE billing_event_id = ?`, [eventId]);
    expect((await eventStatus(eventId)).expires_at).toBeNull();
    await expireDueCheckouts(log);
    expect((await eventStatus(eventId)).expired_at).toBeNull();
  });
});

describe('expireDueCheckouts()', () => {
  it('selects due Billing Events, never a Product Set by its own clock', async () => {
    const m = await member();
    const due = await sentSet(m.id);
    await age(due.eventId);
    const m2 = await member();
    const old = await sentSet(m2.id);
    // The set's own clock says 25 hours; its event's deadline has not passed.
    await db.query('UPDATE product_sets SET pending_at = UTC_TIMESTAMP() - INTERVAL 25 HOUR WHERE id = ?', [old.setId]);

    const selected = (await selectDueCheckoutEvents(gymId)).map((r) => Number(r.id));
    expect(selected).toContain(due.eventId);
    expect(selected).not.toContain(old.eventId);

    await expireDueCheckouts(log, { gymId });
    expect((await one('SELECT status FROM product_sets WHERE id = ?', [due.setId])).status).toBe('cancelled');
    expect((await eventStatus(due.eventId)).status).toBe('expired_24h');
    expect((await one('SELECT status FROM product_sets WHERE id = ?', [old.setId])).status).toBe('pending_payment');
  });

  it('expires a standalone checkout on its own: its purchases only, the rest of the cart untouched, idempotently', async () => {
    const s = await standalone(2, 1);
    await age(s.eventId);
    expect(await expireDueCheckouts(log, { gymId })).toBeGreaterThanOrEqual(1);

    const ev = await eventStatus(s.eventId);
    expect(ev.status).toBe('expired_24h');
    expect(ev.expired_at).not.toBeNull();
    expect((await one('SELECT status FROM payment_requests WHERE id = ?', [s.attemptId])).status).toBe('expired_24h');
    for (const id of s.paid) expect(await purchaseStatus(id)).toBe('cancelled');
    for (const id of s.kept) expect(await purchaseStatus(id)).toBe('in_cart');

    const before = ev.expired_at;
    await expireDueCheckouts(log, { gymId });
    expect((await eventStatus(s.eventId)).expired_at).toEqual(before);
  });

  it('a standalone checkout and a Product Set checkout of one member expire independently', async () => {
    const s = await standalone(1);
    const set = await sentSet(s.member.id);
    await age(s.eventId);
    await expireDueCheckouts(log, { gymId });
    expect(await purchaseStatus(s.paid[0])).toBe('cancelled');
    expect((await one('SELECT status FROM product_sets WHERE id = ?', [set.setId])).status).toBe('pending_payment');
    expect((await eventStatus(set.eventId)).expired_at).toBeNull();
  });

  it('settles a payment the provider reports captured instead of expiring it', async () => {
    const s = await standalone(1);
    const ref = `paid-${s.attemptId}`;
    await db.query('UPDATE payment_requests SET provider_ref = ? WHERE id = ?', [ref, s.attemptId]);
    lookups.set(ref, 'SUCCEEDED');
    await age(s.eventId);
    await expireDueCheckouts(log, { gymId });
    expect((await one('SELECT status FROM payment_requests WHERE id = ?', [s.attemptId])).status).toBe('completed');
    expect(await purchaseStatus(s.paid[0])).toBe('active');
    expect((await eventStatus(s.eventId)).expired_at).toBeNull();
  });

  it('leaves an in-flight or unknown payment pending without moving its deadline', async () => {
    const s = await standalone(1);
    const ref = `flight-${s.attemptId}`;
    await db.query('UPDATE payment_requests SET provider_ref = ? WHERE id = ?', [ref, s.attemptId]);
    lookups.set(ref, 'AUTHORIZED');
    await age(s.eventId);
    const deadline = (await eventStatus(s.eventId)).expires_at;
    await expireDueCheckouts(log, { gymId });
    expect((await one('SELECT status FROM payment_requests WHERE id = ?', [s.attemptId])).status).toBe('pending');
    expect(await purchaseStatus(s.paid[0])).toBe('pending_payment');
    const ev = await eventStatus(s.eventId);
    expect(ev.expired_at).toBeNull();
    expect(ev.expires_at).toEqual(deadline);
    // Still due: the next run asks again.
    expect((await selectDueCheckoutEvents(gymId)).map((r) => Number(r.id))).toContain(s.eventId);
  });

  it('a failed earlier attempt does not close an event a later attempt keeps open', async () => {
    const s = await standalone(1);
    await db.query(`UPDATE payment_requests SET status = 'failed' WHERE id = ?`, [s.attemptId]);
    await addAttempt(s.eventId, 0);
    await expireDueCheckouts(log, { gymId });
    expect((await eventStatus(s.eventId)).expired_at).toBeNull();
    expect(await purchaseStatus(s.paid[0])).toBe('pending_payment');
  });

  it('records a late successful payment on an expired checkout and activates nothing', async () => {
    const s = await standalone(1);
    const ref = `late-${s.attemptId}`;
    await db.query('UPDATE payment_requests SET provider_ref = ? WHERE id = ?', [ref, s.attemptId]);
    lookups.set(ref, 'PENDING');
    await age(s.eventId);
    await expireDueCheckouts(log, { gymId });
    expect((await one('SELECT status FROM payment_requests WHERE id = ?', [s.attemptId])).status).toBe('expired_24h');

    const { settlePaymentRequest } = await import('../api/payment-settlement');
    await settlePaymentRequest({
      orderId: s.order, status: 'completed', providerRef: ref, providerStatus: 'SUCCEEDED',
      paymentToken: null, sequenceId: null, cardLast4: null, cardBrand: null,
    } as any, { via: 'webhook', log });
    expect((await one('SELECT status FROM payment_requests WHERE id = ?', [s.attemptId])).status).toBe('completed');
    expect(await purchaseStatus(s.paid[0])).toBe('cancelled');
    expect((await eventStatus(s.eventId)).status).toBe('expired_24h');
  });
});

describe('the cleanup keeps the two clocks apart', () => {
  it('a ten-minute unopened link expires the attempt only; the checkout stays open until its 24 hours', async () => {
    const s = await standalone(1);
    await db.query('UPDATE payment_requests SET page_token_expires = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE id = ?', [s.attemptId]);
    await runBillingCleanup(log);
    expect((await one('SELECT status FROM payment_requests WHERE id = ?', [s.attemptId])).status).toBe('expired');
    expect(await purchaseStatus(s.paid[0])).toBe('pending_payment');
    const ev = await eventStatus(s.eventId);
    expect(ev.expired_at).toBeNull();
    expect(ev.status).not.toBe('expired_24h');
  });

  it('a staff cancellation stays cancelled, never expired_24h', async () => {
    const m = await member();
    const set = await sentSet(m.id);
    expect((await staff(request.post(`/product-sets/${set.setId}/cancel`)).send({})).status).toBeLessThan(300);
    await age(set.eventId);
    await expireDueCheckouts(log, { gymId });
    const ev = await eventStatus(set.eventId);
    expect(ev.status).toBe('cancelled');
    expect(ev.expired_at).toBeNull();
  });
});
