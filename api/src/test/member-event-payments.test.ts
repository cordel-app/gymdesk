// #3498 stage 2 — a Billing Event staff sent to the Members App with Pay now is
// actionable there: the member reads it with its lines, pays it through a link on
// the same event and cancels the request without cancelling the obligation.
// Integration — only the call that would reach the provider is mocked.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const createPaymentRequest = vi.fn();
const getPaymentStatus = vi.fn();
vi.mock('../payments', () => ({
  getPaymentProvider: () => ({ createPaymentRequest, getPaymentStatus, executeRecurring: vi.fn() }),
}));

import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request,
  ensureTestProductSet, legacyAssignmentQuery, legacyChildQuery,
} from './helpers';
import { onScheduleSql } from '../domain/billingEventPersistedStatus';

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const h = (gym = gymId) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gym });
const as = (sub: string) => vi.mocked(verifyToken).mockResolvedValue({ sub } as any);

beforeAll(async () => {
  gymId = await createTestGym('Event Payments Gym');
  otherGymId = await createTestGym('Event Payments Other');
  await createTestMembership(gymId, 'admin');
});

beforeEach(() => {
  createPaymentRequest.mockReset();
  getPaymentStatus.mockReset();
  createPaymentRequest.mockImplementation(async () => ({ providerOrderId: `prov-${uniq()}` }));
  staff();
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

async function memberWithEvent(kind: 'failed' | 'scheduled') {
  const clerk = `evp-${uniq()}`;
  await createTestMembership(gymId, 'member', clerk);
  const { insertId: memberId } = await db.query(
    'INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'Event Payer', `${clerk}@t.com`, clerk]);
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status) VALUES (?, ?, 'active', 'staff_only')`,
    [gymId, `EVP-${uniq()}`]);
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  const { insertId: membershipId } = await legacyAssignmentQuery(
    `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, status, starts_at, base_price)
     VALUES (?, ?, ?, 'active', '2000-01-01', '40.00')`, [gymId, memberId, planId]);
  await legacyChildQuery(
    `INSERT INTO user_membership_members (gym_id, user_membership_id, member_id, is_owner) VALUES (?, ?, ?, 1)`,
    [gymId, membershipId, memberId]);
  const setId = await ensureTestProductSet(gymId, memberId, membershipId);
  const { rows: ct } = await db.query<{ id: number }>("SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1");
  const { insertId: eventId } = await db.query(
    `INSERT INTO billing_events
       (gym_id, product_set_id, member_id, event_type, amount, charge_type_id, source, billing_date)
     VALUES (?, ?, ?, ?, '40.00', ?, 'system', CURRENT_DATE())`,
    [gymId, setId, memberId, kind === 'failed' ? 'failed_billing' : 'charge_created', ct[0].id]);
  if (kind === 'failed') {
    await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, amount, currency, charge_type_id, billing_event_id, status,
         provider, provider_order, source, method, created_at)
       VALUES (?, ?, '40.00', 'EUR', ?, ?, 'failed', 'monei', UUID(), 'billing_run', 'provider', UTC_TIMESTAMP() - INTERVAL 1 DAY)`,
      [gymId, memberId, ct[0].id, eventId]);
  }
  await db.query(
    `INSERT INTO billing_event_lines (gym_id, billing_event_id, kind, item_name, quantity, amount)
     VALUES (?, ?, 'membership_fee', 'Gold Plan', 1, 30), (?, ?, 'product', 'Locker Rental', 1, 10)`,
    [gymId, eventId, gymId, eventId]);
  return { clerk, memberId: Number(memberId), eventId: Number(eventId) };
}

const staff = () => as(TEST_USER_ID);
const staffPayNow = (eventId: number) => staff() &&
  request.post(`/payments/billing-events/${eventId}/pay-now`).set(h()).send({ method: 'members_app' });
const requestsOf = async (eventId: number) =>
  (await db.query<any>('SELECT id, status, source, consent_given_at FROM payment_requests WHERE billing_event_id = ? ORDER BY id', [eventId])).rows;
const eventRow = async (eventId: number) =>
  (await db.query<any>(`SELECT cancelled_at, ${onScheduleSql('billing_events')} AS on_schedule, event_type FROM billing_events WHERE id = ?`, [eventId])).rows[0];

describe('GET /me/event-payments', () => {
  it('lists an event staff sent with Pay now, with its amount and persisted lines', async () => {
    const f = await memberWithEvent('failed');
    as(f.clerk);
    expect((await request.get('/me/event-payments').set(h())).body).toEqual([]);

    staff();
    expect((await staffPayNow(f.eventId)).status).toBe(201);

    as(f.clerk);
    const res = await request.get('/me/event-payments').set(h());
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(res.body[0]).toMatchObject({ billing_event_id: f.eventId, amount: 40, currency: 'EUR' });
    expect(res.body[0].lines).toEqual([
      expect.objectContaining({ kind: 'membership_fee', item_name: 'Gold Plan', amount: 30 }),
      expect.objectContaining({ kind: 'product', item_name: 'Locker Rental', amount: 10 }),
    ]);

    // The fee-shaped prompt is told this request is the event card's.
    const reqs = await request.get('/me/payment-requests').set(h());
    const pending = (reqs.body as any[]).find((r) => r.status === 'pending');
    expect(Number(pending.event_payment)).toBe(1);
    expect(pending.billing_event_id).toBe(f.eventId);
  });

  it('shows nothing to another member, and nothing in another gym', async () => {
    const f = await memberWithEvent('failed');
    expect((await staffPayNow(f.eventId)).status).toBe(201);
    const other = await memberWithEvent('failed');
    as(other.clerk);
    expect((await request.get('/me/event-payments').set(h())).body).toEqual([]);
    expect((await request.post(`/me/event-payments/${f.eventId}/pay`).set(h())).status).toBe(404);
    expect((await request.post(`/me/event-payments/${f.eventId}/cancel`).set(h())).status).toBe(404);
    as(f.clerk);
    expect((await request.get('/me/event-payments').set(h(otherGymId))).status).toBe(403);
  });

  it('refuses a request with no session', async () => {
    expect((await request.get('/me/event-payments').set('x-gym-id', gymId)).status).toBe(401);
  });
});

describe('POST /me/event-payments/:id/pay', () => {
  it('turns the staff hand-off into the checkout, reuses it, then raises a new attempt on the same event once it lapsed', async () => {
    const f = await memberWithEvent('failed');
    await staffPayNow(f.eventId);
    expect(createPaymentRequest).not.toHaveBeenCalled(); // #4168: the hand-off reaches no provider
    const [handOff] = (await requestsOf(f.eventId)).filter((r) => r.status === 'pending');
    as(f.clerk);
    const first = await request.post(`/me/event-payments/${f.eventId}/pay`).set(h());
    expect(first.status).toBe(201);
    expect(first.body.checkoutUrl).toContain('token=');
    expect(first.body.id).toBe(handOff.id); // the same attempt, no second row
    expect(createPaymentRequest).toHaveBeenCalledTimes(1);
    let reqs = await requestsOf(f.eventId);
    expect(reqs.filter((r) => r.status === 'pending')).toHaveLength(1);
    expect(reqs.find((r) => r.status === 'pending').consent_given_at).not.toBeNull();
    const again = await request.post(`/me/event-payments/${f.eventId}/pay`).set(h());
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(handOff.id);
    expect(createPaymentRequest).toHaveBeenCalledTimes(1);

    // The unopened link lapses: a new attempt on this event, the member's own.
    await db.query(`UPDATE payment_requests SET page_token_expires = UTC_TIMESTAMP() - INTERVAL 1 MINUTE
                     WHERE billing_event_id = ? AND status = 'pending'`, [f.eventId]);
    const second = await request.post(`/me/event-payments/${f.eventId}/pay`).set(h());
    expect(second.status).toBe(201);
    reqs = await requestsOf(f.eventId);
    expect(reqs.filter((r) => r.status === 'pending')).toEqual([expect.objectContaining({ source: 'customer' })]);
    expect(Number((await db.query<any>('SELECT COUNT(*) AS n FROM billing_events WHERE member_id = ?', [f.memberId])).rows[0].n)).toBe(1);

    // Still the event card's to show.
    expect((await request.get('/me/event-payments').set(h())).body).toHaveLength(1);
  });
});

describe('#4168 hand-off lifecycle', () => {
  it('the checkout the member opens sends the Billing Event name as the provider description (#3727)', async () => {
    const f = await memberWithEvent('scheduled');
    const name = `Gym · April · Locker Rental ${f.eventId}`;
    await db.query('UPDATE billing_events SET name = ? WHERE id = ?', [name, f.eventId]);
    await staffPayNow(f.eventId);
    as(f.clerk);
    expect((await request.post(`/me/event-payments/${f.eventId}/pay`).set(h())).status).toBe(201);
    expect(createPaymentRequest).toHaveBeenCalledWith(expect.objectContaining({ description: name }));
  });

  it('stays in the Members App past the link window, and ends with the 24-hour pending-checkout lifecycle', async () => {
    const f = await memberWithEvent('scheduled');
    await staffPayNow(f.eventId);
    const { runBillingCleanup } = await import('../api/billing-cleanup');
    const log = { info: () => {}, warn: () => {}, error: () => {}, child: () => log } as any;
    // Past the 10-minute link window: a hand-off has no link to lapse.
    await db.query(`UPDATE payment_requests SET created_at = UTC_TIMESTAMP() - INTERVAL 1 HOUR,
                      page_token_expires = UTC_TIMESTAMP() - INTERVAL 1 HOUR WHERE billing_event_id = ?`, [f.eventId]);
    await runBillingCleanup(log);
    as(f.clerk);
    expect((await request.get('/me/event-payments').set(h())).body).toHaveLength(1);

    // Ignored for a day: expired like an abandoned checkout, and the obligation is scheduled again.
    await db.query(`UPDATE payment_requests SET page_token_expires = UTC_TIMESTAMP() - INTERVAL 25 HOUR
                     WHERE billing_event_id = ?`, [f.eventId]);
    await runBillingCleanup(log);
    expect((await request.get('/me/event-payments').set(h())).body).toEqual([]);
    expect((await requestsOf(f.eventId)).every((r) => r.status === 'expired')).toBe(true);
    staff();
    expect((await request.get(`/payments/billing-events/${f.eventId}/pay-now`).set(h())).body.status).toBe('scheduled');
  });

  it('cancel before paying restores Scheduled; staff can hand it off again on the same event', async () => {
    const f = await memberWithEvent('scheduled');
    await staffPayNow(f.eventId);
    staff();
    expect((await request.get(`/payments/billing-events/${f.eventId}/pay-now`).set(h())).body.status).toBe('pending');
    as(f.clerk);
    expect((await request.post(`/me/event-payments/${f.eventId}/cancel`).set(h())).status).toBe(200);
    expect(getPaymentStatus).not.toHaveBeenCalled(); // nothing was ever sent to the provider
    staff();
    expect((await request.get(`/payments/billing-events/${f.eventId}/pay-now`).set(h())).body.status).toBe('scheduled');
    expect((await staffPayNow(f.eventId)).status).toBe(201);
    as(f.clerk);
    expect((await request.get('/me/event-payments').set(h())).body).toHaveLength(1);
    expect(Number((await db.query<any>('SELECT COUNT(*) AS n FROM billing_events WHERE member_id = ?', [f.memberId])).rows[0].n)).toBe(1);
  });
});

describe('POST /me/event-payments/:id/cancel', () => {
  it('ends the request, keeps the obligation owed and leaves Pay now available to staff', async () => {
    const f = await memberWithEvent('scheduled');
    await staffPayNow(f.eventId);
    // MONEI holds the payment as created and not yet submitted: PENDING.
    getPaymentStatus.mockImplementation(async (ref: string) => {
      const { rows } = await db.query<any>('SELECT provider_order FROM payment_requests WHERE provider_ref = ?', [ref]);
      return { orderId: rows[0].provider_order, status: 'pending', providerRef: ref, paymentToken: null, sequenceId: null,
        cardLast4: null, cardBrand: null, providerStatus: 'PENDING' };
    });
    as(f.clerk);
    const res = await request.post(`/me/event-payments/${f.eventId}/cancel`).set(h());
    expect(res.status).toBe(200);
    const reqs = await requestsOf(f.eventId);
    expect(reqs.every((r) => r.status !== 'pending')).toBe(true);
    const ev = await eventRow(f.eventId);
    expect(ev.cancelled_at).toBeNull();
    expect(Number(ev.on_schedule)).toBe(1);
    expect((await request.get('/me/event-payments').set(h())).body).toEqual([]);

    staff();
    const staffRead = await request.get(`/payments/billing-events/${f.eventId}/pay-now`).set(h());
    expect(staffRead.status).toBe(200);
    expect(staffRead.body.status).toBe('scheduled');
  });

  it('refuses while the provider holds a payment it has not finished', async () => {
    const f = await memberWithEvent('failed');
    await staffPayNow(f.eventId);
    const [open] = (await requestsOf(f.eventId)).filter((r) => r.status === 'pending');
    await db.query(`UPDATE payment_requests SET provider_ref = 'pay_live', page_token = NULL, provider_status = 'AUTHORIZED' WHERE id = ?`, [open.id]);
    getPaymentStatus.mockRejectedValue(new Error('unreachable'));
    as(f.clerk);
    const res = await request.post(`/me/event-payments/${f.eventId}/cancel`).set(h());
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('payment_unresolved');
    expect((await requestsOf(f.eventId)).find((r) => r.id === open.id).status).toBe('pending');
  });
});
