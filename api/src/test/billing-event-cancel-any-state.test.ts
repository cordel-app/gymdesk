// #4188: staff cancel a Billing Event in every state that is not already
// cancelled — paid and waived included — and a payment the provider is still
// processing never blocks it. The cancellation is administrative only: the
// provider is not called, an in-flight attempt stays pending so its webhook still
// settles it (recording the outcome while the event stays cancelled), a paid
// event's collected payment is kept and nothing is refunded.
// Integration; the payment provider is a stub that records every call.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const provider = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock('../payments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../payments')>();
  const record = (name: string) => async () => { provider.calls.push(name); throw new Error(`${name} must not be called`); };
  return {
    ...actual,
    getPaymentProvider: () => ({
      executeRecurring: record('executeRecurring'),
      refundPayment: record('refundPayment'),
      getPaymentStatus: record('getPaymentStatus'),
      createPaymentRequest: record('createPaymentRequest'),
    }),
  };
});

import { settlePaymentRequest } from '../api/payment-settlement';

let gymId: string;
const log = { info: () => {}, warn: () => {}, error: () => {} } as any;

beforeAll(async () => {
  gymId = await createTestGym('BE cancel any state');
  await createTestMembership(gymId, 'admin');
});
afterEach(() => { provider.calls = []; });
afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

async function event(type: string) {
  const m = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Cancel Any', `bcas-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`]);
  const s = await db.query(
    `INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, 'active', CURDATE())`,
    [gymId, m.insertId]);
  const e = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, billing_date)
     VALUES (?, ?, ?, 'system', '30.00', ?, CURDATE())`,
    [gymId, m.insertId, type, s.insertId]);
  return { memberId: Number(m.insertId), eventId: Number(e.insertId) };
}

async function attempt(eventId: number, memberId: number, opts: {
  status: string; providerRef?: string | null; providerStatus?: string | null; method?: string; pageToken?: string | null;
}) {
  const orderId = `bcas-${Math.random().toString(36).slice(2)}`;
  const r = await db.query(
    `INSERT INTO payment_requests
       (gym_id, member_id, amount, currency, billing_event_id, status, provider, provider_order, provider_ref,
        provider_status, page_token, source, attempt, method, created_at)
     VALUES (?, ?, '30.00', 'EUR', ?, ?, 'monei', ?, ?, ?, ?, 'customer', 1, ?, UTC_TIMESTAMP())`,
    [gymId, memberId, eventId, opts.status, orderId, opts.providerRef ?? null, opts.providerStatus ?? null,
      opts.pageToken ?? null, opts.method ?? 'provider']);
  return { orderId, requestId: Number(r.insertId) };
}

const cancel = (id: number) => request.post(`/payments/billing-events/${id}/cancel`)
  .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send({});
const detail = async (id: number) => (await request.get(`/payments/billing-events/${id}`)
  .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)).body;
const requestRow = async (id: number) => (await db.query<any>(
  'SELECT status, provider_ref, provider_status, page_token FROM payment_requests WHERE id = ?', [id])).rows[0];
const refundCount = async (eventId: number) => Number((await db.query<{ n: number }>(
  `SELECT COUNT(*) AS n FROM payment_requests r JOIN payment_requests o ON o.id = r.refund_of_payment_request_id
    WHERE o.billing_event_id = ? AND r.transaction_type = 'refund'`, [eventId])).rows[0].n);

function payload(orderId: string, status: 'completed' | 'failed', providerStatus: string) {
  return { orderId, status, providerStatus, providerRef: `pay_${orderId}`,
    paymentToken: null, sequenceId: null, cardLast4: null, cardBrand: null };
}

describe('a payment being processed does not block the cancellation', () => {
  it('cancels at once, leaves the in-flight attempt to the provider and calls nothing', async () => {
    const { eventId, memberId } = await event('payment_recorded');
    const inFlight = await attempt(eventId, memberId, { status: 'pending', providerRef: 'pay_x', providerStatus: 'PENDING_PROCESSING', pageToken: 'tok-a' });
    const unsubmitted = await attempt(eventId, memberId, { status: 'pending', pageToken: 'tok-b' });
    expect(await detail(eventId)).toMatchObject({ status: 'pending', can_cancel: true });

    const res = await cancel(eventId);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ previous_status: 'pending', new_status: 'cancelled', expired_attempts: 1 });
    expect(provider.calls).toEqual([]);

    expect(await requestRow(inFlight.requestId)).toMatchObject({ status: 'pending', provider_ref: 'pay_x', provider_status: 'PENDING_PROCESSING', page_token: null });
    expect(await requestRow(unsubmitted.requestId)).toMatchObject({ status: 'expired', page_token: null });
    expect(await detail(eventId)).toMatchObject({ status: 'cancelled', can_cancel: false });
  });

  it('a later successful webhook records the payment and the event stays cancelled', async () => {
    const { eventId, memberId } = await event('payment_recorded');
    const a = await attempt(eventId, memberId, { status: 'pending', providerRef: 'pay_y' });
    expect((await cancel(eventId)).status).toBe(200);

    expect(await settlePaymentRequest(payload(a.orderId, 'completed', 'SUCCEEDED'), { via: 'webhook', log }))
      .toEqual({ kind: 'settled', status: 'completed' });
    expect(await detail(eventId)).toMatchObject({ status: 'cancelled', payment_status: 'SUCCEEDED', normalized_payment_status: 'completed', can_refund: true });

    // Repeated and out-of-order deliveries change nothing.
    expect((await settlePaymentRequest(payload(a.orderId, 'completed', 'SUCCEEDED'), { via: 'webhook', log })).kind).toBe('already_processed');
    expect((await settlePaymentRequest(payload(a.orderId, 'failed', 'FAILED'), { via: 'webhook', log })).kind).toBe('already_processed');
    expect(await detail(eventId)).toMatchObject({ status: 'cancelled', payment_status: 'SUCCEEDED' });
    expect(await refundCount(eventId)).toBe(0);
  });

  it('a later failed webhook records the failure and the event stays cancelled', async () => {
    const { eventId, memberId } = await event('payment_recorded');
    const a = await attempt(eventId, memberId, { status: 'pending', providerRef: 'pay_z' });
    expect((await cancel(eventId)).status).toBe(200);

    await settlePaymentRequest(payload(a.orderId, 'failed', 'FAILED'), { via: 'webhook', log });
    expect(await requestRow(a.requestId)).toMatchObject({ status: 'failed', provider_status: 'FAILED' });
    expect(await detail(eventId)).toMatchObject({ status: 'cancelled', normalized_payment_status: 'failed' });
  });
});

describe('a paid or waived event can be cancelled administratively', () => {
  it('a paid event is cancelled, keeps its completed payment and is not refunded', async () => {
    const { eventId, memberId } = await event('recurring_payment');
    const a = await attempt(eventId, memberId, { status: 'completed', providerRef: 'pay_paid', providerStatus: 'SUCCEEDED' });
    expect(await detail(eventId)).toMatchObject({ status: 'paid', can_cancel: true });

    const res = await cancel(eventId);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ previous_status: 'paid', new_status: 'cancelled', expired_attempts: 0 });
    expect(provider.calls).toEqual([]);
    expect(await requestRow(a.requestId)).toMatchObject({ status: 'completed', provider_ref: 'pay_paid', provider_status: 'SUCCEEDED' });
    expect(await refundCount(eventId)).toBe(0);
    expect(await detail(eventId)).toMatchObject({ status: 'cancelled', can_cancel: false, can_refund: true });
  });

  it('a waived event is cancelled', async () => {
    const { eventId, memberId } = await event('waived_billing');
    await attempt(eventId, memberId, { status: 'completed', method: 'waive' });
    expect(await detail(eventId)).toMatchObject({ status: 'waived', can_cancel: true });
    expect((await cancel(eventId)).status).toBe(200);
    expect((await detail(eventId)).status).toBe('cancelled');
  });

  it('a second cancellation is refused', async () => {
    const { eventId, memberId } = await event('recurring_payment');
    await attempt(eventId, memberId, { status: 'completed', providerRef: 'pay_twice', providerStatus: 'SUCCEEDED' });
    expect((await cancel(eventId)).status).toBe(200);
    expect((await cancel(eventId)).status).toBe(409);
  });

  it('another gym cannot cancel it', async () => {
    const { eventId } = await event('charge_created');
    const otherGym = await createTestGym('BE cancel any state other');
    await createTestMembership(otherGym, 'admin');
    const res = await request.post(`/payments/billing-events/${eventId}/cancel`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', otherGym).send({});
    expect(res.status).toBe(404);
    expect((await detail(eventId)).status).not.toBe('cancelled');
  });
});
