// #4309 stage 2: a family Viewer reads the Family Owner's current and past plans and
// products in My Products, read-only. A family member who is not a Viewer still reads
// only what they are covered by, and another family's member reads nothing of it.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, activateTestAssignment, cleanupTestGyms, createTestDraftAssignment, createTestFamily,
  createTestGym, createTestMembership, request, TEST_USER_ID,
} from './helpers';
import { legacyProductInsert } from './legacyProductFixture';

let gymId: string;
const stamp = Date.now();
const OWNER = `fvp-owner-${stamp}`;
const PARENT = `fvp-parent-${stamp}`;
const CHILD = `fvp-child-${stamp}`;
const STRANGER = `fvp-stranger-${stamp}`;
let owner: number;
let parent: number;
let child: number;
let stranger: number;
let ownerSetId: number;
let ownerPurchase: number;
let pastPurchase: number;

function as(clerk: string) {
  vi.mocked(verifyToken).mockResolvedValue({ sub: clerk } as any);
  const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
  return {
    get: (path: string) => auth(request.get(path)),
    put: (path: string, body: unknown) => auth(request.put(path)).send(body),
  };
}

async function member(name: string, clerk: string): Promise<number> {
  await createTestMembership(gymId, 'member', clerk);
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, name, `${clerk}@test.com`, clerk]);
  return insertId as number;
}

async function plan(name: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', 1)`, [gymId, name]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 0, '2020-01-01', 'active')`, [gymId, insertId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  return Number(insertId);
}

async function purchase(memberId: number, name: string, cancelledDaysAgo: number | null): Promise<number> {
  const { insertId: productId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, is_system, currency, amount, tax_behavior)
     VALUES (?, ?, 'other', 'once', 'active', 'public', 0, 'EUR', '20.00', 'inclusive')`, [gymId, name]);
  const cancelled = cancelledDaysAgo == null ? 'NULL' : `DATE_SUB(CURDATE(), INTERVAL ${cancelledDaysAgo} DAY)`;
  return Number((await legacyProductInsert(`INSERT INTO member_products_oneoff_snapshot
       (gym_id, member_id, product_id, status, product_name, product_type, billing_frequency,
        units, amount, currency, purchased_at, cancelled_on, valid_until, created_by)
     VALUES (?, ?, ?, 'active', ?, 'other', 'once', NULL, '20.00', 'EUR', DATE_SUB(UTC_TIMESTAMP(), INTERVAL 40 DAY),
             ${cancelled}, ${cancelled}, 'Test')`,
    [gymId, memberId, productId, name])).insertId);
}

beforeAll(async () => {
  gymId = await createTestGym('Family Viewer Products Gym');
  owner = await member('Owner', OWNER);
  parent = await member('Parent', PARENT);
  child = await member('Child', CHILD);
  stranger = await member('Stranger', STRANGER);
  await createTestFamily(gymId, owner, [parent, child]);
  await createTestFamily(gymId, stranger);
  // The owner's own running plan, covering the owner alone (set up by a gym admin).
  await createTestMembership(gymId, 'admin', TEST_USER_ID);
  vi.mocked(verifyToken).mockResolvedValue({ sub: TEST_USER_ID } as any);
  const um = await createTestDraftAssignment(gymId, owner, await plan('Owner Gold'));
  await activateTestAssignment(gymId, um);
  const { rows } = await db.query<any>(
    "SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'", [gymId, owner]);
  ownerSetId = Number(rows[0].id);
  ownerPurchase = await purchase(owner, 'Owner Towel', null);
  pastPurchase = await purchase(owner, 'Owner Old Locker', 5);
});

afterAll(async () => { await cleanupTestGyms(); await db.end(); });

describe('Family Viewer reads plans and products (#4309 stage 2)', () => {
  it('a family member who is not a Viewer reads none of the owner\'s plan or products', async () => {
    const sets = await as(PARENT).get('/me/product-sets');
    expect(sets.status).toBe(200);
    expect(sets.body.some((r: any) => r.id === ownerSetId)).toBe(false);
    expect((await as(PARENT).get(`/me/product-sets/${ownerSetId}`)).status).toBe(404);
    const purchases = await as(PARENT).get('/me/purchases');
    expect(purchases.body.items.some((p: any) => p.product_name === 'Owner Towel')).toBe(false);
  });

  it('a Viewer reads the owner\'s Active version whole, read-only', async () => {
    expect((await as(OWNER).put(`/me/family/members/${parent}/viewer`, { is_viewer: true })).status).toBe(200);

    const sets = await as(PARENT).get('/me/product-sets');
    const row = sets.body.find((r: any) => r.id === ownerSetId);
    expect(row).toMatchObject({ status: 'active', own: false });

    const view = await as(PARENT).get(`/me/product-sets/${ownerSetId}`);
    expect(view.status).toBe(200);
    expect(view.body.plans.map((p: any) => p.plan_name ?? p.name)).toContain('Owner Gold');
    expect(view.body.cart.changes).toBe(0);
    expect(view.body.purchases).toEqual([]);
    expect(view.body.pending_amount).toBeNull();

    // Reading grants no write: the Viewer cannot open the owner's version's review.
    expect((await as(PARENT).get(`/me/product-sets/${ownerSetId}/review`)).status).toBe(404);
    // The child, not a Viewer, still cannot read it.
    expect((await as(CHILD).get(`/me/product-sets/${ownerSetId}`)).status).toBe(404);
  });

  it('a Viewer reads the owner\'s current and past one-time products', async () => {
    const res = await as(PARENT).get('/me/purchases');
    expect(res.status).toBe(200);
    expect(res.body.items.filter((p: any) => p.id === ownerPurchase)).toHaveLength(1);
    expect(res.body.past_items.some((p: any) => p.id === `one_time-${pastPurchase}`)).toBe(true);
    // The owner's own list is unchanged.
    const mine = await as(OWNER).get('/me/purchases');
    expect(mine.body.items.some((p: any) => p.id === ownerPurchase)).toBe(true);
  });

  it('a Viewer reads the owner\'s past plans', async () => {
    const { rows } = await db.query<any>(
      `SELECT DISTINCT anchor_plan_snapshot_id AS um FROM plan_snapshots
        WHERE gym_id = ? AND anchor_plan_snapshot_id IS NOT NULL`, [gymId]);
    const ownerUm = Number(rows[0].um);
    // End the owner's plan: it is history now.
    await db.query(
      `UPDATE plan_snapshots SET status = 'cancelled', ends_at = DATE_SUB(CURDATE(), INTERVAL 1 DAY),
              assignment_status = IF(anchor_plan_snapshot_id = id, 'cancelled', assignment_status),
              assignment_ends_at = IF(anchor_plan_snapshot_id = id, DATE_SUB(CURDATE(), INTERVAL 1 DAY), assignment_ends_at)
        WHERE anchor_plan_snapshot_id = ?`, [ownerUm]);
    const owners = await as(OWNER).get('/me/membership');
    const ownerPast = owners.body.past_memberships.map((p: any) => p.id);
    expect(ownerPast).toContain(ownerUm);

    const viewer = await as(PARENT).get('/me/membership');
    expect(viewer.status).toBe(200);
    expect(viewer.body.past_memberships.map((p: any) => p.id)).toContain(ownerUm);
    expect(viewer.body.membership).toBeNull();
    expect(viewer.body.can_add_plans_and_products).toBe(false);

    const outsider = await as(CHILD).get('/me/membership');
    expect(outsider.body.past_memberships.map((p: any) => p.id)).not.toContain(ownerUm);
  });

  it('removing the role hides the owner\'s plans and products again', async () => {
    expect((await as(OWNER).put(`/me/family/members/${parent}/viewer`, { is_viewer: false })).status).toBe(200);
    expect((await as(PARENT).get(`/me/product-sets/${ownerSetId}`)).status).toBe(404);
    const res = await as(PARENT).get('/me/purchases');
    expect(res.body.items.some((p: any) => p.id === ownerPurchase)).toBe(false);
    expect((await as(STRANGER).get(`/me/product-sets/${ownerSetId}`)).status).toBe(404);
  });
});
