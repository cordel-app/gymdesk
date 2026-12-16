import { TEST_ASSIGNMENTS } from './assignmentReads';
import { insertRecurringLine } from '../api/recurring-line-writer';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { productSetFirstCarriedAssignmentSql } from '../domain/planAssignments';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, legacyChildQuery } from './helpers';
import { createDraft, addCoverage, cancelInFlight } from '../api/product-sets';
import { activateWithEvents, addPlanSnapshotToProductSet } from '../api/product-set-configuration';
import { ensureRecurringDraft } from '../api/recurring-purchase-draft';
import { applyPromotionToProductSet, fetchAppliedPromotions } from '../api/membership-promotions';
import { revokePromotionMutator } from '../api/product-set-bridge';

let gymId: string;
let planId: number;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const actor = { name: 'T', type: 'staff' };

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'M', `own-${uniq()}@example.com`]);
  return insertId;
}
async function promotion(appliesTo: 'membership_plan' | 'product' = 'membership_plan', productId?: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status, stackable,
                             only_applicable_for_new_members, paid_months, applies_to)
     VALUES (?, ?, '2020-01-01', '2099-12-31', 'active', 1, 0, 12, ?)`, [gymId, `Promo-${uniq()}`, appliesTo]);
  if (appliesTo === 'membership_plan') {
    await db.query('INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)',
      [gymId, insertId, planId]);
    await db.query(
      `INSERT INTO promotion_membership_fee_benefits (gym_id, promotion_id, duration_months, enabled, action, value)
       VALUES (?, ?, NULL, 1, 'percentage_discount', 10)`, [gymId, insertId]);
  } else {
    await db.query(
      `INSERT INTO promotion_oneoff (gym_id, promotion_id, product_id, quantity) VALUES (?, ?, ?, 1)`,
      [gymId, insertId, productId]);
  }
  return Number(insertId);
}
/** Commits a Draft carrying `promotionIds` as a new version, returning its set id. */
async function commit(owner: number, promotionIds: number[]): Promise<number> {
  return db.transaction(async (tx) => {
    const d = await createDraft(tx, { gymId, ownerMemberId: owner, membershipPlanId: planId, startsAt: TODAY, actor });
    if (d.kind !== 'created') throw new Error(d.kind);
    await addPlanSnapshotToProductSet(tx, { gymId, productSetId: d.productSet.id, membershipPlanId: planId, membershipFeePrice: 30, startsAt: TODAY });
    for (const p of promotionIds) await applyPromotionToProductSet(tx, gymId, 'T', d.productSet.id, p);
    await addCoverage(tx, { gymId, productSetId: d.productSet.id, memberId: owner, isOwner: true });
    const out = await activateWithEvents(tx, { gymId, productSetId: d.productSet.id, today: TODAY });
    if (out.kind !== 'ok') throw new Error(out.kind);
    return d.productSet.id;
  });
}
async function assignmentOf(setId: number): Promise<number> {
  const { rows } = await db.query<any>(`SELECT ${productSetFirstCarriedAssignmentSql('product_sets')} AS user_membership_id FROM product_sets WHERE id = ?`, [setId]);
  return Number(rows[0].user_membership_id);
}
const names = async (umId: number) => (await fetchAppliedPromotions(gymId, umId)).filter((a: any) => a.status === 'applied').map((a: any) => a.promotion_id);
async function draftFrom(owner: number): Promise<number> {
  return db.transaction(async (tx) => {
    const out = await ensureRecurringDraft(tx, { gymId, memberId: owner, actor, today: TODAY });
    if (out.kind !== 'ok') throw new Error(out.kind);
    return out.productSetId;
  });
}

beforeAll(async () => {
  gymId = await createTestGym('Promo ownership gym');
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', '1')`, [gymId, `Own-${uniq()}`]);
  planId = Number(insertId);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 30, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, planId]);
});
afterAll(async () => {
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('a Membership Plan Promotion application is the assignment\'s (#1995)', () => {
  it('is owned by the assignment it was applied to, with its own grant snapshot', async () => {
    const owner = await member();
    const promo = await promotion();
    const um = await assignmentOf(await commit(owner, [promo]));
    const { rows } = await legacyChildQuery(
      'SELECT user_membership_id, product_set_id, snapshot FROM user_membership_promotions WHERE user_membership_id = ?', [um]);
    expect(rows.length).toBe(1);
    expect(rows[0].snapshot).toBeTruthy();
    expect(await names(um)).toEqual([promo]);
  });

  it('a successor Draft reads the running plan\'s applications; editing it leaves the current assignment untouched', async () => {
    const owner = await member();
    const promo = await promotion();
    const um = await assignmentOf(await commit(owner, [promo]));
    const draftId = await draftFrom(owner);
    const { rows: copies } = await legacyChildQuery(
      'SELECT id, user_membership_id FROM user_membership_promotions WHERE product_set_id = ?', [draftId]);
    // #3026 stage 3d-1: the Draft links the running plan's snapshot, so it reads the very same
    // application row; removing it in the Draft acts on the Draft's own copy of the plan.
    expect(copies.length).toBe(1);
    expect(Number(copies[0].user_membership_id)).toBe(um);
    await db.transaction(async (tx) => {
      const r = await revokePromotionMutator(promo, 'T')(tx, { id: draftId, gym_id: gymId } as any);
      expect('ok' in r).toBe(true);
    });
    expect(await names(um)).toEqual([promo]);
  });

  it('a cancelled payment leaves the previous assignment intact and a retry does not duplicate snapshots', async () => {
    const owner = await member();
    const promo = await promotion();
    const um = await assignmentOf(await commit(owner, [promo]));
    const first = await draftFrom(owner);
    await db.transaction(async (tx) => { await cancelInFlight(tx, gymId, first); });
    expect(await names(um)).toEqual([promo]);
    const { rows: st } = await db.query<any>(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [um]);
    expect(st[0].status).toBe('active');
    const second = await draftFrom(owner);
    const { rows: copies } = await legacyChildQuery(
      'SELECT id FROM user_membership_promotions WHERE product_set_id = ?', [second]);
    expect(copies.length).toBe(1);
  });

  it('activation of a version that leaves the plan unchanged keeps the assignment and its applications (M4b-3)', async () => {
    const owner = await member();
    const promo = await promotion();
    const v1 = await commit(owner, [promo]);
    const umV1 = await assignmentOf(v1);
    const draftId = await draftFrom(owner);
    await db.transaction(async (tx) => {
      const out = await activateWithEvents(tx, { gymId, productSetId: draftId, today: TODAY });
      if (out.kind !== 'ok') throw new Error(out.kind);
    });
    // Until M4b-3 every successor opened its own assignment; the plan here is the predecessor's own
    // snapshot (linked, not copied), so its assignment continues and the successor's copies are its.
    const umV2 = await assignmentOf(draftId);
    expect(umV2).toBe(umV1);
    expect(await names(umV1)).toEqual([promo]);
    const { rows: own } = await legacyChildQuery(
      'SELECT product_set_id, status FROM user_membership_promotions WHERE user_membership_id = ?', [umV1]);
    // #3026 stage 3d-1: both versions link one plan snapshot, whose one application stands.
    expect(own.map((r: any) => [Number(r.product_set_id), r.status]).sort()).toEqual([[v1, 'applied'], [draftId, 'applied']].sort());
    const { rows: kept } = await legacyChildQuery(
      'SELECT promotion_id, status, user_membership_id, snapshot IS NOT NULL AS has_snapshot FROM user_membership_promotions WHERE product_set_id = ?', [v1]);
    expect(kept.map((r: any) => [Number(r.promotion_id), r.status, Number(r.user_membership_id), Number(r.has_snapshot)])).toEqual([[promo, 'applied', umV1, 1]]);
    const { rows } = await db.query<any>(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [umV1]);
    expect(rows[0].status).toBe('active');
  });

  it('keeps the agreed terms when the catalogue Promotion is later edited or soft-deleted', async () => {
    const owner = await member();
    const promo = await promotion();
    const um = await assignmentOf(await commit(owner, [promo]));
    await db.query("UPDATE promotions SET name = 'Renamed', lifecycle_status = 'inactive', deleted_at = UTC_TIMESTAMP() WHERE id = ?", [promo]);
    const apps = await fetchAppliedPromotions(gymId, um);
    expect(apps.length).toBe(1);
    expect(apps[0].snapshot?.name ?? apps[0].promotion_name).toMatch(/^Promo-/);
  });

  it('a Product-target application stays keyed by the version and never joins a plan assignment', async () => {
    const owner = await member();
    const { insertId: productId } = await db.query(
      `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, availability, is_system)
       VALUES (?, ?, 'service', 10, 'EUR', 'month', 'active', 'available', 0)`, [gymId, `P-${uniq()}`]);
    const productPromo = await promotion('product', Number(productId));
    const planPromo = await promotion();
    const setId = await db.transaction(async (tx) => {
      const d = await createDraft(tx, { gymId, ownerMemberId: owner, membershipPlanId: planId, startsAt: TODAY, actor });
      if (d.kind !== 'created') throw new Error(d.kind);
      await addPlanSnapshotToProductSet(tx, { gymId, productSetId: d.productSet.id, membershipPlanId: planId, membershipFeePrice: 30, startsAt: TODAY });
      await applyPromotionToProductSet(tx, gymId, 'T', d.productSet.id, planPromo);
      const lineId = await insertRecurringLine(tx, {
        gymId, productSetId: d.productSet.id, productId: Number(productId), quantity: 1, startsAt: TODAY, origin: 'admin', assignedMemberId: owner,
      });
      await applyPromotionToProductSet(tx, gymId, 'T', d.productSet.id, productPromo, { productTarget: true, lineId: lineId! });
      await addCoverage(tx, { gymId, productSetId: d.productSet.id, memberId: owner, isOwner: true });
      const out = await activateWithEvents(tx, { gymId, productSetId: d.productSet.id, today: TODAY });
      if (out.kind !== 'ok') throw new Error(out.kind);
      return d.productSet.id;
    });
    const um = await assignmentOf(setId);
    expect(await names(um)).toEqual([planPromo]);
    const { rows } = await legacyChildQuery(
      'SELECT user_membership_id FROM user_membership_promotions WHERE product_set_id = ? AND promotion_id = ?', [setId, productPromo]);
    expect(rows.length).toBe(1);
    expect(rows[0].user_membership_id).toBeNull();
  });
});
