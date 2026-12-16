// #4471 stage 3 — every plan of an Active Product Set is edited as an assignment of its own. An edit
// addressed to one plan (an in-place edit through the bridge, `⋮ → Edit`, a reprice) makes a new
// version that copies that plan's snapshot alone; every other plan stays linked unchanged and keeps
// its own assignment, whichever plan of the set — first or further — is the one edited.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const staff = (method: 'post' | 'get' | 'put', path: string, gym = gymId) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, 6, 0, 0)`, [gymId, `ASP-Plan-${uniq()}`]);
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
/** A member whose Active Product Set holds two plans, each its own assignment: `a` first, `b` further. */
async function twoPlanActiveSet() {
  const { insertId: owner } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Active Set Plans Member', `asp-${uniq()}@t.com`]);
  const firstPlan = await plan(30);
  const secondPlan = await plan(50);
  const a = await assign(owner, firstPlan);
  const b = await assign(owner, secondPlan);
  const act = await staff('post', `/user-memberships/${a}/activate`).send({ confirm: true });
  expect(act.status, JSON.stringify(act.body)).toBe(200);
  expect(await statuses(a, b)).toEqual(['active', 'active']);
  return { owner: Number(owner), a, b, firstPlan, secondPlan };
}
const statuses = async (...ids: number[]) => Promise.all(ids.map(async (id) => (await db.query<any>(
  'SELECT assignment_status FROM plan_snapshots WHERE id = ? AND anchor_plan_snapshot_id = id', [id])).rows[0]?.assignment_status));
/** The plans of the owner's set in `status`: [assignment, snapshot, copied from, fee benefit action]. */
const plansOf = async (owner: number, status: string) => (await db.query<any>(
  `SELECT s.anchor_plan_snapshot_id AS anchor, s.id, s.copied_from_plan_snapshot_id AS cf, s.personal_fee_benefit_action AS fb,
          s.membership_fee_price AS fee
     FROM product_sets ps JOIN product_set_plan_snapshots j ON j.product_set_id = ps.id AND j.entitlement_only = 0
     JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
    WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ps.status = ? ORDER BY j.id`, [gymId, owner, status])).rows
  .map((r: any) => ({ anchor: Number(r.anchor), id: Number(r.id), cf: r.cf == null ? null : Number(r.cf), fb: r.fb ?? 'no_benefit', fee: Number(r.fee) }));

beforeAll(async () => {
  gymId = await createTestGym('Active set plans per assignment gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Active set plans per assignment other gym');
  await createTestMembership(otherGymId, 'admin');
});
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('an in-place edit of one plan of an Active set (#4471 stage 3)', () => {
  it('edits the further plan alone: the first plan stays linked unchanged and both keep their assignments', async () => {
    const { owner, a, b } = await twoPlanActiveSet();
    const [firstBefore] = await plansOf(owner, 'active');

    const res = await staff('put', `/user-memberships/${b}/fee-benefit`).send({ action: 'percentage_discount', value: 10 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.personal_fee_benefit.action).toBe('percentage_discount');

    const [first, second] = await plansOf(owner, 'active');
    expect(first).toEqual(firstBefore);
    expect(second.anchor).toBe(b);
    expect(second.fb).toBe('percentage_discount');
    expect(await statuses(a, b)).toEqual(['active', 'active']);
  });

  it('edits the first plan alone and leaves the further plan as it was', async () => {
    const { owner, a, b } = await twoPlanActiveSet();
    const [, secondBefore] = await plansOf(owner, 'active');
    const res = await staff('put', `/user-memberships/${a}/fee-benefit`).send({ action: 'percentage_discount', value: 5 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [first, second] = await plansOf(owner, 'active');
    expect([first.anchor, first.fb]).toEqual([a, 'percentage_discount']);
    expect(second).toEqual(secondBefore);
    expect(await statuses(a, b)).toEqual(['active', 'active']);
  });

  it('a new price applied to the further plan\'s Membership Plan reprices that plan alone', async () => {
    const { owner, a, b, secondPlan } = await twoPlanActiveSet();
    await db.query(`UPDATE membership_plan_prices SET status = 'inactive', valid_to = DATE_SUB(UTC_DATE(), INTERVAL 1 DAY)
                     WHERE membership_plan_id = ?`, [secondPlan]);
    await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                    VALUES (?, ?, 65, UTC_DATE(), 'active')`, [gymId, secondPlan]);
    const res = await staff('post', `/membership-plans/${secondPlan}/pricing/apply-to-assigned-plans`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.updated).toBe(1);
    const [first, second] = await plansOf(owner, 'active');
    expect([first.anchor, first.fee]).toEqual([a, 30]);
    expect([second.anchor, second.fee]).toEqual([b, 65]);
    expect(await statuses(a, b)).toEqual(['active', 'active']);
  });
});

describe('⋮ → Edit on one plan of an Active set (#4471 stage 3)', () => {
  it('opens a Draft that copies the further plan alone, and is idempotent', async () => {
    const { owner, a, b } = await twoPlanActiveSet();
    const [firstActive, secondActive] = await plansOf(owner, 'active');

    const res = await staff('post', `/user-memberships/${b}/edit-draft`);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const [first, second] = await plansOf(owner, 'in_cart');
    expect(first).toEqual(firstActive);
    expect(second.id).toBe(res.body.id);
    expect(second.anchor).toBe(res.body.id);
    expect(second.cf).toBe(secondActive.id);
    expect(await statuses(a, b, res.body.id)).toEqual(['active', 'active', 'in_cart']);

    const again = await staff('post', `/user-memberships/${b}/edit-draft`);
    expect([again.status, again.body.id]).toEqual([200, res.body.id]);
  });

  it('a second plan edited while the Draft is open joins the same Draft', async () => {
    const { owner, a, b } = await twoPlanActiveSet();
    const onB = await staff('post', `/user-memberships/${b}/edit-draft`);
    expect(onB.status).toBe(201);
    const onA = await staff('post', `/user-memberships/${a}/edit-draft`);
    expect(onA.status, JSON.stringify(onA.body)).toBe(201);
    expect(onA.body.id).not.toBe(onB.body.id);
    const cart = await plansOf(owner, 'in_cart');
    expect(cart.map((p) => p.anchor)).toEqual([onA.body.id, onB.body.id]);
  });

  it('committing the edit of the further plan replaces that plan alone', async () => {
    const { owner, a, b } = await twoPlanActiveSet();
    const [firstActive] = await plansOf(owner, 'active');
    const draft = await staff('post', `/user-memberships/${b}/edit-draft`);
    const commit = await staff('post', `/user-memberships/${draft.body.id}/activate`).send({ confirm: true });
    expect(commit.status, JSON.stringify(commit.body)).toBe(200);

    expect(await statuses(a, b, draft.body.id)).toEqual(['active', 'superseded', 'active']);
    const [first, second] = await plansOf(owner, 'active');
    expect(first).toEqual(firstActive);
    expect(second.anchor).toBe(draft.body.id);
  });

  it('committing the edit of the first plan leaves the further plan running', async () => {
    const { owner, a, b } = await twoPlanActiveSet();
    const draft = await staff('post', `/user-memberships/${a}/edit-draft`);
    expect(draft.status).toBe(201);
    const commit = await staff('post', `/user-memberships/${draft.body.id}/activate`).send({ confirm: true });
    expect(commit.status, JSON.stringify(commit.body)).toBe(200);

    expect(await statuses(a, b, draft.body.id)).toEqual(['superseded', 'active', 'active']);
    expect((await plansOf(owner, 'active')).map((p) => p.anchor)).toEqual([draft.body.id, b]);
  });

  it('keeps tenants apart', async () => {
    const { owner, b } = await twoPlanActiveSet();
    const res = await staff('post', `/user-memberships/${b}/edit-draft`, otherGymId);
    expect(res.status).toBe(404);
    expect(await plansOf(owner, 'in_cart')).toEqual([]);
  });
});
