/**
 * #2125 M6b-36 / #4471 stage 1 — a Product Set carries the assignment of every plan snapshot it links
 * (`setCarriesAssignmentRowSql()`): there is no stored link (`projects_assignment` was dropped by
 * migration 572) and no assignment is primary by a marker. The readers that still want one assignment
 * per set read the set's primary plan (`productSetPrimaryAssignmentSql()`) until #4471 stage 3.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { productSetPrimaryAssignmentSql, productSetOfLegacyAssignmentSql, productSetLegacyAssignmentIdSql, setCarriesAssignmentRowSql } from '../domain/planAssignments';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';
import { createDraft, addCoverage } from '../api/product-sets';
import { activateWithEvents, addPlanSnapshotToProductSet } from '../api/product-set-configuration';
import { openAssignmentOnSet, openAssignmentOnSnapshot } from '../api/plan-assignment-sync';

let gymId: string;
let planId: number;
let secondPlanId: number;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const actor = { name: 'T', type: 'staff' };

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'M', `ps-rekey-${uniq()}@example.com`]);
  return Number(insertId);
}
async function plan(name: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', '1')`, [gymId, `${name}-${uniq()}`]);
  const id = Number(insertId);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 30, '2020-01-01', 'active')`, [gymId, id]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, id]);
  return id;
}
/** Commits a first version for `owner`, returning its set id. */
async function commit(owner: number): Promise<number> {
  return db.transaction(async (tx) => {
    const d = await createDraft(tx, { gymId, ownerMemberId: owner, membershipPlanId: planId, startsAt: TODAY, actor });
    if (d.kind !== 'created') throw new Error(d.kind);
    await addPlanSnapshotToProductSet(tx, { gymId, productSetId: d.productSet.id, membershipPlanId: planId, membershipFeePrice: 30, startsAt: TODAY });
    await addCoverage(tx, { gymId, productSetId: d.productSet.id, memberId: owner, isOwner: true });
    const out = await activateWithEvents(tx, { gymId, productSetId: d.productSet.id, today: TODAY });
    if (out.kind !== 'ok') throw new Error(out.kind);
    return d.productSet.id;
  });
}
async function anchorOf(um: number): Promise<number> {
  const { rows } = await db.query<any>(
    'SELECT MIN(id) AS a FROM plan_snapshots WHERE gym_id = ? AND anchor_plan_snapshot_id = ?', [gymId, um]);
  return Number(rows[0].a);
}
async function setOf(setId: number): Promise<{ um: number | null; key: number | null }> {
  const { rows } = await db.query<any>(`SELECT ${productSetLegacyAssignmentIdSql('product_sets')} AS user_membership_id, ${productSetPrimaryAssignmentSql('product_sets')} AS plan_assignment_id FROM product_sets WHERE id = ?`, [setId]);
  const n = (v: unknown) => (v == null ? null : Number(v));
  return { um: n(rows[0].user_membership_id), key: n(rows[0].plan_assignment_id) };
}
/** The sets carrying assignment `um` on any of their plans (`setCarriesAssignmentRowSql()`). */
async function setsCarrying(um: number): Promise<number[]> {
  const { rows } = await db.query<any>(
    `SELECT DISTINCT ps.id FROM product_sets ps
       JOIN product_set_plan_snapshots j ON j.product_set_id = ps.id
       JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
      WHERE ps.gym_id = ? AND s.anchor_plan_snapshot_id = ? AND ${setCarriesAssignmentRowSql('j', 'ps')} ORDER BY ps.id`, [gymId, um]);
  return rows.map((r: any) => Number(r.id));
}
/** Adds a further plan to the In Cart Draft `setId` and opens its own assignment on it. */
async function addPlanAssignment(setId: number, membershipPlanId: number): Promise<number> {
  return db.transaction(async (tx) => {
    const added = await addPlanSnapshotToProductSet(tx, { gymId, productSetId: setId, membershipPlanId, membershipFeePrice: 30, startsAt: TODAY });
    return openAssignmentOnSnapshot(tx, gymId, setId, added);
  });
}

beforeAll(async () => {
  gymId = await createTestGym('Product set re-key gym');
  await createTestMembership(gymId, 'admin');
  planId = await plan('PsRekey');
  secondPlanId = await plan('PsRekey2');
});
afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('#2125 M6b-36 / #4471: a Product Set carries the assignments of the plans it links', () => {
  it('a committed version takes the anchor of the assignment it projects', async () => {
    const setId = await commit(await member());
    const { um, key } = await setOf(setId);
    expect(um).not.toBeNull();
    expect(key).toBe(await anchorOf(um!));
  });

  it('an uncommitted Draft that projects nothing is linked to no assignment', async () => {
    const owner = await member();
    const setId = await db.transaction(async (tx) => {
      const d = await createDraft(tx, { gymId, ownerMemberId: owner, membershipPlanId: planId, startsAt: TODAY, actor });
      if (d.kind !== 'created') throw new Error(d.kind);
      return d.productSet.id;
    });
    expect(await setOf(setId)).toEqual({ um: null, key: null });
  });

  it('the Admin assignment flow (Draft, activate, assign a new plan, activate) keeps each set on its own assignment', async () => {
    const owner = await member();
    const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    const first = await auth(request.post('/user-memberships'))
      .send({ member_id: owner, membership_plan_id: planId, starts_at: TODAY });
    expect(first.status).toBe(201);
    const { rows: drafts } = await db.query<any>(
      `SELECT id FROM product_sets WHERE gym_id = ? AND ${productSetOfLegacyAssignmentSql('?', 'product_sets')}`, [gymId, first.body.id]);
    expect(await setOf(Number(drafts[0].id))).toEqual({ um: Number(first.body.id), key: await anchorOf(first.body.id) });
    expect((await auth(request.post(`/user-memberships/${first.body.id}/activate`)).send({})).status).toBe(200);
    const second = await auth(request.post(`/user-memberships/${first.body.id}/assign-new-plan`))
      .send({ membership_plan_id: secondPlanId, starts_at: TODAY });
    expect(second.status).toBe(201);
    expect((await auth(request.post(`/user-memberships/${second.body.id}/activate`)).send({ on_conflict: 'replace' })).status).toBe(200);
    const { rows: active } = await db.query<any>(
      "SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'", [gymId, owner]);
    expect((await setOf(Number(active[0].id))).um).toBe(Number(second.body.id));
    expect(await setsCarrying(Number(second.body.id))).toContain(Number(active[0].id));
  });

  it('a plain Draft linking the running plan\'s snapshot unchanged is not linked to its assignment', async () => {
    const owner = await member();
    const active = await commit(owner);
    const { um } = await setOf(active);
    const draftId = await db.transaction(async (tx) => {
      const d = await createDraft(tx, { gymId, ownerMemberId: owner, membershipPlanId: planId, startsAt: TODAY, actor });
      if (d.kind !== 'created') throw new Error(d.kind);
      await tx.query(
        `INSERT INTO product_set_plan_snapshots (product_set_id, plan_snapshot_id)
         SELECT ?, plan_snapshot_id FROM product_set_plan_snapshots WHERE product_set_id = ?`, [d.productSet.id, active]);
      return d.productSet.id;
    });
    expect(await setOf(draftId)).toEqual({ um: null, key: null });
    expect((await setOf(active)).um).toBe(um);
  });

  it('a set with no plan carries no assignment', async () => {
    const owner = await member();
    const setId = await db.transaction(async (tx) => {
      const d = await createDraft(tx, { gymId, ownerMemberId: owner, membershipPlanId: null, startsAt: TODAY, actor });
      if (d.kind !== 'created') throw new Error(d.kind);
      return d.productSet.id;
    });
    expect(await setOf(setId)).toEqual({ um: null, key: null });
  });

  it('a set holding two plans carries both assignments, each found by its own anchor', async () => {
    const owner = await member();
    const { setId, first } = await db.transaction(async (tx) => {
      const d = await createDraft(tx, { gymId, ownerMemberId: owner, membershipPlanId: planId, startsAt: TODAY, actor });
      if (d.kind !== 'created') throw new Error(d.kind);
      await addPlanSnapshotToProductSet(tx, { gymId, productSetId: d.productSet.id, membershipPlanId: planId, membershipFeePrice: 30, startsAt: TODAY });
      return { setId: d.productSet.id, first: await openAssignmentOnSet(tx, gymId, d.productSet.id) };
    });
    const second = await addPlanAssignment(setId, secondPlanId);
    expect(second).not.toBe(first);
    expect(await setsCarrying(first)).toEqual([setId]);
    expect(await setsCarrying(second)).toEqual([setId]);
    // Each assignment keeps its own identity: the snapshot it lives on names it, not the other.
    const { rows } = await db.query<any>(
      `SELECT s.anchor_plan_snapshot_id AS a FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
        WHERE j.product_set_id = ? ORDER BY j.id`, [setId]);
    expect(rows.map((r: any) => Number(r.a))).toEqual([first, second]);
  });

  it('a set that is not yet Active does not carry a further plan it shares with the running set', async () => {
    const owner = await member();
    const active = await commit(owner);
    const { um } = await setOf(active);
    const draftId = await db.transaction(async (tx) => {
      const d = await createDraft(tx, { gymId, ownerMemberId: owner, membershipPlanId: planId, startsAt: TODAY, actor });
      if (d.kind !== 'created') throw new Error(d.kind);
      await addPlanSnapshotToProductSet(tx, { gymId, productSetId: d.productSet.id, membershipPlanId: secondPlanId, membershipFeePrice: 30, startsAt: TODAY });
      await openAssignmentOnSet(tx, gymId, d.productSet.id);
      await tx.query(
        `INSERT INTO product_set_plan_snapshots (product_set_id, plan_snapshot_id)
         SELECT ?, plan_snapshot_id FROM product_set_plan_snapshots WHERE product_set_id = ?`, [d.productSet.id, active]);
      return d.productSet.id;
    });
    // The Draft's own plan is its assignment; the running plan it links unchanged stays the Active set's.
    expect(await setsCarrying(um!)).toEqual([active]);
    expect((await setOf(draftId)).um).not.toBe(um);
    expect((await setOf(draftId)).um).not.toBeNull();
  });
});
