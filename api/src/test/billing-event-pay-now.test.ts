// #3442: Pay now on a Billing Event (Failed, Pending payment, Scheduled).
// Integration — the online provider is mocked: it cannot run here, and the
// mock proves the manual methods never call it.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request,
  ensureTestProductSet, legacyAssignmentQuery, legacyChildQuery, createTestFamily,
} from './helpers';
import { encryptStoredCardOf, makeStoredCardUnreadable, withPaymentTokensKey } from './paymentTokenFixture';

const executeRecurring = vi.fn();
const createPaymentRequest = vi.fn();
vi.mock('../payments', () => ({
  getPaymentProvider: () => ({ executeRecurring, createPaymentRequest }),
}));

let gymId: string;
let otherGymId: string;

beforeAll(async () => {
  gymId = await createTestGym('BE PayNow Gym');
  otherGymId = await createTestGym('BE PayNow Other');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
});

beforeEach(() => {
  executeRecurring.mockReset();
  createPaymentRequest.mockReset();
  createPaymentRequest.mockImplementation(async () => ({ providerOrderId: `prov-${Math.random().toString(36).slice(2)}` }));
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const isoDay = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);

type Kind = 'failed' | 'scheduled' | 'pending' | 'paid';

async function createEvent(kind: Kind, opts: { billingDate?: string; cartStatus?: string } = {}) {
  const { rows: ct } = await db.query<{ id: number }>("SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1");
  const { insertId: memberId } = await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'Pay Now', ?)`,
    [gymId, `pay-now-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`],
  );
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status) VALUES (?, ?, 'active', 'staff_only')`,
    [gymId, `PN-Plan-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`],
  );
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

  let purchaseId: number | null = null;
  if (opts.cartStatus) {
    const { insertId } = await db.query(
      `INSERT INTO purchases (gym_id, owner_member_id, status, name, created_at, created_by)
       VALUES (?, ?, ?, 'Test cart', UTC_TIMESTAMP(), 'Test')`, [gymId, memberId, opts.cartStatus]);
    purchaseId = Number(insertId);
  }

  const eventType = kind === 'failed' ? 'failed_billing' : kind === 'scheduled' ? 'charge_created' : 'payment_recorded';
  const { insertId: billingEventId } = await db.query(
    `INSERT INTO billing_events
       (gym_id, product_set_id, member_id, event_type, amount, charge_type_id, source, billing_date, purchase_id)
     VALUES (?, ?, ?, ?, '40.00', ?, 'system', ?, ?)`,
    [gymId, setId, memberId, eventType, ct[0].id, opts.billingDate ?? isoDay(0), purchaseId]);

  const txStatus = kind === 'failed' ? 'failed' : kind === 'pending' ? 'pending' : kind === 'paid' ? 'completed' : null;
  if (txStatus) {
    await db.query(
      `INSERT INTO payment_requests
         (gym_id, member_id, amount, currency, charge_type_id, billing_event_id, status, provider, provider_order,
          source, method, created_at)
       VALUES (?, ?, '40.00', 'EUR', ?, ?, ?, ?, UUID(), ?, ?, UTC_TIMESTAMP())`,
      [gymId, memberId, ct[0].id, billingEventId, txStatus,
        kind === 'paid' ? 'manual' : 'monei', kind === 'paid' ? 'manual' : 'billing_run', kind === 'paid' ? 'cash' : 'provider']);
  }
  return { memberId, billingEventId: Number(billingEventId), setId };
}

const post = (id: number, body: object, gym = gymId) =>
  request.post(`/payments/billing-events/${id}/pay-now`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym).send(body);
const get = (id: number, gym = gymId) =>
  request.get(`/payments/billing-events/${id}/pay-now`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const attempts = async (id: number) =>
  (await db.query<any>('SELECT id, status, method, amount, billing_event_id FROM payment_requests WHERE billing_event_id = ? ORDER BY id', [id])).rows;
const event = async (id: number) =>
  (await db.query<any>('SELECT event_type, status FROM billing_events WHERE id = ?', [id])).rows[0];
const eventCount = async (memberId: number) =>
  Number((await db.query<any>('SELECT COUNT(*) AS n FROM billing_events WHERE member_id = ?', [memberId])).rows[0].n);
const listRow = async (id: number, memberId: number) => {
  const res = await request.get(`/payments/billing-events?member_id=${memberId}&limit=50`)
    .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
  return (res.body.items as any[]).find((r) => r.id === id);
};

describe('eligibility', () => {
  it('is offered on Failed, Pending payment and Scheduled events, and not on a paid one', async () => {
    for (const kind of ['failed', 'pending', 'scheduled'] as const) {
      const f = await createEvent(kind, { billingDate: kind === 'scheduled' ? isoDay(10) : undefined });
      const row = await listRow(f.billingEventId, f.memberId);
      expect(row?.can_pay_now, kind).toBe(true);
      expect(row?.pay_now_block, kind).toBeNull();
    }
    const paid = await createEvent('paid');
    expect((await listRow(paid.billingEventId, paid.memberId))?.can_pay_now).toBe(false);
  });

  it('lists the catalogue methods, Members App, Cash and Card usable', async () => {
    const f = await createEvent('failed');
    const res = await get(f.billingEventId);
    expect(res.status).toBe(200);
    const byCode = Object.fromEntries((res.body.payment_methods as any[]).map((m) => [m.code, m.available]));
    expect(byCode).toMatchObject({ members_app: true, cash: true, card: true, monei: false });
  });

  it('#3498: lists the event\'s persisted lines and writes nothing', async () => {
    const f = await createEvent('failed');
    await db.query(
      `INSERT INTO billing_event_lines (gym_id, billing_event_id, kind, item_name, quantity, amount)
       VALUES (?, ?, 'membership_fee', 'Gold Plan', 1, 30), (?, ?, 'product', 'Locker Rental', 2, 10)`,
      [gymId, f.billingEventId, gymId, f.billingEventId]);
    const before = await attempts(f.billingEventId);
    const res = await get(f.billingEventId);
    expect(res.status).toBe(200);
    expect(res.body.amount).toBe('40.00');
    expect(res.body.lines).toEqual([
      expect.objectContaining({ item_name: 'Gold Plan', quantity: 1, amount: '30.00' }),
      expect.objectContaining({ item_name: 'Locker Rental', quantity: 2, amount: '10.00' }),
    ]);
    expect(await attempts(f.billingEventId)).toEqual(before);
    expect(await eventCount(f.memberId)).toBe(1);
  });

  it('#3498: an event with no lines answers an empty list', async () => {
    const f = await createEvent('scheduled', { billingDate: isoDay(5) });
    const res = await get(f.billingEventId);
    expect(res.status).toBe(200);
    expect(res.body.lines).toEqual([]);
  });

  it('a paid event can never be charged again by this action', async () => {
    const f = await createEvent('paid');
    expect((await post(f.billingEventId, { method: 'cash' })).status).toBe(409);
    expect((await post(f.billingEventId, { method: 'members_app' })).status).toBe(409);
    expect((await attempts(f.billingEventId))).toHaveLength(1);
    expect(createPaymentRequest).not.toHaveBeenCalled();
  });

  it('refuses an unsupported or unknown method', async () => {
    const f = await createEvent('failed');
    expect((await post(f.billingEventId, { method: 'paypal' })).status).toBe(400);
    expect((await post(f.billingEventId, { method: 'nope' })).status).toBe(400);
    // #4167: Automated is supported, but refused for a payer with no stored credentials.
    expect((await post(f.billingEventId, { method: 'monei' })).status).toBe(409);
    expect((await attempts(f.billingEventId))).toHaveLength(1);
  });

  it('is tenant-isolated and needs authentication', async () => {
    const f = await createEvent('failed');
    expect((await post(f.billingEventId, { method: 'cash' }, otherGymId)).status).toBe(404);
    expect((await get(f.billingEventId, otherGymId)).status).toBe(404);
    const unauth = await request.post(`/payments/billing-events/${f.billingEventId}/pay-now`).set('x-gym-id', gymId).send({ method: 'cash' });
    expect(unauth.status).toBe(401);
  });
});

describe('Cash / external card terminal', () => {
  it('settles a failed event on the same event, no provider call', async () => {
    const f = await createEvent('failed');
    const res = await post(f.billingEventId, { method: 'cash' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ outcome: 'paid', new_status: 'paid', method: 'cash', amount: '40.00' });
    expect((await attempts(f.billingEventId)).at(-1)).toMatchObject({ status: 'completed', method: 'cash', amount: '40.00' });
    expect(await eventCount(f.memberId)).toBe(1);
    expect(executeRecurring).not.toHaveBeenCalled();
    expect(createPaymentRequest).not.toHaveBeenCalled();
    expect((await listRow(f.billingEventId, f.memberId))?.can_pay_now).toBe(false);
  });

  it('settles a future Scheduled obligation early and takes it off the schedule', async () => {
    const f = await createEvent('scheduled', { billingDate: isoDay(12) });
    const res = await post(f.billingEventId, { method: 'card' });
    expect(res.status).toBe(201);
    expect((await attempts(f.billingEventId)).at(-1)).toMatchObject({ status: 'completed', method: 'card_terminal' });
    expect(await event(f.billingEventId)).toMatchObject({ status: 'paid', event_type: 'recurring_payment' });
    expect(await eventCount(f.memberId)).toBe(1);
    // The nightly run, once the date comes, has nothing left to collect on it.
    const { executeDueScheduledEvents } = await import('../api/scheduled-event-execution');
    await executeDueScheduledEvents({ today: isoDay(13) });
    expect(executeRecurring).not.toHaveBeenCalled();
    expect((await attempts(f.billingEventId))).toHaveLength(1);
  });

  it('settles once under concurrent submissions', async () => {
    const f = await createEvent('failed');
    const results = await Promise.all([1, 2, 3].map(() => post(f.billingEventId, { method: 'cash' })));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(2);
    expect((await attempts(f.billingEventId)).filter((a: any) => a.status === 'completed')).toHaveLength(1);
  });

  it('refuses while a provider charge of the event is unresolved', async () => {
    const f = await createEvent('pending'); // the pending attempt was submitted to the provider (no page token)
    const res = await post(f.billingEventId, { method: 'cash' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('payment_unresolved');
    expect((await attempts(f.billingEventId)).some((a: any) => a.status === 'completed')).toBe(false);
  });
});

describe('Members App', () => {
  it('#4168: hands the event to the Members App with no checkout or link for staff, and reuses the hand-off', async () => {
    const f = await createEvent('failed');
    const first = await post(f.billingEventId, { method: 'members_app' });
    expect(first.status).toBe(201);
    expect(first.body.outcome).toBe('handed_off');
    expect(first.body.checkoutUrl).toBeUndefined();
    expect(JSON.stringify(first.body)).not.toContain('token');
    expect(createPaymentRequest).not.toHaveBeenCalled();
    const second = await post(f.billingEventId, { method: 'members_app' });
    expect(second.status).toBe(200);
    expect(second.body.reused).toBe(true);
    expect(second.body.payment_request_id).toBe(first.body.payment_request_id);
    expect(createPaymentRequest).not.toHaveBeenCalled();
    const pending = (await attempts(f.billingEventId)).filter((a: any) => a.status === 'pending');
    expect(pending).toHaveLength(1);
    expect(pending[0].billing_event_id).toBe(f.billingEventId);
    expect(await eventCount(f.memberId)).toBe(1);
    expect((await event(f.billingEventId)).status).toBe('pending');
  });

  it('concurrent submissions leave one hand-off', async () => {
    const f = await createEvent('scheduled', { billingDate: isoDay(5) });
    await Promise.all([1, 2, 3].map(() => post(f.billingEventId, { method: 'members_app' })));
    expect((await attempts(f.billingEventId)).filter((a: any) => a.status === 'pending')).toHaveLength(1);
  });

  it('a hand-off the member never paid does not block a cash settlement, and is closed by it', async () => {
    const f = await createEvent('failed');
    const link = await post(f.billingEventId, { method: 'members_app' });
    const cash = await post(f.billingEventId, { method: 'cash' });
    expect(cash.status).toBe(201);
    const rows = await attempts(f.billingEventId);
    expect(rows.find((a: any) => a.id === link.body.payment_request_id)?.status).toBe('expired');
    expect(rows.filter((a: any) => a.status === 'completed')).toHaveLength(1);
  });

  it('the webhook completion of a scheduled event takes it off the schedule', async () => {
    const f = await createEvent('scheduled', { billingDate: isoDay(8) });
    const link = await post(f.billingEventId, { method: 'members_app' });
    // The member's Pay turns the hand-off into the hosted checkout (raised by the provider).
    await db.query('UPDATE payment_requests SET provider_order = UUID() WHERE id = ?', [link.body.payment_request_id]);
    const { rows } = await db.query<any>('SELECT provider_order FROM payment_requests WHERE id = ?', [link.body.payment_request_id]);
    const { settlePaymentRequest } = await import('../api/payment-settlement');
    const log = { info: () => {}, warn: () => {}, error: () => {} } as any;
    await settlePaymentRequest({
      orderId: rows[0].provider_order, status: 'completed', providerRef: 'ref-1', providerStatus: 'SUCCEEDED',
      paymentToken: null, sequenceId: null, cardLast4: null, cardBrand: null,
    } as any, { via: 'webhook', log });
    expect(await event(f.billingEventId)).toMatchObject({ status: 'paid', event_type: 'recurring_payment' });
    expect((await post(f.billingEventId, { method: 'cash' })).status).toBe(409);
  });
});

describe('cart cancelled or expired', () => {
  it('blocks a Pending payment event whose cart was cancelled, writing nothing', async () => {
    const f = await createEvent('pending', { cartStatus: 'cancelled' });
    const row = await listRow(f.billingEventId, f.memberId);
    expect(row).toMatchObject({ can_pay_now: true, pay_now_block: 'cart_cancelled' });
    expect((await get(f.billingEventId)).body.error).toBe('cart_cancelled');
    for (const method of ['cash', 'members_app']) {
      const res = await post(f.billingEventId, { method });
      expect(res.status).toBe(409);
      expect(res.body.error).toBe('cart_cancelled');
    }
    expect(await attempts(f.billingEventId)).toHaveLength(1);
    expect(createPaymentRequest).not.toHaveBeenCalled();
  });

  it('offers no Pay now on an event the 24-hour checkout expiry closed (#3864: persisted expired_24h)', async () => {
    const f = await createEvent('pending', { cartStatus: 'pending_payment' });
    await db.query('UPDATE billing_events SET cancelled_at = UTC_TIMESTAMP(), expired_at = UTC_TIMESTAMP() WHERE id = ?', [f.billingEventId]);
    const row = await listRow(f.billingEventId, f.memberId);
    expect(row?.status).toBe('expired_24h');
    expect(row?.can_pay_now).toBe(false);
    const res = await post(f.billingEventId, { method: 'card' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('pay_now_not_available');
    expect(await attempts(f.billingEventId)).toHaveLength(1);
  });
});

// #4167: Automated — the payer's stored MONEI token and sequence id, charged now
// on the same event; the default method preselected; never the credentials out.
describe('Automated (stored MONEI credentials)', () => {
  async function storeCredentials(memberId: number, token: string | null, sequence: string | null) {
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', ?, ?)`,
      [gymId, memberId, token, sequence]);
  }
  const methodsOf = (res: any) => Object.fromEntries((res.body.payment_methods as any[]).map((m) => [m.code, m]));

  it('reports the payer\'s effective default: Automated when none is stored, the stored one otherwise', async () => {
    const f = await createEvent('failed');
    expect((await get(f.billingEventId)).body.default_method).toBe('monei');
    await db.query("UPDATE members SET default_payment_method = 'cash' WHERE id = ?", [f.memberId]);
    expect((await get(f.billingEventId)).body.default_method).toBe('cash');
    await db.query("UPDATE members SET default_payment_method = 'members_app' WHERE id = ?", [f.memberId]);
    expect((await get(f.billingEventId)).body.default_method).toBe('members_app');
  });

  it('is unavailable without a token, without a sequence id, and available with both whatever the default', async () => {
    const noToken = await createEvent('failed');
    await storeCredentials(noToken.memberId, null, 'seq-only');
    expect(methodsOf(await get(noToken.billingEventId)).monei).toMatchObject({ available: false, reason: 'monei_token_missing' });

    const noSequence = await createEvent('failed');
    await storeCredentials(noSequence.memberId, 'tok-only', null);
    expect(methodsOf(await get(noSequence.billingEventId)).monei).toMatchObject({ available: false, reason: 'monei_token_missing' });

    const both = await createEvent('scheduled', { billingDate: isoDay(5) });
    await storeCredentials(both.memberId, 'tok-secret-4167', 'seq-secret-4167');
    await db.query("UPDATE members SET default_payment_method = 'cash' WHERE id = ?", [both.memberId]);
    const res = await get(both.billingEventId);
    expect(methodsOf(res).monei).toMatchObject({ available: true, reason: null });
    expect(res.body.default_method).toBe('cash');
    expect(JSON.stringify(res.body)).not.toMatch(/tok-secret-4167|seq-secret-4167/);
  });

  it('refuses Automated on submission when the credentials are missing, writing nothing', async () => {
    const f = await createEvent('failed');
    await storeCredentials(f.memberId, 'tok', null);
    const before = await attempts(f.billingEventId);
    const res = await post(f.billingEventId, { method: 'monei' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('monei_token_missing');
    expect(executeRecurring).not.toHaveBeenCalled();
    expect(await attempts(f.billingEventId)).toEqual(before);
  });

  it('charges the existing event now and settles it as paid, without creating a Billing Event', async () => {
    const f = await createEvent('scheduled', { billingDate: isoDay(10) });
    await storeCredentials(f.memberId, 'tok-a', 'seq-a');
    executeRecurring.mockResolvedValue({ success: true, providerRef: 'pay-ok', errorCode: null, errorMessage: null, providerStatus: 'SUCCEEDED' });
    const count = await eventCount(f.memberId);
    const res = await post(f.billingEventId, { method: 'monei' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ outcome: 'paid', billing_event_id: f.billingEventId, amount: '40.00' });
    expect(JSON.stringify(res.body)).not.toMatch(/tok-a|seq-a/);
    expect(executeRecurring).toHaveBeenCalledTimes(1);
    expect(executeRecurring.mock.calls[0][0]).toMatchObject({ amount: 4000, currency: 'EUR', paymentToken: 'tok-a', sequenceId: 'seq-a' });
    expect(createPaymentRequest).not.toHaveBeenCalled();
    const rows = await attempts(f.billingEventId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'completed', method: 'provider' });
    const { rows: pr } = await db.query<any>('SELECT provider_status, provider_ref, payment_method_code FROM payment_requests WHERE id = ?', [rows[0].id]);
    expect(pr[0]).toMatchObject({ provider_status: 'SUCCEEDED', provider_ref: 'pay-ok', payment_method_code: 'monei' });
    expect(await event(f.billingEventId)).toMatchObject({ event_type: 'recurring_payment', status: 'paid' });
    expect(await eventCount(f.memberId)).toBe(count);
    // The member's preference is untouched by paying.
    const { rows: m } = await db.query<any>('SELECT default_payment_method FROM members WHERE id = ?', [f.memberId]);
    expect(m[0].default_payment_method).toBeNull();
  });

  it('a decline fails the attempt and leaves the event unpaid', async () => {
    const f = await createEvent('failed');
    await storeCredentials(f.memberId, 'tok-b', 'seq-b');
    executeRecurring.mockResolvedValue({ success: false, providerRef: 'pay-ko', errorCode: 'E101', errorMessage: 'Declined', providerStatus: 'FAILED' });
    const res = await post(f.billingEventId, { method: 'monei' });
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('failed');
    const rows = await attempts(f.billingEventId);
    expect(rows[rows.length - 1].status).toBe('failed');
    expect((await event(f.billingEventId)).status).not.toBe('paid');
  });

  it('an in-flight answer stays pending for the webhook, and blocks a second charge', async () => {
    const f = await createEvent('failed');
    await storeCredentials(f.memberId, 'tok-c', 'seq-c');
    executeRecurring.mockResolvedValue({ success: false, providerRef: 'pay-wait', errorCode: null, errorMessage: null, providerStatus: 'PENDING' });
    const res = await post(f.billingEventId, { method: 'monei' });
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('pending');
    const rows = await attempts(f.billingEventId);
    expect(rows[rows.length - 1].status).toBe('pending');
    const again = await post(f.billingEventId, { method: 'monei' });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('payment_unresolved');
    expect(executeRecurring).toHaveBeenCalledTimes(1);
  });

  it('a provider that throws leaves an unknown outcome, never a failure, and charges no more', async () => {
    const f = await createEvent('failed');
    await storeCredentials(f.memberId, 'tok-d', 'seq-d');
    executeRecurring.mockRejectedValue(new Error('timeout'));
    const res = await post(f.billingEventId, { method: 'monei' });
    expect(res.status).toBe(200);
    expect(res.body.outcome).toBe('pending');
    const rows = await attempts(f.billingEventId);
    expect(rows[rows.length - 1].status).toBe('pending');
    expect((await post(f.billingEventId, { method: 'cash' })).status).toBe(409);
  });

  it('charges once under concurrent submissions', async () => {
    const f = await createEvent('scheduled', { billingDate: isoDay(3) });
    await storeCredentials(f.memberId, 'tok-e', 'seq-e');
    executeRecurring.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 50));
      return { success: true, providerRef: `pay-${Math.random()}`, errorCode: null, errorMessage: null, providerStatus: 'SUCCEEDED' };
    });
    const results = await Promise.all([post(f.billingEventId, { method: 'monei' }), post(f.billingEventId, { method: 'monei' })]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(executeRecurring).toHaveBeenCalledTimes(1);
    expect((await attempts(f.billingEventId)).filter((a: any) => a.status === 'completed')).toHaveLength(1);
  });

  it('charges the Family Owner\'s credentials for a family member\'s event', async () => {
    const f = await createEvent('failed');
    const { insertId: ownerId } = await db.query(
      `INSERT INTO members (gym_id, name, email) VALUES (?, 'Owner', ?)`, [gymId, `pn-owner-${Date.now()}@test.com`]);
    await createTestFamily(gymId, Number(ownerId), [f.memberId]);
    await storeCredentials(Number(ownerId), 'tok-owner', 'seq-owner');
    expect(methodsOf(await get(f.billingEventId)).monei.available).toBe(true);
    executeRecurring.mockResolvedValue({ success: true, providerRef: 'pay-fam', errorCode: null, errorMessage: null, providerStatus: 'SUCCEEDED' });
    const res = await post(f.billingEventId, { method: 'monei' });
    expect(res.status).toBe(201);
    expect(executeRecurring.mock.calls[0][0]).toMatchObject({ paymentToken: 'tok-owner', sequenceId: 'seq-owner' });
  });
});

describe('Automated with an encrypted stored token (#4688)', () => {
  withPaymentTokensKey();
  async function failedEventWithCard(token: string) {
    const f = await createEvent('failed');
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', ?, 'seq')`,
      [gymId, f.memberId, token]);
    return f;
  }

  it('sends MONEI the original token and returns neither form of it', async () => {
    const f = await failedEventWithCard('tok-4688');
    const stored = await encryptStoredCardOf(f.memberId);
    executeRecurring.mockResolvedValue({ success: true, providerRef: 'pay-enc', errorCode: null, errorMessage: null, providerStatus: 'SUCCEEDED' });
    const res = await post(f.billingEventId, { method: 'monei' });
    expect(res.status).toBe(201);
    expect(res.body.outcome).toBe('paid');
    expect(executeRecurring.mock.calls.map((c) => c[0].paymentToken)).toEqual(['tok-4688']);
    expect(JSON.stringify(res.body)).not.toContain('tok-4688');
    expect(JSON.stringify(res.body)).not.toContain(stored);
  });

  it('charges nothing when it cannot be decrypted, and does not say there is no card', async () => {
    const f = await failedEventWithCard('tok-lost');
    await makeStoredCardUnreadable(f.memberId);
    const before = await attempts(f.billingEventId);
    const state = await get(f.billingEventId);
    expect(state.body.payment_methods.find((m: any) => m.code === 'monei')).toMatchObject({ available: true });
    const res = await post(f.billingEventId, { method: 'monei' });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('payment_token_unreadable');
    expect(executeRecurring).not.toHaveBeenCalled();
    expect(await attempts(f.billingEventId)).toEqual(before);
  });
});
