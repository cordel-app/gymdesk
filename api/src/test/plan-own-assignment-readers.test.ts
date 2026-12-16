// #4471 stage 11 — a plan of a Product Set is read as its own assignment (its snapshot's
// `anchor_plan_snapshot_id`), never as the set's first plan's. Before this stage three readers fell back
// to the set's first plan when a snapshot named no assignment of its own: the beneficiaries of an
// assignment (`ASSIGNMENT_BENEFICIARIES`), the lifecycle the snapshot sync writes onto each snapshot of
// the set, and the assignment *My Plans* joins to each plan row. A further plan of a multi-plan set that
// names no assignment was therefore read as the first plan: its beneficiaries replaced the first plan's,
// and the first plan's pause was written onto it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { ASSIGNMENT_BENEFICIARIES } from '../domain/assignmentBeneficiaries';
import { syncPlanSnapshot } from '../api/plan-snapshot-sync';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const staff = (path: string) => request.post(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, 6, 0, 0)`, [gymId, `POA-Plan-${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return Number(insertId);
}
async function member(name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, name, `poa-${uniq()}@t.com`]);
  return Number(insertId);
}

/**
 * An Active Product Set of `owner` whose first plan is an assignment and whose further plan is a
 * snapshot that names no assignment, linked after it. Returns the set, the assignment and the
 * unanchored snapshot.
 */
async function setWithUnanchoredFurtherPlan(owner: number, other: number) {
  const res = await staff(`/membership-plans/${await plan(30)}/assign`).send({
    owner_member_id: owner, beneficiary_member_ids: [owner], starts_at: TODAY, promotion_ids: [],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const a = Number(res.body.id);
  const act = await staff(`/user-memberships/${a}/activate`).send({ on_conflict: 'add' });
  expect(act.status, JSON.stringify(act.body)).toBe(200);
  const { rows: sets } = await db.query<any>(
    "SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'", [gymId, owner]);
  const setId = Number(sets[0].id);
  const { insertId: snap } = await db.query(
    `INSERT INTO plan_snapshots (gym_id, member_id, membership_plan_id, status, starts_at)
     VALUES (?, ?, ?, 'active', ?)`, [gymId, owner, await plan(50), TODAY]);
  await db.query('INSERT INTO product_set_plan_snapshots (product_set_id, plan_snapshot_id) VALUES (?, ?)', [setId, snap]);
  await db.query('INSERT INTO plan_snapshot_beneficiaries (gym_id, plan_snapshot_id, member_id, is_owner) VALUES (?, ?, ?, 0)',
    [gymId, snap, other]);
  return { setId, a, snap: Number(snap) };
}

beforeAll(async () => {
  gymId = await createTestGym('Plan own assignment readers gym');
  await createTestMembership(gymId, 'admin');
  await db.query("INSERT IGNORE INTO charge_types (code, name, is_system) VALUES ('membership_fee','Membership Fee',1)").catch(() => {});
});
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('a further plan that names no assignment is not read as the first plan (#4471 stage 11)', () => {
  it('the first plan\'s beneficiaries are its own snapshot\'s, not the further plan\'s', async () => {
    const owner = await member('POA Owner');
    const other = await member('POA Other');
    const { a } = await setWithUnanchoredFurtherPlan(owner, other);
    const { rows } = await db.query<any>(
      `SELECT umm.member_id FROM ${ASSIGNMENT_BENEFICIARIES} umm WHERE umm.gym_id = ? AND umm.user_membership_id = ?`,
      [gymId, a]);
    expect(rows.map((r: any) => Number(r.member_id))).toEqual([owner]);
  });

  it('the snapshot sync does not write the first plan\'s pause onto the further plan', async () => {
    const owner = await member('POA Paused Owner');
    const other = await member('POA Paused Other');
    const { setId, a, snap } = await setWithUnanchoredFurtherPlan(owner, other);
    await db.query("UPDATE plan_snapshots SET assignment_status = 'paused' WHERE id = ? AND gym_id = ?", [a, gymId]);
    await db.transaction((tx) => syncPlanSnapshot(tx, gymId, setId));
    const { rows } = await db.query<any>('SELECT id, status FROM plan_snapshots WHERE id IN (?, ?) ORDER BY id', [a, snap]);
    const status = new Map(rows.map((r: any) => [Number(r.id), r.status]));
    expect(status.get(a)).toBe('paused');
    expect(status.get(snap)).toBe('active');
  });
});
