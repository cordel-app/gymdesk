// #4471 stage 5 — cancelling one plan of a multi-plan Active Product Set acts on that plan alone, whichever
// plan of the set it is. Before this stage a cancellation found the set only through its first plan: a
// further plan was flipped to cancelled while the set kept billing it, and cancelling the first plan
// activated an empty version that left the further plan entitled but billed by nothing.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const staff = (method: 'post' | 'get' | 'delete', path: string, gym = gymId) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function plan(price: number, memberLimit = 1): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', ?, NULL, 6, 0, 0)`, [gymId, `CPS-Plan-${uniq()}`, String(memberLimit)]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return Number(insertId);
}
async function member(name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, name, `cps-${uniq()}@t.com`]);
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
  const owner = await member('Cancel Set Owner');
  const covered = await member('Cancel Set Covered');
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


/** The assignment's status, as the assignments API reports it. */
async function statusOf(id: number): Promise<string> {
  const res = await staff('get', `/user-memberships/${id}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.status;
}

/** The owner's Active Product Set: its id, its Membership Plan and the assignments it bills. */
async function activeSet(owner: number) {
  const { rows } = await db.query<any>(
    `SELECT id, membership_plan_id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'`, [gymId, owner]);
  expect(rows).toHaveLength(1);
  const { rows: links } = await db.query<any>(
    `SELECT s.anchor_plan_snapshot_id AS anchor FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
      WHERE j.product_set_id = ? AND j.entitlement_only = 0 ORDER BY j.id`, [rows[0].id]);
  return {
    id: Number(rows[0].id), membershipPlanId: rows[0].membership_plan_id == null ? null : Number(rows[0].membership_plan_id),
    billed: links.map((l: any) => Number(l.anchor)),
  };
}
const planOf = async (assignment: number) => Number((await db.query<any>(
  'SELECT membership_plan_id FROM plan_snapshots WHERE id = ?', [assignment])).rows[0].membership_plan_id);

beforeAll(async () => {
  gymId = await createTestGym('Cancel plan of active set gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Cancel plan of active set other gym');
  await createTestMembership(otherGymId, 'admin');
  await db.query("INSERT IGNORE INTO charge_types (code, name, is_system) VALUES ('membership_fee','Membership Fee',1)").catch(() => {});
});
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('cancelling one plan of an Active set (#4471 stage 5)', () => {
  it('cancelling the further plan stops billing it and leaves the first plan running', async () => {
    const { owner, a, b, setId } = await twoPlanActiveSet();
    const res = await staff('delete', `/user-memberships/${b}`);
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    expect(await statusOf(a)).toBe('active');
    expect(['cancelled', 'active_cancel_at_period_end']).toContain(await statusOf(b));
    const set = await activeSet(owner);
    expect(set.id).not.toBe(setId);
    expect(set.billed).toEqual([a]);
    expect(set.membershipPlanId).toBe(await planOf(a));
  });

  it('cancelling the first plan leaves the further plan running and billed', async () => {
    const { owner, a, b } = await twoPlanActiveSet();
    const res = await staff('delete', `/user-memberships/${a}`);
    expect(res.status, JSON.stringify(res.body)).toBe(204);
    expect(await statusOf(b)).toBe('active');
    expect(['cancelled', 'active_cancel_at_period_end']).toContain(await statusOf(a));
    const set = await activeSet(owner);
    expect(set.billed).toEqual([b]);
    // The plan left is the version's first: the set names its Membership Plan.
    expect(set.membershipPlanId).toBe(await planOf(b));
  });

  it('the cancellation preview answers for the further plan as for the first', async () => {
    const { a, b } = await twoPlanActiveSet();
    const pa = await staff('get', `/user-memberships/${a}/cancellation-preview`);
    const pb = await staff('get', `/user-memberships/${b}/cancellation-preview`);
    expect(pa.status, JSON.stringify(pa.body)).toBe(200);
    expect(pb.status, JSON.stringify(pb.body)).toBe(200);
    expect(pa.body.ends_on).not.toBeNull();
    expect(pb.body.ends_on).toBe(pa.body.ends_on);
  });

  it('cancelling both plans one after the other leaves the owner with no billed plan', async () => {
    const { owner, a, b } = await twoPlanActiveSet();
    expect((await staff('delete', `/user-memberships/${b}`)).status).toBe(204);
    expect((await staff('delete', `/user-memberships/${a}`)).status).toBe(204);
    const set = await activeSet(owner);
    expect(set.billed).toEqual([]);
    expect(set.membershipPlanId).toBeNull();
  });

  it('is tenant-scoped: another gym cannot cancel the further plan', async () => {
    const { owner, a, b } = await twoPlanActiveSet();
    const res = await staff('delete', `/user-memberships/${b}`, otherGymId);
    expect(res.status).toBe(404);
    expect(await statusOf(b)).toBe('active');
    expect((await activeSet(owner)).billed).toEqual([a, b]);
  });
});
