// #635 stage 7 — the Promotions an Assigned Plan was agreed with, read from
// the application's own snapshot (§16).
//
// Two things are proven here, over the full Express + MySQL stack:
//   1. What the Assigned Plan card shows about an applied Promotion — who
//      applied it, how it reads today, and the Products it granted at
//      the prices agreed — comes from the application, never from the
//      Promotion's current definition.
//   2. What it *charges* does too: the fee resolution reads each
//      application's Membership Fee Benefit out of its snapshot, so editing
//      the Promotion between two recomputations can no longer reprice an
//      assignment that already exists (§13/§16).
//
// Fixtures are inserted directly; the HTTP API is only used for the action
// under test (CLAUDE.md).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request, legacyChildQuery, createTestDraftAssignment, activateTestAssignment, confirmTestDraftPromotions } from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

/**
 * A gym-owned Product. No `charge_type_id`: that column is unique per
 * gym (one row per system charge type), so every item a test needs alongside
 * another one is a plain gym item, named and typed in its own right.
 */
async function createProduct(
  gymId: string, name: string, type: string, amount: number, frequency: string | null,
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products
       (gym_id, name, type, amount, currency, billing_frequency, status, availability, is_system)
     VALUES (?, ?, ?, ?, 'EUR', ?, 'active', 'available', 0)`,
    [gymId, name, type, amount, frequency],
  );
  return insertId;
}

async function createPlan(gymId: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'staff_only', '1')`,
    [gymId, `APP-Plan-${uniq()}`],
  );
  return insertId;
}

async function createMember(gymId: string): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'APP Member', `app-${uniq()}@test.com`],
  );
  return insertId;
}

async function createAssignment(gymId: string, planId: number, basePrice = 100): Promise<number> {
  const memberId = await createMember(gymId);
  // #1863: a Plan Promotion applies only to a plan added in a Draft.
  return createTestDraftAssignment(gymId, memberId, planId, { config: { base_price: basePrice } });
}

/**
 * `freeMonths` is an option because it decides whether the Promotion's own
 * Membership Fee Benefit is even reachable on the date being priced: inside a
 * Promotion's Free Period the fee is *waived*, and the Promotion outranks
 * everything else (#635 §7, the thread's Q2 answer). The pricing cases below
 * therefore ask for 0 free months, so the date they price falls in the paid
 * period where the benefit's own action is what shows.
 */
async function createPromotion(
  gymId: string, name: string,
  opts: { stackable?: boolean; endsAt?: string; freeMonths?: number } = {},
): Promise<number> {
  const { stackable = true, endsAt = '2099-12-31', freeMonths = 1 } = opts;
  const { insertId } = await db.query(
    `INSERT INTO promotions
       (gym_id, name, description, starts_at, ends_at, lifecycle_status, stackable,
        only_applicable_for_new_members, free_months, paid_months, bonus_months)
     VALUES (?, ?, 'Agreed description', '2026-01-01', ?, 'active', ?, 0, ?, 6, 2)`,
    [gymId, name, endsAt, stackable ? 1 : 0, freeMonths],
  );
  return insertId;
}

async function targetPlan(gymId: string, promotionId: number, planId: number) {
  await db.query(
    'INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)',
    [gymId, promotionId, planId],
  );
}

async function setMembershipFeeBenefit(
  gymId: string, promotionId: number, action: string, value: number,
  opts: { durationMonths?: number | null } = {},
) {
  await db.query(
    `INSERT INTO promotion_membership_fee_benefits
       (gym_id, promotion_id, duration_months, enabled, action, value)
     VALUES (?, ?, ?, 1, ?, ?)`,
    [gymId, promotionId, opts.durationMonths ?? null, action, value],
  );
}

async function grantProduct(
  gymId: string, promotionId: number, category: 'session' | 'oneoff' | 'periodical',
  productId: number, quantity: number,
) {
  await db.query(
    `INSERT INTO promotion_${category} (gym_id, promotion_id, product_id, quantity) VALUES (?, ?, ?, ?)`,
    [gymId, promotionId, productId, quantity],
  );
}

const applyPromotion = (gymId: string, umId: number, promotionId: number) =>
  request
    .post(`/user-memberships/${umId}/promotions`)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId)
    .send({ promotion_id: promotionId });

const listPromotions = (gymId: string, umId: number) =>
  request.get(`/user-memberships/${umId}/promotions`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

const revokePromotion = (gymId: string, umId: number, promotionId: number) =>
  request
    .delete(`/user-memberships/${umId}/promotions/${promotionId}`)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId);

async function finalPrice(gymId: string, umId: number): Promise<number> {
  const res = await request.get(`/user-memberships/${umId}`)
    .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
  return Number(res.body.membership_fee);
}

// ─── What the card reads ─────────────────────────────────────────────────────


// #3777: an application made before #3777 carries no `duration_unit` in its snapshot, so its
// Duration counts calendar months from `applied_at` — which is what back-dating `applied_at`
// simulates the passage of time against. These tests pin that legacy rule.
async function markApplicationPre3777(promoId: number) {
  await db.query(
    `UPDATE plan_promotion_snapshots
        SET snapshot = JSON_REMOVE(snapshot, '$.membership_fee_benefits[0].duration_unit')
      WHERE promotion_id = ? AND snapshot IS NOT NULL`,
    [promoId],
  );
  // A fixture application read live (no snapshot) is given one in the pre-#3777 shape.
  await db.query(
    `UPDATE plan_promotion_snapshots pps
       JOIN promotion_membership_fee_benefits b ON b.promotion_id = pps.promotion_id
        SET pps.snapshot = JSON_OBJECT('membership_fee_benefits', JSON_ARRAY(JSON_OBJECT(
              'enabled', b.enabled = 1, 'action', b.action, 'value', b.value, 'duration_months', b.duration_months)))
      WHERE pps.promotion_id = ? AND pps.snapshot IS NULL`,
    [promoId],
  );
}

describe('GET /user-memberships/:id/promotions — the expandable card (#635 §16)', () => {
  let gymId: string;
  let planId: number;

  beforeAll(async () => {
    gymId = await createTestGym('APP Gym');
    await createTestMembership(gymId, 'admin');
    planId = await createPlan(gymId);
  });

  it('names who applied it and when', async () => {
    const umId = await createAssignment(gymId, planId);
    const promotionId = await createPromotion(gymId, `Applied-By-${uniq()}`);
    await targetPlan(gymId, promotionId, planId);
    expect((await applyPromotion(gymId, umId, promotionId)).status).toBe(201);

    const res = await listPromotions(gymId, umId);
    expect(res.status).toBe(200);
    const row = res.body.find((r: any) => r.promotion_id === promotionId);
    // #1182: the applier is the application's own plain-text `created_by`
    // (null when the acting user has no name), and the card has an applied_at.
    expect(row).toHaveProperty('created_by');
    expect(row).not.toHaveProperty('applied_by_name');
    expect(row.applied_at).toBeTruthy();
  });

  it('reads as active while inside its agreed window', async () => {
    const umId = await createAssignment(gymId, planId);
    const promotionId = await createPromotion(gymId, `Active-${uniq()}`);
    await targetPlan(gymId, promotionId, planId);
    await applyPromotion(gymId, umId, promotionId);

    const res = await listPromotions(gymId, umId);
    expect(res.body.find((r: any) => r.promotion_id === promotionId).display_status).toBe('active');
  });

  it('reads as inactive once revoked on a confirmed plan', async () => {
    const umId = await createAssignment(gymId, planId);
    const promotionId = await createPromotion(gymId, `Revoked-${uniq()}`);
    await targetPlan(gymId, promotionId, planId);
    await applyPromotion(gymId, umId, promotionId);
    // #2880: a Draft's removal deletes the reference; the inactive history is a confirmed plan's.
    await activateTestAssignment(gymId, umId);
    expect((await revokePromotion(gymId, umId, promotionId)).status).toBe(200);

    const res = await listPromotions(gymId, umId);
    const row = res.body.find((r: any) => r.promotion_id === promotionId);
    expect(row.display_status).toBe('inactive');
    expect(row.revoked_at).toBeTruthy();
  });

  it('reads as expired once the agreed window has passed, without touching the row', async () => {
    const umId = await createAssignment(gymId, planId);
    const promotionId = await createPromotion(gymId, `Expiring-${uniq()}`);
    await targetPlan(gymId, promotionId, planId);
    await applyPromotion(gymId, umId, promotionId);

    // The window the application agreed to is the snapshot's, so it is the
    // snapshot that is backdated here — the Promotion's own dates are
    // deliberately left alone, which is what proves the read is snapshot-based.
    await legacyChildQuery(
      `UPDATE user_membership_promotions
       SET snapshot = JSON_SET(snapshot, '$.ends_at', '2026-01-31')
       WHERE user_membership_id = ? AND promotion_id = ?`,
      [umId, promotionId],
    );

    // #2487: the assignment is still a Draft, whose status is read from the live
    // Promotion — so the live window is backdated as well. Confirmed plans keep
    // reading the snapshot alone.
    await db.query(`UPDATE promotions SET ends_at = '2026-01-31' WHERE id = ?`, [promotionId]);

    const res = await listPromotions(gymId, umId);
    const row = res.body.find((r: any) => r.promotion_id === promotionId);
    expect(row.display_status).toBe('expired');
    expect(row.status).toBe('applied');
  });

  it('lists the Products it granted, at the prices they were agreed at', async () => {
    const umId = await createAssignment(gymId, planId);
    const promotionId = await createPromotion(gymId, `Grants-${uniq()}`);
    await targetPlan(gymId, promotionId, planId);
    // Types and frequencies follow classifyProduct() (#550): 'sessions'
    // is a Session item, a recurring frequency makes a Period item, anything
    // else is One-off.
    const sessionItem = await createProduct(gymId, 'PT Pack', 'sessions', 40, 'per_session');
    const oneoffItem = await createProduct(gymId, 'Registration', 'fee', 25, 'once');
    const periodicalItem = await createProduct(gymId, 'Locker', 'service', 10, 'month');
    await grantProduct(gymId, promotionId, 'session', sessionItem, 10);
    await grantProduct(gymId, promotionId, 'oneoff', oneoffItem, 1);
    await grantProduct(gymId, promotionId, 'periodical', periodicalItem, 2);
    await applyPromotion(gymId, umId, promotionId);
    await confirmTestDraftPromotions(gymId, umId); // #2833: frozen once confirmed

    // Everything the catalogue could say afterwards is changed: prices,
    // names, and the Promotion's own grant rows.
    await db.query('UPDATE products SET amount = 999, name = ? WHERE id = ?', ['Renamed Pack', sessionItem]);
    await db.query('UPDATE products SET amount = 777 WHERE id = ?', [periodicalItem]);
    await db.query('DELETE FROM promotion_oneoff WHERE promotion_id = ?', [promotionId]);

    const res = await listPromotions(gymId, umId);
    const row = res.body.find((r: any) => r.promotion_id === promotionId);

    expect(row.session_grants).toHaveLength(1);
    expect(row.session_grants[0].item_name).toBe('PT Pack');
    expect(row.session_grants[0].quantity).toBe(10);
    expect(row.session_grants[0].unit_price).toBe(40);
    expect(row.periodical_grants[0].unit_price).toBe(10);
    expect(row.periodical_grants[0].item_billing_frequency).toBe('month');
    // Removing the grant from the Promotion does not remove it from what this
    // member was given (§16).
    expect(row.oneoff_grants).toHaveLength(1);
    expect(row.oneoff_grants[0].item_name).toBe('Registration');
    expect(row.oneoff_grants[0].unit_price).toBe(25);
  });

  it('falls back to the Promotion\'s live benefits for an application with no snapshot', async () => {
    const umId = await createAssignment(gymId, planId);
    const promotionId = await createPromotion(gymId, `Legacy-${uniq()}`);
    await targetPlan(gymId, promotionId, planId);
    const item = await createProduct(gymId, 'Legacy Locker', 'service', 12, 'month');
    await grantProduct(gymId, promotionId, 'periodical', item, 1);

    // An application from before the snapshot flow: inserted directly, with no
    // snapshot JSON and no grant snapshot rows.
    await legacyChildQuery(
      `INSERT INTO user_membership_promotions (gym_id, user_membership_id, promotion_id, applied_by, status, snapshot)
       VALUES (?, ?, ?, 'legacy-actor', 'applied', NULL)`,
      [gymId, umId, promotionId],
    );

    const res = await listPromotions(gymId, umId);
    const row = res.body.find((r: any) => r.promotion_id === promotionId);
    expect(row.periodical_grants).toHaveLength(1);
    expect(row.periodical_grants[0].item_name).toBe('Legacy Locker');
    expect(row.periodical_grants[0].unit_price).toBe(12);
    expect(row.session_grants).toEqual([]);
  });

  it('embeds the same rows in the Assigned Plan detail the card reads', async () => {
    const umId = await createAssignment(gymId, planId);
    const promotionId = await createPromotion(gymId, `Detail-${uniq()}`);
    await targetPlan(gymId, promotionId, planId);
    const item = await createProduct(gymId, 'Detail Pack', 'sessions', 30, 'per_session');
    await grantProduct(gymId, promotionId, 'session', item, 5);
    await applyPromotion(gymId, umId, promotionId);

    const res = await request
      .get(`/user-memberships/${umId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const row = res.body.promotions.find((r: any) => r.promotion_id === promotionId);
    expect(row.display_status).toBe('active');
    expect(row.session_grants[0].unit_price).toBe(30);
    expect(row.free_months).toBe(1);
    expect(row.paid_months).toBe(6);
    expect(row.bonus_months).toBe(2);
  });
});

// ─── What the assignment charges ─────────────────────────────────────────────

describe('Promotion pricing reads the application snapshot (#635 §13/§16)', () => {
  let gymId: string;
  let planId: number;

  beforeAll(async () => {
    gymId = await createTestGym('APP Pricing Gym');
    await createTestMembership(gymId, 'admin');
    planId = await createPlan(gymId);
  });

  it('keeps the agreed price when the Promotion is repriced and another one is revoked', async () => {
    const umId = await createAssignment(gymId, planId, 100);
    const keptId = await createPromotion(gymId, `Kept-${uniq()}`, { freeMonths: 0 });
    const revokedId = await createPromotion(gymId, `ToRevoke-${uniq()}`, { freeMonths: 0 });
    await targetPlan(gymId, keptId, planId);
    await targetPlan(gymId, revokedId, planId);
    await setMembershipFeeBenefit(gymId, keptId, 'fixed_discount', 10);
    await setMembershipFeeBenefit(gymId, revokedId, 'fixed_discount', 5);

    await applyPromotion(gymId, umId, keptId);
    await applyPromotion(gymId, umId, revokedId);
    expect(await finalPrice(gymId, umId)).toBe(85);
    // #2833: the agreed price is the confirmed snapshot's.
    await confirmTestDraftPromotions(gymId, umId);

    // The Promotion is repriced after being applied. Revoking the *other* one
    // recomputes the price, which used to pull in this new value.
    await db.query(
      "UPDATE promotion_membership_fee_benefits SET action = 'fixed_price', value = 1 WHERE promotion_id = ?",
      [keptId],
    );
    expect((await revokePromotion(gymId, umId, revokedId)).status).toBe(200);

    expect(await finalPrice(gymId, umId)).toBe(90);
  });

  it('keeps the agreed price when the Promotion\'s benefit is deleted outright', async () => {
    const umId = await createAssignment(gymId, planId, 200);
    const promotionId = await createPromotion(gymId, `Deleted-Benefit-${uniq()}`, { freeMonths: 0 });
    const otherId = await createPromotion(gymId, `Other-${uniq()}`, { freeMonths: 0 });
    await targetPlan(gymId, promotionId, planId);
    await targetPlan(gymId, otherId, planId);
    await setMembershipFeeBenefit(gymId, promotionId, 'percentage_discount', 50);

    await applyPromotion(gymId, umId, promotionId);
    expect(await finalPrice(gymId, umId)).toBe(100);
    await confirmTestDraftPromotions(gymId, umId); // #2833

    await db.query('DELETE FROM promotion_membership_fee_benefits WHERE promotion_id = ?', [promotionId]);
    // Any later recompute — here, applying a second Promotion — must still
    // honour the first one's agreed benefit.
    expect((await applyPromotion(gymId, umId, otherId)).status).toBe(201);
    expect(await finalPrice(gymId, umId)).toBe(100);
  });

  it('still honours the duration gate, counted from when it was applied', async () => {
    const umId = await createAssignment(gymId, planId, 100);
    const lapsedId = await createPromotion(gymId, `Lapsed-${uniq()}`, { freeMonths: 0 });
    const otherId = await createPromotion(gymId, `Recompute-${uniq()}`, { freeMonths: 0 });
    await targetPlan(gymId, lapsedId, planId);
    await targetPlan(gymId, otherId, planId);
    await setMembershipFeeBenefit(gymId, lapsedId, 'fixed_discount', 40, { durationMonths: 3 });

    await applyPromotion(gymId, umId, lapsedId);
    expect(await finalPrice(gymId, umId)).toBe(60);
    await markApplicationPre3777(lapsedId);

    // Four months later its three-month window is over: the next recompute
    // drops it, exactly as the SQL gate did before the snapshot cutover.
    await legacyChildQuery(
      `UPDATE user_membership_promotions SET applied_at = applied_at - INTERVAL 4 MONTH
       WHERE user_membership_id = ? AND promotion_id = ?`,
      [umId, lapsedId],
    );
    expect((await applyPromotion(gymId, umId, otherId)).status).toBe(201);
    expect(await finalPrice(gymId, umId)).toBe(100);
  });

  it('prices a snapshot-less application from the Promotion, which is all it has', async () => {
    const umId = await createAssignment(gymId, planId, 100);
    const legacyId = await createPromotion(gymId, `Legacy-Price-${uniq()}`, { freeMonths: 0 });
    const otherId = await createPromotion(gymId, `Legacy-Recompute-${uniq()}`, { freeMonths: 0 });
    await targetPlan(gymId, legacyId, planId);
    await targetPlan(gymId, otherId, planId);
    await setMembershipFeeBenefit(gymId, legacyId, 'fixed_discount', 25);
    await legacyChildQuery(
      `INSERT INTO user_membership_promotions (gym_id, user_membership_id, promotion_id, applied_by, status, snapshot)
       VALUES (?, ?, ?, 'legacy-actor', 'applied', NULL)`,
      [gymId, umId, legacyId],
    );

    expect((await applyPromotion(gymId, umId, otherId)).status).toBe(201);
    expect(await finalPrice(gymId, umId)).toBe(75);
  });
});

// ─── Tenant isolation and auth ───────────────────────────────────────────────

describe('Assigned Plan promotions — tenant isolation and auth', () => {
  let gymA: string;
  let gymB: string;
  let umA: number;

  beforeAll(async () => {
    gymA = await createTestGym('APP Gym A');
    await createTestMembership(gymA, 'admin');
    gymB = await createTestGym('APP Gym B');
    await createTestMembership(gymB, 'admin');

    const planId = await createPlan(gymA);
    umA = await createAssignment(gymA, planId);
    const promotionId = await createPromotion(gymA, `Isolated-${uniq()}`);
    await targetPlan(gymA, promotionId, planId);
    await applyPromotion(gymA, umA, promotionId);
  });

  it('never lists another gym\'s applications', async () => {
    const res = await listPromotions(gymB, umA);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('returns 401 without an Authorization header', async () => {
    const res = await request.get(`/user-memberships/${umA}/promotions`).set('x-gym-id', gymA);
    expect(res.status).toBe(401);
  });

  it('returns 403 for a role with no access to PAYMENTS', async () => {
    const noAccessGym = await createTestGym('APP No Access');
    await createTestMembership(noAccessGym, 'trainer_performance');
    const res = await listPromotions(noAccessGym, umA);
    expect(res.status).toBe(403);
  });

  it('returns 403 when a read-only role tries to revoke', async () => {
    const readOnlyGym = await createTestGym('APP Read Only');
    await createTestMembership(readOnlyGym, 'accountant');
    const planId = await createPlan(readOnlyGym);
    const umId = await createAssignment(readOnlyGym, planId);
    const promotionId = await createPromotion(readOnlyGym, `ReadOnly-${uniq()}`);
    await targetPlan(readOnlyGym, promotionId, planId);
    await legacyChildQuery(
      `INSERT INTO user_membership_promotions (gym_id, user_membership_id, promotion_id, applied_by, status)
       VALUES (?, ?, ?, 'someone', 'applied')`,
      [readOnlyGym, umId, promotionId],
    );

    expect((await revokePromotion(readOnlyGym, umId, promotionId)).status).toBe(403);
    const { rows } = await legacyChildQuery<{ status: string }>(
      'SELECT status FROM user_membership_promotions WHERE user_membership_id = ?', [umId],
    );
    expect(rows[0].status).toBe('applied');
  });
});
