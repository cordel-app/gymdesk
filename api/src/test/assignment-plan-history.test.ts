// #4479 — Plan History: `GET /user-memberships/:id/plan-history` lists the earlier versions of one
// assignment (the other plan snapshots of its anchor that a Product Set ran with), each with its
// own saved details, newest end first, and never the current version, a Draft nobody committed,
// or another assignment's versions.
//
// Versions are made the way the product makes them: *Apply new price to assigned plans* (#3890)
// supersedes the running Product Set and plan snapshot with a successor at the new price.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
let gymId: string;
let otherGymId: string;
let memberRoleGymId: string;

const api = (method: 'get' | 'post', path: string, gym = gymId) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const history = (umId: number, gym = gymId) => api('get', `/user-memberships/${umId}/plan-history`, gym);

beforeAll(async () => {
  gymId = await createTestGym('Plan History Gym');
  otherGymId = await createTestGym('Plan History Other Gym');
  memberRoleGymId = await createTestGym('Plan History Member Role Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  await createTestMembership(memberRoleGymId, 'member');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

/** A €50/month plan with a €20/month locker (10% Direct Discount) and a 20%-off-the-fee Promotion. */
async function setup() {
  const planName = `PH Plan ${uniq()}`;
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit, paid_periods)
     VALUES (?, ?, 'active', 'staff_only', '1', 12)`, [gymId, planName]);
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, 50, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  const lockerName = `PH Locker ${uniq()}`;
  const { insertId: locker } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, availability, is_system, tax_behavior)
     VALUES (?, ?, 'service', 20, 'EUR', 'month', 'active', 'available', 0, 'inclusive')`, [gymId, lockerName]);
  await db.query(
    `INSERT INTO membership_plan_periodical (gym_id, membership_plan_id, product_id, quantity, direct_adjustment_action, direct_adjustment_value)
     VALUES (?, ?, ?, 1, 'percentage_discount', 10)`, [gymId, planId, locker]);
  const promoName = `PH Promo ${uniq()}`;
  const { insertId: promoId } = await db.query(
    `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status, stackable, only_applicable_for_new_members, paid_months)
     VALUES (?, ?, '2026-01-01', '2099-12-31', 'active', 1, 0, 6)`, [gymId, promoName]);
  await db.query('INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)',
    [gymId, promoId, planId]);
  await db.query(
    `INSERT INTO promotion_membership_fee_benefits (gym_id, promotion_id, duration_months, enabled, action, value)
     VALUES (?, ?, NULL, 1, 'percentage_discount', 20)`, [gymId, promoId]);
  return { planId: Number(planId), planName, promoId: Number(promoId), lockerName };
}

async function newMember(name: string) {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `ph-${uniq()}@test.com`]);
  return Number(insertId);
}

async function assignAndCommit(planId: number, memberId: number, promoId: number): Promise<number> {
  const res = await api('post', `/membership-plans/${planId}/assign`).send({
    owner_member_id: memberId, beneficiary_member_ids: [memberId],
    starts_at: new Date().toISOString().slice(0, 10), promotion_ids: [promoId],
  });
  expect(res.status).toBe(201);
  expect((await api('post', `/user-memberships/${res.body.id}/activate`).send({})).status).toBe(200);
  return Number(res.body.id);
}

/** Moves the plan to a new price and applies it to every running assignment: one new version each. */
async function reprice(planId: number, price: number) {
  await db.query(`UPDATE membership_plan_prices SET status = 'inactive', valid_to = DATE_SUB(UTC_DATE(), INTERVAL 1 DAY)
                   WHERE membership_plan_id = ? AND status = 'active'`, [planId]);
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, ?, UTC_DATE(), 'active')`, [gymId, planId, price]);
  const res = await api('post', `/membership-plans/${planId}/pricing/apply-to-assigned-plans`);
  expect(res.status).toBe(200);
  expect(res.body.refused).toEqual([]);
}

/** Every plan snapshot of one assignment, with the status of the Product Sets linking it. */
async function snapshotsOf(umId: number) {
  const { rows } = await db.query<any>(
    `SELECT s.id, s.membership_fee_price, ps.status AS set_status
       FROM plan_snapshots s
       JOIN product_set_plan_snapshots j ON j.plan_snapshot_id = s.id
       JOIN product_sets ps ON ps.id = j.product_set_id
      WHERE s.gym_id = ? AND s.anchor_plan_snapshot_id = ? ORDER BY s.id`, [gymId, umId]);
  return rows;
}

describe('GET /user-memberships/:id/plan-history (#4479)', () => {
  it('is empty for an assignment that has only its current version', async () => {
    const s = await setup();
    const umId = await assignAndCommit(s.planId, await newMember('PH Single'), s.promoId);
    const res = await history(umId);
    expect(res.status).toBe(200);
    expect(res.body.entries).toEqual([]);
  });

  it('lists every earlier version of the assignment, newest end first, each as it was saved, and never the current one', async () => {
    const s = await setup();
    const memberId = await newMember('PH Owner');
    const umId = await assignAndCommit(s.planId, memberId, s.promoId);
    await reprice(s.planId, 70);
    await reprice(s.planId, 90);

    const all = await snapshotsOf(umId);
    const current = all.find((r: any) => r.set_status === 'active');
    expect(Number(current.membership_fee_price)).toBeCloseTo(90, 2);

    const res = await history(umId);
    expect(res.status).toBe(200);
    const entries = res.body.entries;
    // Two earlier versions, the one replaced last first.
    expect(entries.map((e: any) => Number(e.snapshot.membership_fee_price))).toEqual([70, 50]);
    expect(entries.map((e: any) => e.plan_snapshot_id)).not.toContain(Number(current.id));
    expect(entries.every((e: any) => e.status === 'superseded')).toBe(true);
    expect(entries[0].valid_until >= entries[1].valid_until).toBe(true);
    for (const e of entries) {
      expect(e.valid_from).not.toBeNull();
      expect(e.valid_until).not.toBeNull();
    }

    const [latest, oldest] = entries;
    // Plan information, beneficiaries and their relationship.
    expect(oldest.plan_name).toBe(s.planName);
    expect(oldest.membership_plan_id).toBe(s.planId);
    expect(oldest.members).toEqual([expect.objectContaining({ member_id: memberId, name: 'PH Owner', is_owner: true })]);
    // Billing configuration and the lines as saved, with their Direct Discount.
    expect(oldest.snapshot.recurring_billing_interval).toBe(1);
    expect(oldest.snapshot.recurring_billing_unit).toBe('month');
    expect(oldest.snapshot.paid_periods).toBe(12);
    expect(oldest.snapshot.periodical_benefits).toHaveLength(1);
    expect(oldest.snapshot.periodical_benefits[0].item_name).toBe(s.lockerName);
    expect(oldest.snapshot.periodical_benefits[0].direct_adjustment_action).toBe('percentage_discount');
    expect(Number(oldest.snapshot.periodical_benefits[0].direct_adjustment_value)).toBe(10);
    // The Promotion the version was agreed with.
    for (const e of [latest, oldest]) {
      expect(e.promotions.map((p: any) => p.promotion_id)).toEqual([s.promoId]);
      expect(e.promotions[0].can_reapply).toBe(false);
    }
  });

  it('shows a version as it was saved even after the current version changes', async () => {
    const s = await setup();
    const umId = await assignAndCommit(s.planId, await newMember('PH Frozen'), s.promoId);
    await reprice(s.planId, 60);
    const [before] = (await history(umId)).body.entries;
    expect(Number(before.snapshot.membership_fee_price)).toBeCloseTo(50, 2);

    // Editing the running version's own snapshot does not reach the history entry.
    const current = (await snapshotsOf(umId)).find((r: any) => r.set_status === 'active');
    await db.query('UPDATE plan_snapshots SET membership_fee_price = 123 WHERE id = ?', [current.id]);
    const [after] = (await history(umId)).body.entries;
    expect(after.plan_snapshot_id).toBe(before.plan_snapshot_id);
    expect(Number(after.snapshot.membership_fee_price)).toBeCloseTo(50, 2);
  });

  it("leaves out a Draft nobody committed and another assignment's versions", async () => {
    const s = await setup();
    const a = await assignAndCommit(s.planId, await newMember('PH A'), s.promoId);
    const b = await assignAndCommit(s.planId, await newMember('PH B'), s.promoId);
    await reprice(s.planId, 65);

    // An ⋮ → Edit Draft of A is a proposed change, not history.
    expect((await api('post', `/user-memberships/${a}/edit-draft`).send({})).status).toBe(201);

    const aSnapshots = new Set((await snapshotsOf(a)).map((r: any) => Number(r.id)));
    const bSnapshots = new Set((await snapshotsOf(b)).map((r: any) => Number(r.id)));
    const aEntries = (await history(a)).body.entries;
    const bEntries = (await history(b)).body.entries;
    expect(aEntries).toHaveLength(1);
    expect(bEntries).toHaveLength(1);
    expect(aSnapshots.has(aEntries[0].plan_snapshot_id)).toBe(true);
    expect(bSnapshots.has(bEntries[0].plan_snapshot_id)).toBe(true);
    expect(aEntries[0].members[0].name).toBe('PH A');
    expect(bEntries[0].members[0].name).toBe('PH B');
  });

  it('is tenant-scoped, needs auth and the Payments module', async () => {
    const s = await setup();
    const umId = await assignAndCommit(s.planId, await newMember('PH Scope'), s.promoId);
    expect((await history(umId, otherGymId)).status).toBe(404);
    expect((await history(99999999)).status).toBe(404);
    expect((await request.get(`/user-memberships/${umId}/plan-history`)).status).toBe(401);
    expect((await history(umId, memberRoleGymId)).status).toBe(403);
  });
});
