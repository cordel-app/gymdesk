// #4471 stage 4 — the money of a Product Set is the money of every plan it carries. A Billing Event is the
// set's (its owner's), so each plan of a multi-plan Active set reads the set's billing as its own: its
// derived billing values, its Billing Events, the Payment Status of a Member it covers, and the pause the
// nightly run writes after failed days. No plan of the set is the "primary" one that alone answers.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const provider = vi.hoisted(() => ({
  next: { success: true, providerRef: 'ref', providerStatus: 'SUCCEEDED' } as any,
}));
vi.mock('../payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../payments')>()),
  getPaymentProvider: () => ({ executeRecurring: async () => provider.next }),
}));

import { db } from '../infra/db';
import { executeDueScheduledEvents } from '../api/scheduled-event-execution';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const staff = (method: 'post' | 'get', path: string, gym = gymId) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function plan(price: number, memberLimit = 1): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', ?, NULL, 6, 0, 0)`, [gymId, `ASB-Plan-${uniq()}`, String(memberLimit)]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return Number(insertId);
}
async function member(name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, name, `asb-${uniq()}@t.com`]);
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

/**
 * A member whose Active Product Set holds two plans, each its own assignment: `a` first (covering the
 * owner), `b` further (covering only `covered`, another Member the owner pays for).
 */
async function twoPlanActiveSet() {
  const owner = await member('Billing Set Owner');
  const covered = await member('Billing Set Covered');
  const f = await db.query('INSERT INTO families (gym_id, name) VALUES (?, ?)', [gymId, `F-${uniq()}`]);
  await db.query('INSERT INTO family_members (gym_id, family_id, member_id, is_owner) VALUES (?, ?, ?, 1)', [gymId, f.insertId, owner]);
  await db.query('INSERT INTO family_members (gym_id, family_id, member_id, is_owner) VALUES (?, ?, ?, 0)', [gymId, f.insertId, covered]);
  const a = await assign(owner, await plan(30), [owner]);
  const b = await assign(owner, await plan(50), [covered]);
  const act = await staff('post', `/user-memberships/${a}/activate`).send({ confirm: true });
  expect(act.status, JSON.stringify(act.body)).toBe(200);
  expect(await statuses(a, b)).toEqual(['active', 'active']);
  const { rows } = await db.query<any>(
    `SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'`, [gymId, owner]);
  expect(rows).toHaveLength(1);
  return { owner, covered, a, b, setId: Number(rows[0].id) };
}

beforeAll(async () => {
  gymId = await createTestGym('Active set billing per assignment gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Active set billing per assignment other gym');
  await createTestMembership(otherGymId, 'admin');
  await db.query("INSERT IGNORE INTO charge_types (code, name, is_system) VALUES ('membership_fee','Membership Fee',1)").catch(() => {});
});
afterEach(() => { provider.next = { success: true, providerRef: 'ref', providerStatus: 'SUCCEEDED' }; });
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('each plan of an Active set reads the set\'s billing (#4471 stage 4)', () => {
  it('the further plan reports the same derived billing values as the first plan', async () => {
    const { a, b } = await twoPlanActiveSet();
    const ra = await staff('get', `/user-memberships/${a}`);
    const rb = await staff('get', `/user-memberships/${b}`);
    expect(ra.status, JSON.stringify(ra.body)).toBe(200);
    expect(rb.status, JSON.stringify(rb.body)).toBe(200);
    expect(ra.body.next_billing_date).not.toBeNull();
    const billing = (r: any) => [r.next_billing_date, r.last_billed_at, r.failed_attempts, r.last_failed_at];
    expect(billing(rb.body)).toEqual(billing(ra.body));
  });

  it('the further plan lists the set\'s Billing Events, as the first plan does', async () => {
    const { a, b } = await twoPlanActiveSet();
    const ids = async (assignment: number) => {
      const res = await staff('get', `/billing-events?user_membership_id=${assignment}&limit=200`);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.items.map((e: any) => Number(e.id)).sort();
    };
    const ofA = await ids(a);
    expect(ofA.length).toBeGreaterThan(0);
    expect(await ids(b)).toEqual(ofA);
  });

  it('a Member covered only by the further plan follows the set\'s Payment Status', async () => {
    const { owner, covered, setId } = await twoPlanActiveSet();
    // The set's latest charge fails in the nightly run: the owner's Payment Status says so, and so does
    // the covered Member's.
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', 'tok', 'seq')`,
      [gymId, owner]);
    await db.query(
      `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, billing_date, payment_method)
       VALUES (?, ?, 'charge_created', 'system', 50, ?, ?, 'automated')`, [gymId, owner, setId, TODAY]);
    provider.next = { success: false, providerRef: 'r1', providerStatus: 'FAILED', errorCode: 'E', errorMessage: 'declined' };
    await executeDueScheduledEvents({ today: TODAY, gymId });
    const ownerRes = await staff('get', `/members/${owner}`);
    const coveredRes = await staff('get', `/members/${covered}`);
    expect(ownerRes.status).toBe(200);
    expect(coveredRes.status).toBe(200);
    expect(ownerRes.body.payment_status).toBe('failed');
    expect(coveredRes.body.payment_status).toBe(ownerRes.body.payment_status);
  });

  it('is tenant-scoped: another gym does not see the further plan', async () => {
    const { b } = await twoPlanActiveSet();
    const res = await staff('get', `/user-memberships/${b}`, otherGymId);
    expect(res.status).toBe(404);
    const events = await staff('get', `/billing-events?user_membership_id=${b}`, otherGymId);
    expect(events.status).toBe(200);
    expect(events.body.items).toEqual([]);
  });
});

describe('the pause after the last automatic retry (#4471 stage 4, #4906)', () => {
  it('pauses every plan the set carries, each with its own audit row', async () => {
    const { owner, a, b, setId } = await twoPlanActiveSet();
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', 'tok', 'seq')`,
      [gymId, owner]);
    const { insertId: eventId } = await db.query(
      `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, billing_date, payment_method)
       VALUES (?, ?, 'charge_created', 'system', 80, ?, ?, 'automated')`, [gymId, owner, setId, TODAY]);
    provider.next = { success: false, providerRef: 'r1', providerStatus: 'FAILED', errorCode: 'E', errorMessage: 'declined' };

    await executeDueScheduledEvents({ today: TODAY, gymId });
    // Retry 1 ran at once; retries 2 to 6 follow, the longest wait being 7 days.
    for (let retry = 2; retry <= 6; retry += 1) {
      expect(await statuses(a, b)).toEqual(['active', 'active']);
      await db.query('UPDATE payment_requests SET created_at = DATE_SUB(created_at, INTERVAL 7 DAY) WHERE billing_event_id = ?', [eventId]);
      await executeDueScheduledEvents({ today: TODAY, gymId });
    }
    expect(await statuses(a, b)).toEqual(['paused', 'paused']);
    const { rows: audit } = await db.query<any>(
      `SELECT entity_id FROM audit_logs WHERE gym_id = ? AND entity_type = 'user_membership'
          AND action = 'status_change' AND source = 'system' AND entity_id IN (?, ?)
          AND JSON_UNQUOTE(JSON_EXTRACT(new_values, '$.status')) = 'paused' ORDER BY entity_id`,
      [gymId, String(a), String(b)]);
    expect(audit.map((r: any) => Number(r.entity_id)).sort()).toEqual([a, b].sort());
  });
});
