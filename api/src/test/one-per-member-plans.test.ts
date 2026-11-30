// #2607 stage 2 — One per Member reaches the Products a Membership Plan carries, and a member holding
// the Product through a plan is refused a purchase of it. #3629 stage 3 reverses the plan refusal for
// an Individual Product: the member's line is kept and marked `already_owned` (charged 0); a Replace
// does not count the plan it supersedes.

import { TEST_ASSIGNMENTS } from './assignmentReads';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { violatesOnePerMember } from '../api/one-per-member';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, insertTestPurchase, createTestMembership, request } from './helpers';

let gymId: string;
let planId: number;
let lockerId: number;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const today = () => new Date().toISOString().slice(0, 10);

const post = (path: string, body: object = {}) =>
  request.post(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);

async function member(): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'Opm Plan Member', `opm-plan-${uniq()}@test.com`]);
  return Number(insertId);
}

async function draftFor(memberId: number): Promise<number> {
  const res = await post('/user-memberships', { member_id: memberId, membership_plan_id: planId, starts_at: today() });
  expect(res.status).toBe(201);
  return Number(res.body.id);
}

/** The plan's One per Member lines on its current snapshot: member, quantity and the owned flag. */
async function ownedFlags(umId: number): Promise<Array<{ member_id: number; quantity: number; already_owned: number }>> {
  const { rows } = await db.query<any>(
    `SELECT l.assigned_member_id AS member_id, l.quantity, l.already_owned
       FROM plan_oneoff_snapshots l
      WHERE l.plan_snapshot_id = (SELECT MAX(s.id) FROM plan_snapshots s WHERE s.anchor_plan_snapshot_id = ?)
        AND l.product_id = ? ORDER BY l.id`, [umId, lockerId]);
  return rows.map((r: any) => ({ member_id: Number(r.member_id), quantity: Number(r.quantity), already_owned: Number(r.already_owned) }));
}

async function status(umId: number): Promise<string> {
  const { rows } = await db.query<any>(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [umId]);
  return rows[0].status;
}

beforeAll(async () => {
  gymId = await createTestGym('One Per Member Plans Gym');
  await createTestMembership(gymId, 'admin');
  const p = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, enrollment_status, is_system, one_per_member, created_by)
     VALUES (?, 'Locker OPM Plan', 'fee', 10, 'EUR', 'once', 'active', 'public', 0, 1, 'test')`, [gymId]);
  lockerId = Number(p.insertId);
  const plan = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status)
     VALUES (?, ?, 'active', 'public')`, [gymId, `Opm-Plan-${uniq()}`]);
  planId = Number(plan.insertId);
  await db.query(
    `INSERT INTO membership_plan_oneoff (gym_id, membership_plan_id, product_id, quantity, mandatory) VALUES (?, ?, ?, 1, 1)`,
    [gymId, planId, lockerId]);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('One per Member on Membership Plans', () => {
  it('activates a plan that carries a Product the member already bought, the line marked already owned', async () => {
    const m = await member();
    await insertTestPurchase(
      `INSERT INTO member_products_oneoff_snapshot
         (gym_id, member_id, product_id, status, product_name, product_type, billing_frequency, amount, currency, created_by)
       VALUES (?, ?, ?, 'active', 'Locker OPM Plan', 'fee', 'once', 10, 'EUR', 'test')`, [gymId, m, lockerId]);
    const umId = await draftFor(m);
    const res = await post(`/user-memberships/${umId}/activate`, { confirm: true });
    expect(res.status).toBeLessThan(300);
    expect(await status(umId)).toBe('active');
    expect(await ownedFlags(umId)).toEqual([{ member_id: m, quantity: 1, already_owned: 1 }]);
  });

  it('a plan gives the Product once: a second plan added beside it is free, a replacement is charged', async () => {
    const m = await member();
    const first = await draftFor(m);
    expect((await post(`/user-memberships/${first}/activate`, { confirm: true })).status).toBeLessThan(300);
    expect(await status(first)).toBe('active');
    expect(await ownedFlags(first)).toEqual([{ member_id: m, quantity: 1, already_owned: 0 }]);

    // Holding it through the plan blocks buying it.
    expect(await violatesOnePerMember(db, gymId, m, lockerId)).toBe(true);

    // The Draft beside the live plan already reads its line as owned.
    const second = await draftFor(m);
    expect(await ownedFlags(second)).toEqual([{ member_id: m, quantity: 1, already_owned: 1 }]);

    const replace = await post(`/user-memberships/${second}/activate`, { on_conflict: 'replace' });
    expect(replace.status).toBeLessThan(300);
    expect(await status(second)).toBe('active');
    expect(await status(first)).toBe('superseded');
    // The plan it replaced no longer holds the Product, so the replacement's line is charged.
    expect(await ownedFlags(second)).toEqual([{ member_id: m, quantity: 1, already_owned: 0 }]);
  });

  it('a member with no holding activates the plan', async () => {
    const m = await member();
    const umId = await draftFor(m);
    expect((await post(`/user-memberships/${umId}/activate`, { confirm: true })).status).toBeLessThan(300);
    expect(await status(umId)).toBe('active');
  });
});
