// #4471 stage 7 — a set's "no assignment" and "stale assignment Draft" are read over every plan it
// carries, never over its first plan alone. Assigning a new plan (`POST /user-memberships`) while the
// owner's `⋮ → Edit` Draft is open replaces that Draft (#1707) whichever plan of a two-plan Active set
// it edits: before this stage the Draft was found only through its first plan, so an edit of the
// further plan (its first plan a shared link to the running version) answered `in_flight` instead.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const staff = (method: 'post' | 'get', path: string, gym = gymId) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, 6, 0, 0)`, [gymId, `DRM-Plan-${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return Number(insertId);
}
async function assign(owner: number, planId: number): Promise<number> {
  const res = await staff('post', `/membership-plans/${planId}/assign`).send({
    owner_member_id: owner, beneficiary_member_ids: [owner], starts_at: TODAY, promotion_ids: [],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return Number(res.body.id);
}
const statuses = async (...ids: number[]) => Promise.all(ids.map(async (id) => (await db.query<any>(
  'SELECT assignment_status FROM plan_snapshots WHERE id = ? AND anchor_plan_snapshot_id = id', [id])).rows[0]?.assignment_status ?? null));
const setsOf = async (owner: number, status: string) => (await db.query<any>(
  'SELECT id FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = ?', [gymId, owner, status])).rows.map((r: any) => Number(r.id));

/** A member whose Active Product Set holds two plans, each its own assignment: `a` first, `b` further. */
async function twoPlanActiveSet() {
  const { insertId: owner } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Draft Replacement Member', `drm-${uniq()}@t.com`]);
  const a = await assign(Number(owner), await plan(30));
  const b = await assign(Number(owner), await plan(50));
  const act = await staff('post', `/user-memberships/${a}/activate`).send({ confirm: true });
  expect(act.status, JSON.stringify(act.body)).toBe(200);
  expect(await statuses(a, b)).toEqual(['active', 'active']);
  return { owner: Number(owner), a, b };
}

beforeAll(async () => {
  gymId = await createTestGym('Draft replacement multi-plan gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Draft replacement multi-plan other gym');
  await createTestMembership(otherGymId, 'admin');
});
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('Assign New Plan replaces an open `⋮ → Edit` Draft of any plan of a multi-plan set (#4471 stage 7)', () => {
  it.each([['first', 'a'], ['further', 'b']] as const)('an edit of the %s plan is discarded and the new plan opens its own Draft', async (_label, which) => {
    const set = await twoPlanActiveSet();
    const edited = set[which];
    const edit = await staff('post', `/user-memberships/${edited}/edit-draft`);
    expect(edit.status, JSON.stringify(edit.body)).toBe(201);
    const editDraft = Number(edit.body.id);
    const [draftSet] = await setsOf(set.owner, 'in_cart');

    const res = await staff('post', '/user-memberships').send({
      member_id: set.owner, membership_plan_id: await plan(70), starts_at: TODAY,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);

    // The edit Draft is gone; the running plans are untouched; one Draft is open — the new plan's.
    expect(await statuses(editDraft)).toEqual([null]);
    expect(await statuses(set.a, set.b)).toEqual(['active', 'active']);
    const carts = await setsOf(set.owner, 'in_cart');
    expect(carts).toHaveLength(1);
    expect(carts[0]).not.toBe(draftSet);
    expect(await statuses(Number(res.body.id))).toEqual(['in_cart']);
  });

  it('keeps tenants apart: another gym cannot assign onto the member', async () => {
    const set = await twoPlanActiveSet();
    const edit = await staff('post', `/user-memberships/${set.b}/edit-draft`);
    expect(edit.status).toBe(201);
    const res = await staff('post', '/user-memberships', otherGymId).send({
      member_id: set.owner, membership_plan_id: await plan(70), starts_at: TODAY,
    });
    expect(res.status).toBe(404);
    expect(await statuses(Number(edit.body.id))).toEqual(['in_cart']);
  });
});
