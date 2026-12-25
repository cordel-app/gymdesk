// #640: Billing Event Details, Retry Payment and Manual payment.
//
// Integration tests — the provider is the only thing mocked, so the whole
// Express + MySQL path (guards, transaction rows, membership pause, schedule
// advance) is exercised for real.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { settlePaymentRequest } from '../api/payment-settlement';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request, ensureTestProductSet, legacyAssignmentQuery, legacyChildQuery } from './helpers';
import { encryptStoredCardOf, makeStoredCardUnreadable, withPaymentTokensKey } from './paymentTokenFixture';

// Mutable so each test picks the provider outcome it needs.
let executeRecurring = vi.fn();

vi.mock('../payments', () => ({
  getPaymentProvider: () => ({
    executeRecurring: (...args: unknown[]) => executeRecurring(...args),
  }),
}));

let gymId: string;
let otherGymId: string;

beforeAll(async () => {
  gymId = await createTestGym('BE Actions Gym');
  otherGymId = await createTestGym('BE Actions Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
});

beforeEach(() => {
  executeRecurring = vi.fn().mockResolvedValue({
    success: true, providerRef: 'pay_ok', errorCode: null, errorMessage: null,
  });
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

// ── Fixtures ──────────────────────────────────────────────────────────────────

const today = () => new Date().toISOString().slice(0, 10);

async function chargeTypeId(): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    "SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1",
  );
  return rows[0].id;
}

async function createMember(gym: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'Actions Member', ?)`,
    [gym, `be-actions-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`],
  );
  return insertId;
}

async function createPlanWithPolicy(gym: string): Promise<number> {
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status)
     VALUES (?, ?, 'active', 'staff_only')`,
    [gym, `BE-Actions-Plan-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`],
  );
  await db.query(
    `INSERT INTO billing_policies
       (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`,
    [gym, planId],
  );
  return planId;
}

interface Fixture {
  memberId: number;
  membershipId: number;
  billingEventId: number;
}

/**
 * A membership that is due today and whose last charge was rejected — the
 * exact state the two payment actions exist for.
 */
async function createFailedEvent(
  gym: string,
  opts: { withPaymentMethod?: boolean; eventType?: string; withTransaction?: boolean } = {},
): Promise<Fixture> {
  const { withPaymentMethod = true, eventType = 'failed_billing', withTransaction = true } = opts;
  const memberId = await createMember(gym);
  const planId = await createPlanWithPolicy(gym);
  const ct = await chargeTypeId();

  const { insertId: membershipId } = await legacyAssignmentQuery(
    `INSERT INTO user_memberships
       (gym_id, member_id, membership_plan_id, status, starts_at, base_price)
     VALUES (?, ?, ?, 'active', '2000-01-01', '40.00')`,
    [gym, memberId, planId],
  );
  await legacyChildQuery(
    `INSERT INTO user_membership_members (gym_id, user_membership_id, member_id, is_owner)
     VALUES (?, ?, ?, 1)`,
    [gym, membershipId, memberId],
  );

  if (withPaymentMethod) {
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id)
       VALUES (?, ?, 'monei', 'tok_test', 'seq_test')`,
      [gym, memberId],
    );
  }

  const { insertId: billingEventId } = await db.query(
    `INSERT INTO billing_events
       (gym_id, product_set_id, member_id, event_type, amount, charge_type_id, source, actor_user_id, notes, billing_date)
     VALUES (?, ?, ?, ?, '40.00', ?, 'system', NULL, 'E999: card declined', ?)`,
    [gym, await ensureTestProductSet(gym, memberId, membershipId), memberId, eventType, ct, today()],
  );

  if (withTransaction) {
    await db.query(
      `INSERT INTO payment_requests
         (gym_id, anchor_plan_snapshot_id, member_id, amount, currency, charge_type_id,
          billing_event_id, status, provider, provider_order, source, created_at,
          failure_code, failure_message)
       VALUES (?, ?, ?, '40.00', 'EUR', ?, ?, 'failed', 'monei', UUID(), 'billing_run',
               UTC_TIMESTAMP(), 'E999', 'card declined')`,
      [gym, membershipId, memberId, ct, billingEventId],
    );
  }

  return { memberId, membershipId, billingEventId };
}

function asAdmin(gym: string) {
  return { auth: TEST_AUTH_HEADER, gym };
}

async function transactionsOf(billingEventId: number) {
  const { rows } = await db.query<any>(
    'SELECT * FROM payment_requests WHERE billing_event_id = ? ORDER BY id ASC',
    [billingEventId],
  );
  return rows;
}

// ── GET /payments/billing-events/:id ─────────────────────────────────────────

describe('GET /payments/billing-events/:id', () => {
  it('returns 401 without auth', async () => {
    const f = await createFailedEvent(gymId);
    const res = await request.get(`/payments/billing-events/${f.billingEventId}`).set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it('returns 404 for an event belonging to another gym (tenant isolation)', async () => {
    const f = await createFailedEvent(gymId);
    const res = await request
      .get(`/payments/billing-events/${f.billingEventId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', otherGymId);
    expect(res.status).toBe(404);
  });

  it('returns the full details shape with the failure reason and action flags', async () => {
    const f = await createFailedEvent(gymId);
    const res = await request
      .get(`/payments/billing-events/${f.billingEventId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);

    expect(res.status).toBe(200);
    expect(res.body.id).toBe(f.billingEventId);
    expect(res.body.member_id).toBe(f.memberId);
    expect(res.body.user_membership_id).toBe(f.membershipId);
    expect(res.body.currency).toBe('EUR');
    expect(res.body.status).toBe('failed');
    expect(res.body.charge_type_code).toBe('membership_fee');
    expect(res.body.next_payment_date).toBe(today());
    // The transaction-level reason wins over the ledger row's notes.
    expect(res.body.failure_reason).toBe('E999: card declined');
    expect(res.body.can_retry).toBe(true);
    expect(res.body.can_record_manual_payment).toBe(true);
    // Nothing has touched it yet.
    expect(res.body.modified_at).toBeNull();
    expect(res.body.modified_by).toBeNull();
  });

  it('reports a settled event as paid and withdraws both actions', async () => {
    const f = await createFailedEvent(gymId);
    await request
      .post(`/payments/billing-events/${f.billingEventId}/manual-payment`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({});

    const res = await request
      .get(`/payments/billing-events/${f.billingEventId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.body.status).toBe('paid');
    expect(res.body.can_retry).toBe(false);
    expect(res.body.can_record_manual_payment).toBe(false);
  });
});

// ── POST /payments/billing-events/:id/retry ──────────────────────────────────

describe('POST /payments/billing-events/:id/retry', () => {
  it('returns 401 without auth', async () => {
    const f = await createFailedEvent(gymId);
    const res = await request.post(`/payments/billing-events/${f.billingEventId}/retry`).set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it('returns 403 for a read-only PAYMENTS role', async () => {
    const roGymId = await createTestGym('BE Actions RO Gym');
    await createTestMembership(roGymId, 'accountant');
    const f = await createFailedEvent(roGymId);
    const res = await request
      .post(`/payments/billing-events/${f.billingEventId}/retry`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', roGymId);
    expect(res.status).toBe(403);
  });

  it('returns 404 for an event belonging to another gym', async () => {
    const f = await createFailedEvent(gymId);
    const res = await request
      .post(`/payments/billing-events/${f.billingEventId}/retry`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', otherGymId);
    expect(res.status).toBe(404);
  });

  it('#3727: a retry sends the Billing Event name as the provider description', async () => {
    const f = await createFailedEvent(gymId);
    const name = `BE Actions · March · 3 Services ${f.billingEventId}`;
    await db.query('UPDATE billing_events SET name = ? WHERE id = ?', [name, f.billingEventId]);
    const res = await request
      .post(`/payments/billing-events/${f.billingEventId}/retry`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(executeRecurring).toHaveBeenCalledWith(expect.objectContaining({ description: name }));
  });

  it('returns 400 when the member has no stored payment method', async () => {
    const f = await createFailedEvent(gymId, { withPaymentMethod: false });
    const res = await request
      .post(`/payments/billing-events/${f.billingEventId}/retry`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/payment method/i);
    expect(executeRecurring).not.toHaveBeenCalled();
  });

  it('returns 400 for an event that is not in a failed state', async () => {
    const f = await createFailedEvent(gymId, { eventType: 'recurring_payment', withTransaction: false });
    const res = await request
      .post(`/payments/billing-events/${f.billingEventId}/retry`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(400);
  });

  it('returns 409 for an event that has already been settled', async () => {
    const f = await createFailedEvent(gymId);
    await request
      .post(`/payments/billing-events/${f.billingEventId}/retry`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);

    const res = await request
      .post(`/payments/billing-events/${f.billingEventId}/retry`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(409);
  });
});

// A second charge is made only after the provider definitively refused the first one.

describe('Retry never charges twice for one obligation', () => {
  const retry = (id: number) => request.post(`/payments/billing-events/${id}/retry`)
    .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
  const planStatus = async (membershipId: number) => (await db.query<any>(
    'SELECT assignment_status FROM plan_snapshots WHERE id = ?', [membershipId])).rows[0].assignment_status;
  const answer = (success: boolean, providerStatus: string | null, extra: object = {}) =>
    ({ success, providerRef: `pay_${Math.random().toString(36).slice(2, 8)}`, providerStatus, errorCode: null, errorMessage: null, ...extra });
  const settle = async (attempt: any, status: 'completed' | 'failed', providerStatus: string) => settlePaymentRequest(
    { orderId: attempt.provider_order, providerRef: attempt.provider_ref ?? 'pay_late', status, providerStatus } as any,
    { via: 'webhook', log: { info() {}, warn() {}, error() {} } } as any);

  it.each(['PENDING', 'AUTHORIZED', 'SOMETHING_NEW'])(
    'leaves a charge the provider answers %s pending, without a second one', async (providerStatus) => {
      executeRecurring = vi.fn().mockImplementation(async () => answer(false, providerStatus));
      const f = await createFailedEvent(gymId);

      const res = await retry(f.billingEventId);
      expect(res.status).toBe(200);
      expect(res.body.new_status).toBe('pending');
      expect(res.body.membership_paused).toBe(false);
      expect(executeRecurring).toHaveBeenCalledTimes(1);
      const [, attempt, ...more] = await transactionsOf(f.billingEventId);
      expect(more).toHaveLength(0);
      expect(attempt).toMatchObject({ status: 'pending', provider_status: providerStatus, source: 'retry' });
      expect(await planStatus(f.membershipId)).toBe('active');
    });

  it('leaves a call that never answered pending, since it may have collected the money', async () => {
    executeRecurring = vi.fn().mockRejectedValue(new Error('connection reset'));
    const f = await createFailedEvent(gymId);

    const res = await retry(f.billingEventId);
    expect(res.status).toBe(200);
    expect(res.body.new_status).toBe('pending');
    expect(executeRecurring).toHaveBeenCalledTimes(1);
    const [, attempt] = await transactionsOf(f.billingEventId);
    expect(attempt.status).toBe('pending');
    expect(attempt.failure_message).toMatch(/connection reset/);
    expect(await planStatus(f.membershipId)).toBe('active');
  });

  it('refuses another retry while one is unresolved, and the late confirmation settles the event', async () => {
    executeRecurring = vi.fn().mockImplementation(async () => answer(false, 'PENDING'));
    const f = await createFailedEvent(gymId);
    await retry(f.billingEventId);

    const again = await retry(f.billingEventId);
    expect(again.status).toBeGreaterThanOrEqual(400);
    expect(again.status).toBeLessThan(500);
    expect(executeRecurring).toHaveBeenCalledTimes(1);

    const [, attempt] = await transactionsOf(f.billingEventId);
    await settle(attempt, 'completed', 'SUCCEEDED');
    const { rows } = await db.query<any>('SELECT status FROM billing_events WHERE id = ?', [f.billingEventId]);
    expect(rows[0].status).toBe('paid');
  });

  it('charges once when two staff members retry at the same time', async () => {
    executeRecurring = vi.fn().mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 200));
      return answer(true, 'SUCCEEDED');
    });
    const f = await createFailedEvent(gymId);

    const results = await Promise.all([retry(f.billingEventId), retry(f.billingEventId)]);
    expect(executeRecurring).toHaveBeenCalledTimes(1);
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect((await transactionsOf(f.billingEventId)).filter((r: any) => r.status === 'completed')).toHaveLength(1);
  });

  it('keeps the webhook\'s answer when it arrives before the provider call returns', async () => {
    const f = await createFailedEvent(gymId);
    executeRecurring = vi.fn().mockImplementation(async () => {
      const rows = await transactionsOf(f.billingEventId);
      await settle(rows[rows.length - 1], 'completed', 'SUCCEEDED');
      return answer(false, 'PENDING');
    });

    const res = await retry(f.billingEventId);
    expect(res.body.new_status).toBe('paid');
    expect(executeRecurring).toHaveBeenCalledTimes(1);
    const [, attempt] = await transactionsOf(f.billingEventId);
    expect(attempt).toMatchObject({ status: 'completed', provider_status: 'SUCCEEDED' });
  });

  it('tries a second time after a refusal, and records both attempts', async () => {
    executeRecurring = vi.fn()
      .mockResolvedValueOnce(answer(false, 'FAILED', { errorCode: 'E1', errorMessage: 'declined' }))
      .mockResolvedValueOnce(answer(true, 'SUCCEEDED'));
    const f = await createFailedEvent(gymId);

    const res = await retry(f.billingEventId);
    expect(res.body.new_status).toBe('paid');
    expect(res.body.attempts.map((a: any) => a.status)).toEqual(['failed', 'completed']);
    const rows = (await transactionsOf(f.billingEventId)).slice(1);
    expect(rows.map((r: any) => r.status)).toEqual(['failed', 'completed']);
    expect(rows[1].attempt).toBe(rows[0].attempt + 1);
    expect(await planStatus(f.membershipId)).toBe('active');
  });

  it('pauses the plan after two refusals, but not when the second one is unresolved', async () => {
    executeRecurring = vi.fn().mockImplementation(async () => answer(false, 'FAILED'));
    const refused = await createFailedEvent(gymId);
    const both = await retry(refused.billingEventId);
    expect(both.body).toMatchObject({ new_status: 'failed', membership_paused: true });
    expect(await planStatus(refused.membershipId)).toBe('paused');

    executeRecurring = vi.fn().mockResolvedValueOnce(answer(false, 'FAILED')).mockResolvedValueOnce(answer(false, 'PENDING'));
    const open = await createFailedEvent(gymId);
    const half = await retry(open.billingEventId);
    expect(half.body).toMatchObject({ new_status: 'pending', membership_paused: false });
    expect(await planStatus(open.membershipId)).toBe('active');
  });
});

// ── POST /payments/billing-events/:id/manual-payment ─────────────────────────

describe('POST /payments/billing-events/:id/manual-payment', () => {
  it('returns 401 without auth', async () => {
    const f = await createFailedEvent(gymId);
    const res = await request
      .post(`/payments/billing-events/${f.billingEventId}/manual-payment`)
      .set('x-gym-id', gymId)
      .send({});
    expect(res.status).toBe(401);
  });

  it('returns 403 for a read-only PAYMENTS role', async () => {
    const roGymId = await createTestGym('BE Manual RO Gym');
    await createTestMembership(roGymId, 'accountant');
    const f = await createFailedEvent(roGymId);
    const res = await request
      .post(`/payments/billing-events/${f.billingEventId}/manual-payment`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', roGymId)
      .send({});
    expect(res.status).toBe(403);
  });

  it('returns 404 for an event belonging to another gym', async () => {
    const f = await createFailedEvent(gymId);
    const res = await request
      .post(`/payments/billing-events/${f.billingEventId}/manual-payment`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', otherGymId)
      .send({});
    expect(res.status).toBe(404);
  });
  it('stamps Modified At / Modified By on the billing event', async () => {
    const f = await createFailedEvent(gymId);
    await request
      .post(`/payments/billing-events/${f.billingEventId}/manual-payment`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({});

    const { rows } = await db.query<any>(
      'SELECT modified_at, modified_by FROM billing_events WHERE id = ?', [f.billingEventId],
    );
    expect(rows[0].modified_at).not.toBeNull();
    expect(rows[0].modified_by).toBe('Test User');
  });

  it('accepts an explicit amount and rejects a non-positive one', async () => {
    const f = await createFailedEvent(gymId);
    const bad = await request
      .post(`/payments/billing-events/${f.billingEventId}/manual-payment`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ amount: '0' });
    expect(bad.status).toBe(400);

    const ok = await request
      .post(`/payments/billing-events/${f.billingEventId}/manual-payment`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ amount: '25.50' });
    expect(ok.status).toBe(201);
    expect(ok.body.amount).toBe('25.50');
  });

  it('returns 409 on a second manual payment for the same event', async () => {
    const f = await createFailedEvent(gymId);
    await request
      .post(`/payments/billing-events/${f.billingEventId}/manual-payment`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({});

    const res = await request
      .post(`/payments/billing-events/${f.billingEventId}/manual-payment`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({});
    expect(res.status).toBe(409);
  });

  it('works for a failed event that never produced a transaction', async () => {
    // e.g. the nightly run's "no payment method" branch — no payment_requests
    // row exists, so the status comes from the event type alone.
    const f = await createFailedEvent(gymId, { withPaymentMethod: false, withTransaction: false });
    const res = await request
      .post(`/payments/billing-events/${f.billingEventId}/manual-payment`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({});
    expect(res.status).toBe(201);
    expect(res.body.new_status).toBe('paid');
  });
});

// ── Derived status on the list + the member's payment status ─────────────────

describe('payment actions and the derived statuses', () => {
  it('flips the list row to paid and offers no further action', async () => {
    const f = await createFailedEvent(gymId);

    const before = await request
      .get(`/payments/billing-events?member_id=${f.memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    const beforeRow = before.body.items.find((i: any) => i.id === f.billingEventId);
    expect(beforeRow.status).toBe('failed');
    expect(beforeRow.payment_actions_available).toBe(true);

    await request
      .post(`/payments/billing-events/${f.billingEventId}/manual-payment`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({});

    const after = await request
      .get(`/payments/billing-events?member_id=${f.memberId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    const afterRow = after.body.items.find((i: any) => i.id === f.billingEventId);
    expect(afterRow.status).toBe('paid');
    expect(afterRow.payment_actions_available).toBe(false);
  });

  it('moves the payment status of every member covered by the plan', async () => {
    // A two-person / family Membership bills once, against its owner. The
    // covered member must follow that transaction, not only their own.
    const f = await createFailedEvent(gymId);
    const partnerId = await createMember(gymId);
    await legacyChildQuery(
      `INSERT INTO user_membership_members (gym_id, user_membership_id, member_id, is_owner)
       VALUES (?, ?, ?, 0)`,
      [gymId, f.membershipId, partnerId],
    );

    const failed = await request
      .get('/members?payment_status=failed')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(failed.body.map((m: any) => m.id)).toContain(partnerId);

    await request
      .post(`/payments/billing-events/${f.billingEventId}/manual-payment`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({});

    const completed = await request
      .get('/members?payment_status=completed')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(completed.body.map((m: any) => m.id)).toContain(partnerId);
  });
});

describe('retry with an encrypted stored token (#4688)', () => {
  withPaymentTokensKey();
  const retry = (id: number) => request.post(`/payments/billing-events/${id}/retry`)
    .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

  it('sends MONEI the original token', async () => {
    const f = await createFailedEvent(gymId);
    await encryptStoredCardOf(f.memberId);
    const res = await retry(f.billingEventId);
    expect(res.status).toBe(200);
    expect(executeRecurring.mock.calls.map((c) => c[0].paymentToken)).toEqual(['tok_test']);
  });

  it('attempts nothing when it cannot be decrypted, so the plan is not paused', async () => {
    const f = await createFailedEvent(gymId);
    await makeStoredCardUnreadable(f.memberId);
    const before = await transactionsOf(f.billingEventId);
    const res = await retry(f.billingEventId);
    expect(res.status).toBe(503);
    expect(executeRecurring).not.toHaveBeenCalled();
    expect(await transactionsOf(f.billingEventId)).toEqual(before);
  });
});
