// Tests for member-membership-configuration.ts router
//
// #634 (stage 3) — GET /user-memberships/member/:memberId/configuration, the
// Member's MEMBERSHIP PLANS / ADDITIONAL SERVICES sections read in one call.
//
// #931 removed the Member-level PROMOTIONS section: a Promotion applies to a
// Membership Plan or a Product, never to a Member, so this payload reports
// no promotions at all. The fixtures still *apply* promotions — that is what
// makes the absence a regression test rather than a coincidence of empty data. Mounted in app.ts behind requireAuth + tenantContext +
// requireModuleAccess('PAYMENTS') + requireFeatureEnabled('payments.transactions').
//
// The route is read-only, so every fixture is inserted directly with db.query
// and the HTTP API is only used for the GET under test. That is also the only
// way to seed the cases the write routes refuse: a service or a promotion on a
// cancelled Assigned Plan, and a revoked promotion row.
//
// The central invariant here was migration 172
// (172_multiple_active_membership_plans.js) until #956 reversed it: a Member
// holds zero or one live Assigned Plan again (migration 213), so what has to
// come back is the whole history with `is_live` true on at most one row.

import { TEST_ASSIGNMENTS } from './assignmentReads';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { productSetOfLegacyAssignmentSql, productSetFirstCarriedAssignmentSql } from '../domain/planAssignments';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  TEST_USER_ID,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request, seedScheduledEvent, legacyAssignmentQuery, legacyChildQuery, snapshotTestAssignment } from './helpers';
import { testAssignmentWrite } from './assignmentFixture';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

const byNumber = (a: number, b: number) => a - b;

/**
 * The router normalizes `starts_at` / `ends_at` / `next_billing_date` to plain
 * YYYY-MM-DD, like the `services` rows, so one payload never mixes bare dates
 * with timestamps. This slice keeps the assertions correct either way.
 */
function dateOnly(v: unknown): string | null {
  return v == null ? null : String(v).slice(0, 10);
}

const getConfiguration = (gymId: string, memberId: number | string) =>
  request
    .get(`/user-memberships/member/${memberId}/configuration`)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId);

async function createMember(gymId: string, name = 'MMC Member'): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `mmc-${uniq()}@test.com`],
  );
  return insertId;
}

/** membership_plans has a UNIQUE (gym_id, name), so names are unique per gym. */
async function createPlan(gymId: string, name: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status)
     VALUES (?, ?, 'active', 'staff_only')`,
    [gymId, name],
  );
  return insertId;
}

type AssignmentStatus =
  | 'active' | 'paused' | 'cancelled' | 'expired';

async function createAssignment(
  gymId: string,
  memberId: number,
  planId: number,
  opts: {
    status?: AssignmentStatus;
    startsAt?: string;
    endsAt?: string | null;
    finalPrice?: number;
    nextBillingDate?: string | null;
  } = {},
): Promise<number> {
  const {
    status = 'active',
    startsAt = '2026-03-01',
    endsAt = null,
    finalPrice = 40,
    nextBillingDate = null,
  } = opts;
  const { insertId } = await legacyAssignmentQuery(
    `INSERT INTO user_memberships
       (gym_id, member_id, membership_plan_id, status, starts_at, ends_at, base_price)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [gymId, memberId, planId, status, startsAt, endsAt, finalPrice],
  );
  // #1325 PR 3c: the next billing date is the ProductSet's scheduled event.
  if (nextBillingDate) await seedScheduledEvent(gymId, memberId, insertId, nextBillingDate);
  // #2125 M6b-31: the plan history reads the assignment's current plan snapshot.
  await snapshotTestAssignment(insertId);
  return insertId;
}

/** A recurring Product — the shape #631 allows as a periodic service. */
async function createProduct(
  gymId: string, name: string, amount = 20, billingFrequency = 'month',
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products
       (gym_id, name, type, amount, currency, billing_frequency, status, availability, is_system)
     VALUES (?, ?, 'service', ?, 'EUR', ?, 'active', 'available', 0)`,
    [gymId, name, amount, billingFrequency],
  );
  return insertId;
}

async function attachService(
  gymId: string,
  umId: number,
  chargeId: number,
  opts: { quantity?: number; startsAt?: string; endsAt?: string | null } = {},
): Promise<number> {
  const { quantity = 1, startsAt = '2026-03-01', endsAt = null } = opts;
  const { insertId } = await legacyChildQuery(
    `INSERT INTO member_products_recurrent_snapshot
       (gym_id, user_membership_id, product_id, quantity, starts_at, ends_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [gymId, umId, chargeId, quantity, startsAt, endsAt],
  );
  return insertId;
}

async function createPromotion(gymId: string, planId: number, name: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status, stackable,
                            only_applicable_for_new_members)
     VALUES (?, ?, '2026-01-01 00:00:00', '2099-12-31 00:00:00', 'active', 1, 0)`,
    [gymId, name],
  );
  await db.query(
    'INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)',
    [gymId, insertId, planId],
  );
  return insertId;
}

/**
 * Applied directly rather than through POST /user-memberships/:id/promotions so
 * a fixture can pin `applied_at` (the API always stamps now) and can seed the
 * 'revoked' rows the API only produces via DELETE.
 */
async function applyPromotion(
  gymId: string,
  umId: number,
  promoId: number,
  opts: { status?: 'applied' | 'revoked'; appliedAt?: string; revokedAt?: string | null } = {},
): Promise<number> {
  const { status = 'applied', appliedAt = '2026-03-01 10:00:00', revokedAt = null } = opts;
  const { insertId } = await legacyChildQuery(
    `INSERT INTO user_membership_promotions
       (gym_id, user_membership_id, promotion_id, applied_by, status, applied_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [gymId, umId, promoId, TEST_USER_ID, status, appliedAt, revokedAt],
  );
  return insertId;
}

// ─── Auth + module permissions ────────────────────────────────────────────────

describe('GET /user-memberships/member/:memberId/configuration — auth', () => {
  let gymId: string;
  let memberId: number;

  beforeAll(async () => {
    gymId = await createTestGym('MMC Auth Gym');
    await createTestMembership(gymId, 'admin');
    memberId = await createMember(gymId);
  });

  it('returns 401 without an Authorization header', async () => {
    const res = await request
      .get(`/user-memberships/member/${memberId}/configuration`)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it('returns 403 for a role with NONE access to PAYMENTS', async () => {
    const noAccessGym = await createTestGym('MMC No Access Gym');
    await createTestMembership(noAccessGym, 'trainer_performance');
    const noAccessMember = await createMember(noAccessGym);

    const res = await getConfiguration(noAccessGym, noAccessMember);
    expect(res.status).toBe(403);
  });

  it('allows a read-only role (accountant) to read the configuration', async () => {
    const readOnlyGym = await createTestGym('MMC Read Only Gym');
    await createTestMembership(readOnlyGym, 'accountant');
    const readOnlyMember = await createMember(readOnlyGym);

    const res = await getConfiguration(readOnlyGym, readOnlyMember);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ plans: [], services: [], product_sets: [], current_product_set: null, past_product_sets: [], cancelled_product_sets: [], paid_cart: null, has_pending_payment_purchase: false }); // #1325 PR 3b (#2747 stage 2: cancelled plan sets): in-flight versions ride beside the plans
  });
});

// ─── Member resolution + tenant isolation ─────────────────────────────────────

describe('GET /user-memberships/member/:memberId/configuration — member resolution', () => {
  let gymA: string;
  let gymB: string;
  let memberA: number;
  let assignmentA: number;

  beforeAll(async () => {
    gymA = await createTestGym('MMC Tenant Gym A');
    await createTestMembership(gymA, 'admin');
    gymB = await createTestGym('MMC Tenant Gym B');
    await createTestMembership(gymB, 'admin');

    memberA = await createMember(gymA);
    const planA = await createPlan(gymA, 'Tenant Standard');
    assignmentA = await createAssignment(gymA, memberA, planA);
  });

  it('returns 400 for a memberId that is not a positive integer', async () => {
    for (const bad of ['abc', '0', '-3', '1.5']) {
      const res = await getConfiguration(gymA, bad);
      expect(res.status).toBe(400);
    }
  });

  it('returns 404 for a member id that does not exist', async () => {
    const res = await getConfiguration(gymA, 99999999);
    expect(res.status).toBe(404);
  });

  it('returns 404 for a soft-deleted member', async () => {
    const deletedMember = await createMember(gymA);
    await db.query('UPDATE members SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [deletedMember]);

    const res = await getConfiguration(gymA, deletedMember);
    expect(res.status).toBe(404);
  });

  it("returns 404 reading gym A's member with gym B's x-gym-id, and 200 with gym A's", async () => {
    const isolated = await getConfiguration(gymB, memberA);
    expect(isolated.status).toBe(404);
    expect(isolated.body.plans).toBeUndefined();

    const own = await getConfiguration(gymA, memberA);
    expect(own.status).toBe(200);
    expect(own.body.plans.map((p: any) => p.id)).toEqual([assignmentA]);
  });
});

// ─── Happy path: shape of the three sections ──────────────────────────────────

describe('GET /user-memberships/member/:memberId/configuration — happy path', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('MMC Shape Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('returns two empty sections for a member with no assignments', async () => {
    const memberId = await createMember(gymId);
    const res = await getConfiguration(gymId, memberId);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ plans: [], services: [], product_sets: [], current_product_set: null, past_product_sets: [], cancelled_product_sets: [], paid_cart: null, has_pending_payment_purchase: false }); // #1325 PR 3b (#2747 stage 2: cancelled plan sets): in-flight versions ride beside the plans
  });

  it("reports each plan's thumbnail, the full image when it has none (#4283)", async () => {
    const memberId = await createMember(gymId);
    const withThumb = await createPlan(gymId, `Thumb ${uniq()}`);
    const imageOnly = await createPlan(gymId, `Image ${uniq()}`);
    const noImage = await createPlan(gymId, `None ${uniq()}`);
    await db.query('UPDATE membership_plans SET image_url = ?, image_thumbnail_url = ? WHERE id = ?',
      ['https://cdn.test/a.webp', 'https://cdn.test/a-thumbnail.webp', withThumb]);
    await db.query('UPDATE membership_plans SET image_url = ? WHERE id = ?', ['https://cdn.test/b.webp', imageOnly]);
    const a = await createAssignment(gymId, memberId, withThumb, { status: 'active' });
    const b = await createAssignment(gymId, memberId, imageOnly, { status: 'active' });
    const c = await createAssignment(gymId, memberId, noImage, { status: 'active' });

    const res = await getConfiguration(gymId, memberId);
    expect(res.status).toBe(200);
    const byId = new Map(res.body.plans.map((p: any) => [p.id, p.plan_image_thumbnail_url]));
    expect(byId.get(a)).toBe('https://cdn.test/a-thumbnail.webp');
    expect(byId.get(b)).toBe('https://cdn.test/b.webp');
    expect(byId.get(c)).toBeNull();
  });

  it("reports each plan's original image beside its thumbnail, for the Plan image modal (#4456)", async () => {
    const memberId = await createMember(gymId);
    const withThumb = await createPlan(gymId, `Orig ${uniq()}`);
    const noImage = await createPlan(gymId, `NoOrig ${uniq()}`);
    await db.query('UPDATE membership_plans SET image_url = ?, image_thumbnail_url = ? WHERE id = ?',
      ['https://cdn.test/o.webp', 'https://cdn.test/o-thumbnail.webp', withThumb]);
    const a = await createAssignment(gymId, memberId, withThumb, { status: 'active' });
    const b = await createAssignment(gymId, memberId, noImage, { status: 'active' });

    const res = await getConfiguration(gymId, memberId);
    expect(res.status).toBe(200);
    const byId = new Map<number, any>(res.body.plans.map((p: any) => [p.id, p]));
    expect(byId.get(a)).toMatchObject({
      plan_image_url: 'https://cdn.test/o.webp', plan_image_thumbnail_url: 'https://cdn.test/o-thumbnail.webp',
    });
    expect(byId.get(b)).toMatchObject({ plan_image_url: null, plan_image_thumbnail_url: null });
  });

  it('returns the plan and its services, and never its promotions (#931)', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId, 'Shape Standard');
    const umId = await createAssignment(gymId, memberId, planId, {
      status: 'active',
      startsAt: '2026-03-01',
      finalPrice: 49.5,
      nextBillingDate: '2026-04-01',
    });

    const promoId = await createPromotion(gymId, planId, `Shape Spring ${uniq()}`);
    await applyPromotion(gymId, umId, promoId);

    const itemId = await createProduct(gymId, `Locker Rental ${uniq()}`, 12.5);
    const serviceId = await attachService(gymId, umId, itemId, { quantity: 2, startsAt: '2026-03-01' });

    const res = await getConfiguration(gymId, memberId);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['cancelled_product_sets', 'current_product_set', 'has_pending_payment_purchase', 'paid_cart', 'past_product_sets', 'plans', 'product_sets', 'services']);

    // ── MEMBERSHIP PLANS ──
    expect(res.body.plans).toHaveLength(1);
    const plan = res.body.plans[0];
    expect(plan).toMatchObject({
      id: umId,
      membership_plan_id: planId,
      plan_name: 'Shape Standard',
      status: 'active',
      is_live: true,
    });
    expect(Number(plan.membership_fee)).toBe(49.5);
    expect(dateOnly(plan.starts_at)).toBe('2026-03-01');
    expect(plan.ends_at).toBeNull();
    expect(dateOnly(plan.next_billing_date)).toBe('2026-04-01');

    // #635 stage 4: Included Services are retired (migration 177) — the card no
    // longer reports the Plan's activity allowances.
    expect(plan.activity_allowances).toBeUndefined();

    // ── PROMOTIONS — #931: not part of a Member's configuration, even though
    //    this assignment carries one. It is read from the Assigned Plan instead.
    expect(res.body.promotions).toBeUndefined();
    const { rows: stillApplied } = await legacyChildQuery(
      "SELECT id FROM user_membership_promotions WHERE user_membership_id = ? AND status = 'applied'",
      [umId],
    );
    expect(stillApplied).toHaveLength(1);
    expect(promoId).toBeGreaterThan(0);

    // ── ADDITIONAL SERVICES (Member level, same carrying rule) ──
    expect(res.body.services).toHaveLength(1);
    expect(res.body.services[0]).toMatchObject({
      id: serviceId,
      user_membership_id: umId,
      plan_name: 'Shape Standard',
      product_id: itemId,
      quantity: 2,
      billing_frequency: 'month',
      currency: 'EUR',
      active: true,
      product_retired: false,
    });
    expect(Number(res.body.services[0].unit_price)).toBe(12.5);
  });

  it("does not leak another member's plans or services", async () => {
    const mine = await createMember(gymId, 'MMC Mine');
    const theirs = await createMember(gymId, 'MMC Theirs');
    const planId = await createPlan(gymId, 'Shape Shared Plan');

    const theirUm = await createAssignment(gymId, theirs, planId);
    const itemId = await createProduct(gymId, `Shape Other Item ${uniq()}`);
    await attachService(gymId, theirUm, itemId);

    const res = await getConfiguration(gymId, mine);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ plans: [], services: [], product_sets: [], current_product_set: null, past_product_sets: [], cancelled_product_sets: [], paid_cart: null, has_pending_payment_purchase: false }); // #1325 PR 3b (#2747 stage 2: cancelled plan sets): in-flight versions ride beside the plans
  });
});

// ─── A replaced plan beside the current one (#956) ────────────────────────────
//
// This block asserted #634 §6's two *simultaneously active* plans until #956
// made that state impossible (migration 213 restores the single-column UNIQUE
// index on `active_member_key`). What it tests now is the shape #956 actually
// produces — the plan a Member holds plus the one it replaced — because the
// read's subject is unchanged: it reports a Member's whole plan history, with
// `is_live` marking the one the Services section and the simulation act on.

describe('GET /user-memberships/member/:memberId/configuration — a replaced plan beside the current one', () => {
  let gymId: string;
  let memberId: number;
  let standardPlan: number;
  let premiumPlan: number;
  let standardUm: number;
  let premiumUm: number;
  let standardPromo: number;
  let premiumPromo: number;
  let standardService: number;
  let premiumService: number;

  beforeAll(async () => {
    gymId = await createTestGym('MMC Parallel Gym');
    await createTestMembership(gymId, 'admin');
    memberId = await createMember(gymId);

    standardPlan = await createPlan(gymId, 'Parallel Standard');
    premiumPlan = await createPlan(gymId, 'Parallel Premium');

    // The plan the Member used to hold, cancelled where the current one starts —
    // the shape a confirmed replacement leaves behind (#956 Q3).
    standardUm = await createAssignment(gymId, memberId, standardPlan, {
      status: 'cancelled', startsAt: '2026-03-01', endsAt: '2026-05-01', finalPrice: 75,
    });
    premiumUm = await createAssignment(gymId, memberId, premiumPlan, {
      status: 'active', startsAt: '2026-05-01', finalPrice: 100,
    });

    standardPromo = await createPromotion(gymId, standardPlan, `Parallel Standard Promo ${uniq()}`);
    premiumPromo = await createPromotion(gymId, premiumPlan, `Parallel Premium Promo ${uniq()}`);
    await applyPromotion(gymId, standardUm, standardPromo, { appliedAt: '2026-03-01 09:00:00' });
    await applyPromotion(gymId, premiumUm, premiumPromo, { appliedAt: '2026-05-01 09:00:00' });

    const towels = await createProduct(gymId, `Parallel Towels ${uniq()}`, 10);
    const locker = await createProduct(gymId, `Parallel Locker ${uniq()}`, 15);
    standardService = await attachService(gymId, standardUm, towels, { startsAt: '2026-03-01' });
    premiumService = await attachService(gymId, premiumUm, locker, { startsAt: '2026-05-01' });
  });

  it('keeps both rows in the database, with exactly one of them live', async () => {
    const { rows } = await db.query(
      `SELECT id, status FROM ${TEST_ASSIGNMENTS} um WHERE gym_id = ? AND member_id = ?`,
      [gymId, memberId],
    );
    expect(rows.map((r: any) => r.id).sort(byNumber)).toEqual([standardUm, premiumUm].sort(byNumber));
    // The replaced plan is not deleted — it is history (#956 "Historical plans").
    expect(rows.filter((r: any) => r.status === 'active' || r.status === 'paused'))
      .toHaveLength(1);
  });

  it('returns both plans in creation order (a newly added plan last, #3111), with only the current one live', async () => {
    const res = await getConfiguration(gymId, memberId);
    expect(res.status).toBe(200);
    expect(res.body.plans).toHaveLength(2);
    expect(res.body.plans.map((p: any) => p.id)).toEqual([standardUm, premiumUm]);
    expect(res.body.plans.map((p: any) => p.plan_name)).toEqual([
      'Parallel Standard', 'Parallel Premium',
    ]);
    expect(res.body.plans.map((p: any) => p.is_live)).toEqual([false, true]);
    // A fee is still resolved for the replaced plan: it is what that cycle cost.
    expect(res.body.plans.map((p: any) => Number(p.membership_fee))).toEqual([75, 100]);
  });

  it('reports no promotions, though both plans carry one (#931)', async () => {
    const res = await getConfiguration(gymId, memberId);
    expect(res.body.promotions).toBeUndefined();
    // Both applications are untouched in the database — only the read changed.
    const { rows } = await legacyChildQuery(
      `SELECT DISTINCT ${productSetFirstCarriedAssignmentSql('ps')} AS user_membership_id, ump.promotion_id
         FROM user_membership_promotions ump JOIN product_sets ps ON ps.id = ump.product_set_id
        WHERE (${productSetOfLegacyAssignmentSql('?', 'ps')} OR ${productSetOfLegacyAssignmentSql('?', 'ps')}) AND ump.status = 'applied'`,
      [standardUm, premiumUm],
    );
    expect(rows.map((r: any) => Number(r.promotion_id)).sort(byNumber))
      .toEqual([standardPromo, premiumPromo].sort(byNumber));
  });

  it('lists only the live plan\'s services, each carrying its Assigned Plan', async () => {
    const res = await getConfiguration(gymId, memberId);
    expect(res.body.services).toHaveLength(1);

    const byId = new Map(res.body.services.map((s: any) => [s.id, s]));
    expect(byId.get(premiumService)).toMatchObject({
      user_membership_id: premiumUm, plan_name: 'Parallel Premium',
    });
    // The replaced plan's service went with it.
    expect(byId.has(standardService)).toBe(false);
  });
});

// ─── Live vs. historical assignments ──────────────────────────────────────────

describe('GET /user-memberships/member/:memberId/configuration — is_live', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('MMC History Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('marks active and paused assignments as live', async () => {
    const memberId = await createMember(gymId);
    const statuses: AssignmentStatus[] = ['active', 'paused'];
    const ids: number[] = [];
    for (const [i, status] of statuses.entries()) {
      const planId = await createPlan(gymId, `Live ${status} ${uniq()}`);
      ids.push(await createAssignment(gymId, memberId, planId, {
        status, startsAt: `2026-0${i + 1}-01`,
      }));
    }

    const res = await getConfiguration(gymId, memberId);
    expect(res.status).toBe(200);
    expect(res.body.plans).toHaveLength(2);
    expect(res.body.plans.every((p: any) => p.is_live === true)).toBe(true);
    expect(res.body.plans.map((p: any) => p.id).sort(byNumber)).toEqual([...ids].sort(byNumber));
  });

  it('keeps a cancelled and an expired assignment in plans with is_live false', async () => {
    const memberId = await createMember(gymId);
    const livePlan = await createPlan(gymId, `History Live ${uniq()}`);
    const cancelledPlan = await createPlan(gymId, `History Cancelled ${uniq()}`);
    const expiredPlan = await createPlan(gymId, `History Expired ${uniq()}`);

    const liveUm = await createAssignment(gymId, memberId, livePlan, {
      status: 'active', startsAt: '2026-06-01',
    });
    const cancelledUm = await createAssignment(gymId, memberId, cancelledPlan, {
      status: 'cancelled', startsAt: '2026-02-01', endsAt: '2026-05-31',
    });
    const expiredUm = await createAssignment(gymId, memberId, expiredPlan, {
      status: 'expired', startsAt: '2026-01-01', endsAt: '2026-01-31',
    });

    const res = await getConfiguration(gymId, memberId);
    expect(res.status).toBe(200);
    // Full history, in creation order (#3111).
    expect(res.body.plans.map((p: any) => p.id)).toEqual([liveUm, cancelledUm, expiredUm]);
    expect(res.body.plans.map((p: any) => p.is_live)).toEqual([true, false, false]);
    expect(dateOnly(res.body.plans[1].ends_at)).toBe('2026-05-31');
  });

  it('excludes the services of cancelled and expired assignments', async () => {
    const memberId = await createMember(gymId);
    const livePlan = await createPlan(gymId, `Excluded Live ${uniq()}`);
    const deadPlan = await createPlan(gymId, `Excluded Dead ${uniq()}`);

    const liveUm = await createAssignment(gymId, memberId, livePlan, {
      status: 'active', startsAt: '2026-06-01',
    });
    const deadUm = await createAssignment(gymId, memberId, deadPlan, {
      status: 'cancelled', startsAt: '2026-01-01', endsAt: '2026-05-31',
    });

    const livePromo = await createPromotion(gymId, livePlan, `Excluded Live Promo ${uniq()}`);
    const deadPromo = await createPromotion(gymId, deadPlan, `Excluded Dead Promo ${uniq()}`);
    await applyPromotion(gymId, liveUm, livePromo);
    await applyPromotion(gymId, deadUm, deadPromo);

    const liveItem = await createProduct(gymId, `Excluded Live Item ${uniq()}`);
    const deadItem = await createProduct(gymId, `Excluded Dead Item ${uniq()}`);
    const liveService = await attachService(gymId, liveUm, liveItem, { startsAt: '2026-06-01' });
    await attachService(gymId, deadUm, deadItem, { startsAt: '2026-01-01', endsAt: '2026-05-31' });

    const res = await getConfiguration(gymId, memberId);
    expect(res.status).toBe(200);
    // Both plans are still listed …
    expect(res.body.plans.map((p: any) => p.id)).toEqual([liveUm, deadUm]);
    // … but only the live one contributes services, and neither contributes a
    // promotion: #931 took the section away entirely.
    expect(res.body.promotions).toBeUndefined();
    expect(livePromo).toBeGreaterThan(0);
    expect(deadPromo).toBeGreaterThan(0);
    expect(res.body.services.map((s: any) => s.id)).toEqual([liveService]);
    expect(res.body.services[0].user_membership_id).toBe(liveUm);
  });
});

// ─── No Member-level promotions (#931) ────────────────────────────────────────
//
// The section is gone, so what is asserted here is the *absence* of the field
// under the cases that used to populate it — an applied application, a revoked
// one, and several on one assignment — together with the rows surviving
// untouched in the database ("No Promotion data is deleted as part of this UI
// change"). Applying, revoking and re-applying stay covered by
// membership-promotions.test.ts, against the Assigned Plan's own routes.

// ─── lifecycle_status (#1051) ─────────────────────────────────────────────────

describe('GET /user-memberships/member/:memberId/configuration — lifecycle_status', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('MMC Lifecycle Gym');
    await createTestMembership(gymId, 'admin');
  });

  // #1051: the Member card draws its plans with the Assigned Plans page's own
  // table, whose Status column reads this projection. The two screens would
  // otherwise label the same future-dated assignment differently — stored
  // `active` here, `pending` there — so it is the same SQL
  // (`LIFECYCLE_STATUS_SQL`) in both places, not a second CASE.
  it('reports the date-aware status beside the stored one', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId, `Lifecycle Pending ${uniq()}`);
    await createAssignment(gymId, memberId, planId, { status: 'active', startsAt: '2099-01-01' });

    const res = await getConfiguration(gymId, memberId);
    expect(res.status).toBe(200);
    expect(res.body.plans).toHaveLength(1);
    // The stored column is untouched — every write path still acts on it.
    expect(res.body.plans[0].status).toBe('active');
    expect(res.body.plans[0].lifecycle_status).toBe('pending');
    // And it is still live: `is_live` is what splits Active from Past.
    expect(res.body.plans[0].is_live).toBe(true);
  });

  it('carries a stored terminal status through unchanged, and expires a past end date', async () => {
    const memberId = await createMember(gymId);
    const cancelledPlan = await createPlan(gymId, `Lifecycle Cancelled ${uniq()}`);
    const pausedPlan = await createPlan(gymId, `Lifecycle Paused ${uniq()}`);
    const endedPlan = await createPlan(gymId, `Lifecycle Ended ${uniq()}`);

    const pausedUm = await createAssignment(gymId, memberId, pausedPlan, {
      status: 'paused', startsAt: '2026-03-01',
    });
    const cancelledUm = await createAssignment(gymId, memberId, cancelledPlan, {
      status: 'cancelled', startsAt: '2026-02-01', endsAt: '2026-02-28',
    });
    // Stored 'active' with an end date already behind us reads 'expired'.
    const endedUm = await createAssignment(gymId, memberId, endedPlan, {
      status: 'active', startsAt: '2020-01-01', endsAt: '2020-12-31',
    });

    const res = await getConfiguration(gymId, memberId);
    expect(res.status).toBe(200);
    const byId = new Map(res.body.plans.map((p: any) => [p.id, p]));
    expect((byId.get(pausedUm) as any).lifecycle_status).toBe('paused');
    expect((byId.get(cancelledUm) as any).lifecycle_status).toBe('cancelled');
    expect((byId.get(endedUm) as any).lifecycle_status).toBe('expired');
  });

  // #2625: a cancelled plan that still gives access until its End Date reads
  // `cancels_on_end_date`; since #2659 stage 2 that plan is stored as
  // `active_cancel_at_period_end`, and reads `cancelled` once `ends_at` is behind us. The date
  // test is the entitlement's own (`ends_at >= UTC_DATE()`), so End Date = today
  // is still a day of access and still "Cancels on End Date".
  it('reads Cancels on End Date for a plan cancelling at its period end whose End Date is today or later', async () => {
    const memberId = await createMember(gymId);
    const today = new Date().toISOString().slice(0, 10);
    const future = await createAssignment(gymId, memberId, await createPlan(gymId, `Cancels Future ${uniq()}`), {
      status: 'active_cancel_at_period_end', startsAt: '2026-01-01', endsAt: '2099-12-31',
    });
    const endsToday = await createAssignment(gymId, memberId, await createPlan(gymId, `Cancels Today ${uniq()}`), {
      status: 'active_cancel_at_period_end', startsAt: '2026-01-01', endsAt: today,
    });
    const past = await createAssignment(gymId, memberId, await createPlan(gymId, `Cancelled Past ${uniq()}`), {
      status: 'cancelled', startsAt: '2020-01-01', endsAt: '2020-12-31',
    });
    const openActive = await createAssignment(gymId, memberId, await createPlan(gymId, `Open Active ${uniq()}`), {
      status: 'active', startsAt: '2026-01-01',
    });
    const futureActive = await createAssignment(gymId, memberId, await createPlan(gymId, `Future End Active ${uniq()}`), {
      status: 'active', startsAt: '2026-01-01', endsAt: '2099-12-31',
    });

    const res = await getConfiguration(gymId, memberId);
    expect(res.status).toBe(200);
    const byId = new Map(res.body.plans.map((p: any) => [p.id, p]));
    expect((byId.get(future) as any).lifecycle_status).toBe('cancels_on_end_date');
    expect((byId.get(endsToday) as any).lifecycle_status).toBe('cancels_on_end_date');
    expect((byId.get(past) as any).lifecycle_status).toBe('cancelled');
    expect((byId.get(openActive) as any).lifecycle_status).toBe('active');
    expect((byId.get(futureActive) as any).lifecycle_status).toBe('active');
    // The End Date is kept and the plan stays in the Active group until it
    // ends (#2549's `is_current`).
    expect((byId.get(future) as any).status).toBe('active_cancel_at_period_end');
    expect((byId.get(future) as any).ends_at).toBe('2099-12-31');
    expect((byId.get(future) as any).is_current).toBe(true);
    expect((byId.get(past) as any).is_current).toBe(false);

    // The gym-wide Assigned Plans list reads the same projection and filters on it.
    const list = await request
      .get(`/user-memberships?member_id=${memberId}&lifecycle_status=cancels_on_end_date`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(list.status).toBe(200);
    const listed = (Array.isArray(list.body) ? list.body : list.body.rows ?? list.body.data).map((r: any) => r.id).sort();
    expect(listed).toEqual([future, endsToday].sort());
  });
});

describe('GET /user-memberships/member/:memberId/configuration — no promotions (#931)', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('MMC No Promotions Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('reports no promotions for an assignment carrying an applied and a revoked one', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId, `Promo Revoked Plan ${uniq()}`);
    const umId = await createAssignment(gymId, memberId, planId, { startsAt: '2026-03-01' });

    const appliedPromo = await createPromotion(gymId, planId, `Promo Applied ${uniq()}`);
    const revokedPromo = await createPromotion(gymId, planId, `Promo Revoked ${uniq()}`);
    await applyPromotion(gymId, umId, appliedPromo, { appliedAt: '2026-03-10 10:00:00' });
    await applyPromotion(gymId, umId, revokedPromo, {
      status: 'revoked', appliedAt: '2026-03-01 10:00:00', revokedAt: '2026-03-20 10:00:00',
    });

    const res = await getConfiguration(gymId, memberId);
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['cancelled_product_sets', 'current_product_set', 'has_pending_payment_purchase', 'paid_cart', 'past_product_sets', 'plans', 'product_sets', 'services']);
    expect(res.body.plans).toHaveLength(1);

    // Both applications are still there, exactly as they were.
    const { rows } = await legacyChildQuery(
      `SELECT promotion_id, status, revoked_at FROM user_membership_promotions
       WHERE user_membership_id = ? ORDER BY promotion_id`,
      [umId],
    );
    expect(rows).toHaveLength(2);
    const byPromo = new Map(rows.map((r: any) => [Number(r.promotion_id), r]));
    expect(byPromo.get(appliedPromo)).toMatchObject({ status: 'applied' });
    expect(byPromo.get(revokedPromo)).toMatchObject({ status: 'revoked' });
    expect((byPromo.get(revokedPromo) as any).revoked_at).not.toBeNull();
  });

  it('reports no promotions for a live plan with none applied either', async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId, `Promo None Plan ${uniq()}`);
    await createAssignment(gymId, memberId, planId);

    const res = await getConfiguration(gymId, memberId);
    expect(res.status).toBe(200);
    expect(res.body.plans).toHaveLength(1);
    expect(res.body.promotions).toBeUndefined();
  });
});

// ─── new_member_eligible (#634 §3) ────────────────────────────────────────────
//
// Whether a Promotion flagged "Only applicable for new members" would be
// accepted on each plan. It is a property of the Member, reported per Assigned
// Plan because the plan a Promotion is attached to never counts against its own
// Member — so a Member's first plan and their second differ. The rule's window
// arithmetic is unit-tested in new-member-eligibility.test.ts; the apply paths
// enforce it in membership-promotions.test.ts. Here: that the read agrees.

describe('GET /user-memberships/member/:memberId/configuration — new_member_eligible', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('MMC New Member Gym');
    await createTestMembership(gymId, 'admin');
  });

  const eligibilityById = (body: any) =>
    new Map<number, boolean>(body.plans.map((p: any) => [p.id, p.new_member_eligible]));

  it("is true for a Member's only Membership Plan", async () => {
    const memberId = await createMember(gymId);
    const planId = await createPlan(gymId, `NME Only Plan ${uniq()}`);
    const umId = await createAssignment(gymId, memberId, planId, { startsAt: '2026-03-01' });

    const res = await getConfiguration(gymId, memberId);
    expect(res.status).toBe(200);
    expect(eligibilityById(res.body).get(umId)).toBe(true);
  });

  it('is false for both the plan a Member holds and the one it replaced', async () => {
    const memberId = await createMember(gymId);
    const first = await createPlan(gymId, `NME Replaced ${uniq()}`);
    const second = await createPlan(gymId, `NME Current ${uniq()}`);
    // Since #956 a Member cannot hold both at once; the replaced one is
    // cancelled where the current one starts, which is still inside the window.
    // Relative to today: fixed dates age out of the 6-month new-member window.
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const firstUm = await createAssignment(gymId, memberId, first, {
      status: 'cancelled', startsAt: day(-60), endsAt: day(-30),
    });
    const secondUm = await createAssignment(gymId, memberId, second, { startsAt: day(-30) });

    const eligibility = eligibilityById((await getConfiguration(gymId, memberId)).body);
    expect(eligibility.get(firstUm)).toBe(false);
    expect(eligibility.get(secondUm)).toBe(false);
  });

  it('is true again for a Member coming back after more than 6 months away', async () => {
    const memberId = await createMember(gymId);
    const oldPlan = await createPlan(gymId, `NME Lapsed ${uniq()}`);
    const newPlan = await createPlan(gymId, `NME Returning ${uniq()}`);
    await createAssignment(gymId, memberId, oldPlan, {
      status: 'expired', startsAt: '2022-01-01', endsAt: '2023-01-01',
    });
    const returningUm = await createAssignment(gymId, memberId, newPlan, { startsAt: '2026-09-01' });

    const eligibility = eligibilityById((await getConfiguration(gymId, memberId)).body);
    expect(eligibility.get(returningUm)).toBe(true);
  });

  it('is false when the previous plan ended inside the last 6 months', async () => {
    const memberId = await createMember(gymId);
    const oldPlan = await createPlan(gymId, `NME Recent Lapse ${uniq()}`);
    const newPlan = await createPlan(gymId, `NME Rejoin ${uniq()}`);
    const lapsedUm = await createAssignment(gymId, memberId, oldPlan, {
      status: 'expired', startsAt: '2022-01-01',
    });
    await testAssignmentWrite(
      'UPDATE user_memberships SET ends_at = CURDATE() - INTERVAL 3 MONTH, created_at = ? WHERE id = ?',
      ['2022-01-01 09:00:00', lapsedUm],
    );
    await snapshotTestAssignment(lapsedUm);
    const rejoinUm = await createAssignment(gymId, memberId, newPlan, { startsAt: '2026-09-01' });

    const eligibility = eligibilityById((await getConfiguration(gymId, memberId)).body);
    expect(eligibility.get(rejoinUm)).toBe(false);
  });
});

// ─── #1463 — current and past ProductSets ─────────────────────────────────────

describe('GET /user-memberships/member/:memberId/configuration — ProductSets (#1463)', () => {
  let gymId: string;
  let memberId: number;

  beforeAll(async () => {
    gymId = await createTestGym();
    await createTestMembership(gymId, 'admin');
    memberId = await createMember(gymId, 'PS Member');
  });

  it('reports no current ProductSet and no history for a Member with none', async () => {
    const res = await getConfiguration(gymId, memberId);
    expect(res.status).toBe(200);
    expect(res.body.current_product_set).toBeNull();
    expect(res.body.past_product_sets).toEqual([]);
  });

  it('reports the in-flight version as current and superseded ones as past, creating no Billing Event', async () => {
    const insert = async (status: string, previous: number | null = null) => {
      const { insertId } = await db.query(
        `INSERT INTO product_sets (gym_id, owner_member_id, previous_product_set_id, status, starts_at, created_by)
         VALUES (?, ?, ?, ?, '2026-03-01', 'Tester')`,
        [gymId, memberId, previous, status],
      );
      return insertId as number;
    };
    const first = await insert('superseded');
    const second = await insert('in_cart', first);

    const before = await db.query('SELECT COUNT(*) AS n FROM billing_events WHERE gym_id = ?', [gymId]);
    const res = await getConfiguration(gymId, memberId);
    const after = await db.query('SELECT COUNT(*) AS n FROM billing_events WHERE gym_id = ?', [gymId]);

    expect(res.status).toBe(200);
    expect(res.body.current_product_set).toMatchObject({ id: second, status: 'in_cart', created_by: 'Tester' });
    expect(res.body.past_product_sets.map((p: any) => p.id)).toEqual([first]);
    expect(Number(after.rows[0].n)).toBe(Number(before.rows[0].n));
  });

  it('does not leak another gym\'s ProductSets', async () => {
    const otherGym = await createTestGym();
    await createTestMembership(otherGym, 'admin');
    const otherMember = await createMember(otherGym, 'Other');
    const res = await getConfiguration(otherGym, otherMember);
    expect(res.body.current_product_set).toBeNull();
  });
});

// ─── #2742 — a Members App plan awaiting its first payment ────────────────────

describe('GET /user-memberships/member/:memberId/configuration — pending payment plan (#2742)', () => {
  it('reports the version with its plan and no assignment, and changes nothing', async () => {
    const gymId = await createTestGym();
    await createTestMembership(gymId, 'admin');
    const memberId = await createMember(gymId, 'Pending Member');
    const planId = await createPlan(gymId, `Gold ${uniq()}`);
    const { insertId: setId } = await db.query(
      `INSERT INTO product_sets (gym_id, owner_member_id, membership_plan_id, status, starts_at, created_by)
       VALUES (?, ?, ?, 'pending_payment', '2026-11-12', 'Pending Member')`,
      [gymId, memberId, planId],
    );
    const { insertId: snapshotId } = await db.query(
      `INSERT INTO plan_snapshots (gym_id, member_id, membership_plan_id, status, starts_at)
       VALUES (?, ?, ?, 'pending_payment', '2026-11-12')`, [gymId, memberId, planId]);
    await db.query('INSERT INTO product_set_plan_snapshots (product_set_id, plan_snapshot_id) VALUES (?, ?)', [setId, snapshotId]);

    const res = await getConfiguration(gymId, memberId);
    expect(res.status).toBe(200);
    // No assignment exists until the payment activates the version.
    expect(res.body.plans).toEqual([]);
    expect(res.body.product_sets).toEqual([expect.objectContaining({
      id: setId, status: 'pending_payment', user_membership_id: null,
      plans: [expect.objectContaining({ plan_snapshot_id: snapshotId, membership_plan_id: planId })],
      added_plans: [expect.objectContaining({ plan_snapshot_id: snapshotId, membership_plan_id: planId })],
    })]);
    const { rows } = await db.query('SELECT status FROM product_sets WHERE id = ?', [setId]);
    expect(rows[0].status).toBe('pending_payment');
  });
});
