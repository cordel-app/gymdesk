// #4471 stage 12 — the assignment a Promotion's New Member check leaves out of the Member's history
// (`assignmentBeingEdited()`) is the one the *targeted* plan's own snapshot names, never the set's first
// plan's. Before this stage it was read as "the set's assignment, else its predecessor's", both through the
// set's first plan: a Draft whose first plan links the running plan unchanged and that adds a further plan
// of its own read the further plan as the edit of the running plan, so a Member with a live plan was
// judged new and took a New Members Only Promotion on the further plan.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { applyPromotionToProductSet, assignmentBeingEdited } from '../api/membership-promotions';
import { NEW_MEMBERS_ONLY_ERROR } from '../api/new-member-eligibility';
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
     VALUES (?, ?, 'active', 'public', '1', NULL, 6, 0, 0)`, [gymId, `PEA-Plan-${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return Number(insertId);
}

/**
 * `owner` holds a running plan A (an Active set). A Draft of that set links A's snapshot unchanged as its
 * first plan and carries a further plan B of its own (its own assignment, anchored on itself).
 */
async function draftWithFurtherPlan() {
  const { insertId: owner } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'PEA Owner', `pea-${uniq()}@t.com`]);
  const res = await staff(`/membership-plans/${await plan(30)}/assign`).send({
    owner_member_id: owner, beneficiary_member_ids: [owner], starts_at: TODAY, promotion_ids: [],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const a = Number(res.body.id);
  const act = await staff(`/user-memberships/${a}/activate`).send({ on_conflict: 'add' });
  expect(act.status, JSON.stringify(act.body)).toBe(200);
  const { rows: sets } = await db.query<any>(
    "SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'", [gymId, owner]);
  const activeId = Number(sets[0].id);
  const { rows: aSnap } = await db.query<any>(
    `SELECT j.plan_snapshot_id AS id FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
      WHERE j.product_set_id = ? AND s.anchor_plan_snapshot_id = ? AND j.entitlement_only = 0`, [activeId, a]);
  const planB = await plan(50);
  const { insertId: draftId } = await db.query(
    `INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at, previous_product_set_id, membership_plan_id)
     VALUES (?, ?, 'in_cart', ?, ?, (SELECT membership_plan_id FROM plan_snapshots WHERE id = ?))`,
    [gymId, owner, TODAY, activeId, aSnap[0].id]);
  await db.query('INSERT INTO product_set_plan_snapshots (product_set_id, plan_snapshot_id) VALUES (?, ?)', [draftId, aSnap[0].id]);
  const { insertId: b } = await db.query(
    `INSERT INTO plan_snapshots (gym_id, member_id, membership_plan_id, status, starts_at)
     VALUES (?, ?, ?, 'in_cart', ?)`, [gymId, owner, planB, TODAY]);
  await db.query('UPDATE plan_snapshots SET anchor_plan_snapshot_id = id WHERE id = ?', [b]);
  await db.query('INSERT INTO product_set_plan_snapshots (product_set_id, plan_snapshot_id) VALUES (?, ?)', [draftId, b]);
  return { owner: Number(owner), a, aSnapshot: Number(aSnap[0].id), draftId: Number(draftId), b: Number(b), planB };
}

beforeAll(async () => {
  gymId = await createTestGym('Promotion edited assignment per plan gym');
  await createTestMembership(gymId, 'admin');
  await db.query("INSERT IGNORE INTO charge_types (code, name, is_system) VALUES ('membership_fee','Membership Fee',1)").catch(() => {});
});
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('a Promotion reads the assignment of the plan it is applied to (#4471 stage 12)', () => {
  it('the further plan is its own assignment; the linked plan still continues the running one', async () => {
    const { a, aSnapshot, draftId, b } = await draftWithFurtherPlan();
    const [further, linked] = await db.transaction(async (tx) => [
      await assignmentBeingEdited(tx, draftId, b),
      await assignmentBeingEdited(tx, draftId, aSnapshot),
    ]);
    expect(further).toBe(b);
    expect(linked).toBe(a);
  });

  it('answers for no plan of its own choosing when a cart holding several names none (#4881)', async () => {
    const { draftId } = await draftWithFurtherPlan();
    await expect(db.transaction((tx) => assignmentBeingEdited(tx, draftId))).rejects.toMatchObject({ status: 409 });
  });

  it('a new plan is the edit of a running one only when the cart leaves exactly that one out (#4881)', async () => {
    const { a, aSnapshot, draftId, b } = await draftWithFurtherPlan();
    // B names no assignment yet: a plan just written into the cart.
    await db.query('UPDATE plan_snapshots SET anchor_plan_snapshot_id = NULL WHERE id = ?', [b]);
    const edited = () => db.transaction((tx) => assignmentBeingEdited(tx, draftId, b));
    // Beside the running plan it replaces nothing, even when it is the first plan of the cart.
    expect(await edited()).toBeNull();
    await db.query('DELETE FROM product_set_plan_snapshots WHERE product_set_id = ? AND plan_snapshot_id = ?', [draftId, aSnapshot]);
    await db.query('INSERT INTO product_set_plan_snapshots (product_set_id, plan_snapshot_id) VALUES (?, ?)', [draftId, aSnapshot]);
    expect(await edited()).toBeNull();
    // Without it, it takes its place.
    await db.query('DELETE FROM product_set_plan_snapshots WHERE product_set_id = ? AND plan_snapshot_id = ?', [draftId, aSnapshot]);
    expect(await edited()).toBe(a);
  });

  it('a Member with a live plan takes no New Members Only Promotion on a further plan of the cart', async () => {
    const { draftId, b, planB } = await draftWithFurtherPlan();
    const { insertId: promoId } = await db.query(
      `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status, stackable, only_applicable_for_new_members, paid_months)
       VALUES (?, ?, '2026-01-01', '2099-12-31', 'active', 1, 1, 6)`, [gymId, `PEA Promo ${uniq()}`]);
    await db.query('INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)',
      [gymId, promoId, planB]);
    await expect(db.transaction((tx) => applyPromotionToProductSet(tx, gymId, 'test', draftId, Number(promoId), { planSnapshotId: b })))
      .rejects.toMatchObject({ status: 400, message: NEW_MEMBERS_ONLY_ERROR });
  });
});
