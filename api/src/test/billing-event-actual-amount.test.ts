// #4221: the Billing Events list's Actual Amount — completed payments less
// completed refunds, waivers and unsuccessful attempts excluded, never the
// event's own Amount. Integration: real Express + MySQL, nothing mocked.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request, ensureTestProductSet,
} from './helpers';

let gymId: string;
let ctId: number;

beforeAll(async () => {
  gymId = await createTestGym('BE Actual Amount Gym');
  await createTestMembership(gymId, 'admin');
  const { rows } = await db.query<{ id: number }>("SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1");
  ctId = rows[0].id;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

type Attempt = { status: string; method?: string; amount: string; refunds?: { status: string; amount: string }[] };

/** One member with one 100.00 Billing Event carrying the given attempts (oldest first) and their refunds. */
async function eventWith(attempts: Attempt[], amount = '100.00') {
  const { insertId: memberId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Actual Member', `actual-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`]);
  const psId = await ensureTestProductSet(gymId, memberId);
  const { insertId: billingEventId } = await db.query(
    `INSERT INTO billing_events (gym_id, product_set_id, member_id, event_type, amount, charge_type_id, source, attempt_count)
     VALUES (?, ?, ?, 'payment_recorded', ?, ?, 'system', ?)`,
    [gymId, psId, memberId, amount, ctId, attempts.length]);
  let i = 0;
  for (const a of attempts) {
    i += 1;
    const method = a.method ?? 'cash';
    const { insertId: attemptId } = await db.query(
      `INSERT INTO payment_requests
         (gym_id, member_id, amount, currency, charge_type_id, billing_event_id, status, provider, provider_order,
          source, attempt, method, created_at, completed_at)
       VALUES (?, ?, ?, 'EUR', ?, ?, ?, 'manual', UUID(), 'manual', ?, ?, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND), ?)`,
      [gymId, memberId, a.amount, ctId, billingEventId, a.status, i, method, i - 100,
        a.status === 'completed' ? new Date() : null]);
    for (const r of a.refunds ?? []) {
      await db.query(
        `INSERT INTO payment_requests
           (gym_id, member_id, amount, currency, charge_type_id, billing_event_id, status, provider, provider_order,
            source, attempt, method, transaction_type, refund_of_payment_request_id, completed_at)
         VALUES (?, ?, ?, 'EUR', ?, NULL, ?, 'manual', UUID(), 'manual', 1, 'cash', 'refund', ?, ?)`,
        [gymId, memberId, r.amount, ctId, r.status, attemptId, r.status === 'completed' ? new Date() : null]);
    }
  }
  return { memberId, billingEventId };
}

async function row(e: { memberId: number; billingEventId: number }) {
  const res = await request.get(`/payments/billing-events?member_id=${e.memberId}`)
    .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
  expect(res.status).toBe(200);
  return res.body.items.find((r: any) => r.id === e.billingEventId);
}

describe('Billing Events list — Actual Amount', () => {
  it('is 0.00 for an event with no successful collection, and Amount stays the intended amount', async () => {
    const none = await row(await eventWith([]));
    expect(none).toMatchObject({ amount: '100.00', actual_amount: '0.00' });
    const unsuccessful = await row(await eventWith([
      { status: 'failed', amount: '100.00' }, { status: 'expired', amount: '100.00' }, { status: 'pending', amount: '100.00' },
    ]));
    expect(unsuccessful).toMatchObject({ amount: '100.00', actual_amount: '0.00' });
  });

  it('counts a payment collected after failed retries once', async () => {
    const r = await row(await eventWith([
      { status: 'failed', method: 'provider', amount: '100.00' },
      { status: 'failed', method: 'provider', amount: '100.00' },
      { status: 'completed', method: 'provider', amount: '100.00' },
    ]));
    expect(r.actual_amount).toBe('100.00');
  });

  it('sums several successful partial payments', async () => {
    const r = await row(await eventWith([
      { status: 'completed', amount: '30.00' }, { status: 'failed', amount: '70.00' }, { status: 'completed', amount: '25.50' },
    ]));
    expect(r.actual_amount).toBe('55.50');
  });

  it('is 0.00 for a waived event', async () => {
    const r = await row(await eventWith([{ status: 'completed', method: 'waive', amount: '0.00' }]));
    expect(r.actual_amount).toBe('0.00');
  });

  it('subtracts completed refunds only', async () => {
    const r = await row(await eventWith([{
      status: 'completed', amount: '100.00',
      refunds: [{ status: 'completed', amount: '15.00' }, { status: 'pending', amount: '5.00' }, { status: 'failed', amount: '10.00' }],
    }]));
    expect(r).toMatchObject({ amount: '100.00', actual_amount: '85.00' });
  });

  it('is 0.00 once fully refunded', async () => {
    const r = await row(await eventWith([{
      status: 'completed', amount: '100.00',
      refunds: [{ status: 'completed', amount: '60.00' }, { status: 'completed', amount: '40.00' }],
    }]));
    expect(r.actual_amount).toBe('0.00');
  });

  it('sorts by Actual Amount', async () => {
    const low = await eventWith([{ status: 'completed', amount: '10.00' }]);
    const high = await eventWith([{ status: 'completed', amount: '90.00' }]);
    const res = await request.get('/payments/billing-events?sort=actual_amount&order=desc&limit=200')
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const ids = res.body.items.map((r: any) => r.id);
    expect(ids.indexOf(high.billingEventId)).toBeLessThan(ids.indexOf(low.billingEventId));
  });
});
