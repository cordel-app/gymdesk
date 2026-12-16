// #4471 stage 6 — a Billing Event of a Product Set carrying several plans is the whole set's money:
// no plan of it is the event's own. Before this stage the event's scalar assignment
// (`eventAssignmentSql()`) was the set's first plan, so the Payments views named that plan for every
// event of the set, and a rejected Retry paused that plan alone while the set's other plans kept running
// unpaid. Every plan of the set is now treated alike: the scalar is NULL when the set carries several,
// and a rejected Retry pauses each plan, as the nightly run's pause after failed days does (stage 4).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';
import { withMemberPay } from './memberPay';

let executeRecurring = vi.fn();
vi.mock('../payments', () => ({
  getPaymentProvider: () => ({
    executeRecurring: (...args: unknown[]) => executeRecurring(...args),
    createPaymentRequest: async (p: { orderId: string }) => ({ providerOrderId: `monei-${p.orderId}`, checkoutUrl: 'https://pay.test/x' }),
  }),
}));

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const staff = (method: 'post' | 'get', path: string, gym = gymId) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, 6, 0, 0)`, [gymId, `EAM-Plan-${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return Number(insertId);
}
async function member(name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, name, `eam-${uniq()}@t.com`]);
  return Number(insertId);
}
async function assign(owner: number, planId: number, beneficiaries: number[]): Promise<number> {
  const res = await staff('post', `/membership-plans/${planId}/assign`).send({
    owner_member_id: owner, beneficiary_member_ids: beneficiaries, starts_at: TODAY, promotion_ids: [],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return Number(res.body.id);
}
const statuses = async (...ids: number[]) => Promise.all(ids.map(async (id) => (await db.query<any>(
  'SELECT assignment_status FROM plan_snapshots WHERE id = ? AND anchor_plan_snapshot_id = id', [id])).rows[0]?.assignment_status));

async function activate(assignment: number): Promise<void> {
  const act = await staff('post', `/user-memberships/${assignment}/activate`).send({ confirm: true });
  expect(act.status, JSON.stringify(act.body)).toBe(200);
}
async function activeSetOf(owner: number): Promise<number> {
  const { rows } = await db.query<any>(
    `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'`, [gymId, owner]);
  expect(rows).toHaveLength(1);
  return Number(rows[0].id);
}

/** A member whose Active Product Set holds two plans, `a` (first) and `b` (further), each its own assignment. */
async function twoPlanActiveSet() {
  const owner = await member('Event Set Owner');
  const covered = await member('Event Set Covered');
  const f = await db.query('INSERT INTO families (gym_id, name) VALUES (?, ?)', [gymId, `F-${uniq()}`]);
  await db.query('INSERT INTO family_members (gym_id, family_id, member_id, is_owner) VALUES (?, ?, ?, 1)', [gymId, f.insertId, owner]);
  await db.query('INSERT INTO family_members (gym_id, family_id, member_id, is_owner) VALUES (?, ?, ?, 0)', [gymId, f.insertId, covered]);
  const a = await assign(owner, await plan(30), [owner]);
  const b = await assign(owner, await plan(50), [covered]);
  await activate(a);
  expect(await statuses(a, b)).toEqual(['active', 'active']);
  return { owner, a, b, setId: await activeSetOf(owner) };
}

/** A member whose Active Product Set holds one plan. */
async function onePlanActiveSet() {
  const owner = await member('Event Single Owner');
  const a = await assign(owner, await plan(30), [owner]);
  await activate(a);
  expect(await statuses(a)).toEqual(['active']);
  return { owner, a, setId: await activeSetOf(owner) };
}

/** A rejected charge on the set, with a stored card so Retry can run: the state Retry exists for. */
async function failedEvent(setId: number, owner: number): Promise<number> {
  const { rows: ct } = await db.query<any>("SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1");
  await db.query(
    `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', 'tok_test', 'seq_test')`,
    [gymId, owner]);
  const { insertId } = await db.query(
    `INSERT INTO billing_events
       (gym_id, product_set_id, member_id, event_type, amount, charge_type_id, source, actor_user_id, notes, billing_date)
     VALUES (?, ?, ?, 'failed_billing', '80.00', ?, 'system', NULL, 'E999: card declined', ?)`,
    [gymId, setId, owner, ct[0].id, TODAY]);
  await db.query(
    `INSERT INTO payment_requests
       (gym_id, anchor_plan_snapshot_id, member_id, amount, currency, charge_type_id,
        billing_event_id, status, provider, provider_order, source, created_at, failure_code, failure_message)
     VALUES (?, NULL, ?, '80.00', 'EUR', ?, ?, 'failed', 'monei', UUID(), 'billing_run', UTC_TIMESTAMP(), 'E999', 'card declined')`,
    [gymId, owner, ct[0].id, insertId]);
  return Number(insertId);
}

beforeAll(async () => {
  gymId = await createTestGym('Event assignment of multi-plan set gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Event assignment of multi-plan set other gym');
  await createTestMembership(otherGymId, 'admin');
  await db.query("INSERT IGNORE INTO charge_types (code, name, is_system) VALUES ('membership_fee','Membership Fee',1)").catch(() => {});
});
beforeEach(() => {
  executeRecurring = vi.fn().mockResolvedValue({ success: true, providerRef: 'pay_ok', errorCode: null, errorMessage: null });
});
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('a Billing Event of a multi-plan Product Set (#4471 stage 6)', () => {
  it('names no plan of the set as its own, in the Details view and the list', async () => {
    const { owner, a, b, setId } = await twoPlanActiveSet();
    const eventId = await failedEvent(setId, owner);

    const details = await staff('get', `/payments/billing-events/${eventId}`);
    expect(details.status, JSON.stringify(details.body)).toBe(200);
    expect(details.body.user_membership_id).toBeNull();

    // The event is still listed under each of the set's plans (stage 4), without naming either.
    for (const plan of [a, b]) {
      const list = await staff('get', `/payments/billing-events?user_membership_id=${plan}`);
      expect(list.status, JSON.stringify(list.body)).toBe(200);
      const row = list.body.items.find((r: any) => Number(r.id) === eventId);
      expect(row, `event listed under plan ${plan}`).toBeDefined();
      expect(row.user_membership_id).toBeNull();
    }
  });

  it('names the one plan of a single-plan set, as before', async () => {
    const { owner, a, setId } = await onePlanActiveSet();
    const eventId = await failedEvent(setId, owner);
    const details = await staff('get', `/payments/billing-events/${eventId}`);
    expect(details.status, JSON.stringify(details.body)).toBe(200);
    expect(Number(details.body.user_membership_id)).toBe(a);
    const list = await staff('get', `/payments/billing-events?user_membership_id=${a}`);
    expect(Number(list.body.items.find((r: any) => Number(r.id) === eventId)?.user_membership_id)).toBe(a);
  });

  it('a rejected Retry pauses every plan the set carries, not only its first', async () => {
    const { owner, a, b, setId } = await twoPlanActiveSet();
    const eventId = await failedEvent(setId, owner);
    executeRecurring = vi.fn().mockResolvedValue({ success: false, providerRef: null, errorCode: 'E999', errorMessage: 'card declined' });

    const res = await staff('post', `/payments/billing-events/${eventId}/retry`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.membership_paused).toBe(true);
    expect(await statuses(a, b)).toEqual(['paused', 'paused']);
  });

  it('a successful Retry pauses nothing', async () => {
    const { owner, a, b, setId } = await twoPlanActiveSet();
    const eventId = await failedEvent(setId, owner);
    const res = await staff('post', `/payments/billing-events/${eventId}/retry`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.membership_paused).toBe(false);
    expect(await statuses(a, b)).toEqual(['active', 'active']);
  });

  it('another gym cannot read or retry the event, and nothing is paused', async () => {
    const { owner, a, b, setId } = await twoPlanActiveSet();
    const eventId = await failedEvent(setId, owner);
    executeRecurring = vi.fn().mockResolvedValue({ success: false, providerRef: null, errorCode: 'E999', errorMessage: 'card declined' });
    expect((await staff('get', `/payments/billing-events/${eventId}`, otherGymId)).status).toBe(404);
    expect((await staff('post', `/payments/billing-events/${eventId}/retry`, otherGymId)).status).toBe(404);
    expect(executeRecurring).not.toHaveBeenCalled();
    expect(await statuses(a, b)).toEqual(['active', 'active']);
  });
  it('a payment of a two-plan Pending Payment set\'s event that names no plan activates both plans', async () => {
    const owner = await member('Event Pending Owner');
    const covered = await member('Event Pending Covered');
    const f = await db.query('INSERT INTO families (gym_id, name) VALUES (?, ?)', [gymId, `F-${uniq()}`]);
    await db.query('INSERT INTO family_members (gym_id, family_id, member_id, is_owner) VALUES (?, ?, ?, 1)', [gymId, f.insertId, owner]);
    await db.query('INSERT INTO family_members (gym_id, family_id, member_id, is_owner) VALUES (?, ?, ?, 0)', [gymId, f.insertId, covered]);
    const a = await assign(owner, await plan(30), [owner]);
    const b = await assign(owner, await plan(50), [covered]);
    const { rows: carts } = await db.query<any>(
      `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'in_cart'`, [gymId, owner]);
    expect(carts).toHaveLength(1);
    // The member pays in the Members App: the checkout raises the set's initial Billing Event.
    const pay = await withMemberPay(await staff('post', `/product-sets/${carts[0].id}/save-and-pay`).send({}));
    expect(pay.status, JSON.stringify(pay.body)).toBeLessThan(300);
    expect(await statuses(a, b)).toEqual(['pending_payment', 'pending_payment']);

    const { rows: events } = await db.query<any>(
      'SELECT id, member_id, amount, charge_type_id FROM billing_events WHERE gym_id = ? AND product_set_id = ? ORDER BY id LIMIT 1',
      [gymId, carts[0].id]);
    expect(events).toHaveLength(1);
    const details = await staff('get', `/payments/billing-events/${events[0].id}`);
    expect(details.body.user_membership_id).toBeNull();

    // A request raised on that event (a staff Pay now, say) names no plan: the event is the whole set's.
    const orderId = `EAM-${uniq()}`;
    await db.query(
      `INSERT INTO payment_requests
         (gym_id, anchor_plan_snapshot_id, member_id, amount, currency, charge_type_id, billing_event_id,
          status, provider, provider_order, source, attempt, method, created_at)
       VALUES (?, NULL, ?, ?, 'EUR', ?, ?, 'pending', 'monei', ?, 'admin', 1, 'provider', UTC_TIMESTAMP())`,
      [gymId, events[0].member_id, events[0].amount, events[0].charge_type_id, events[0].id, orderId]);
    const { settlePaymentRequest } = await import('../api/payment-settlement');
    const log = { info: () => {}, warn: () => {}, error: () => {} } as any;
    await settlePaymentRequest({
      orderId, status: 'completed', providerRef: `ref-${uniq()}`, providerStatus: 'SUCCEEDED',
      paymentToken: null, sequenceId: null, cardLast4: null, cardBrand: null,
    } as any, { via: 'webhook', log });

    expect(await statuses(a, b)).toEqual(['active', 'active']);
    await activeSetOf(owner);
  });
});
