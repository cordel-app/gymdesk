// #4331 — Apply by default, per Promotion–Plan association.
//
// `PUT /promotions/:id/plans` persists `default_plan_ids` and refuses a default
// that does not stack with another active Promotion applied by default to the
// same Plan (`409 default_promotion_conflict`, nothing written); the conflict
// read answers the same thing before saving; `PUT /promotions/:id` refuses
// making a default non-stackable or active into a conflict; and both catalogue
// reads report the flag so the Admin and the Members App can preselect it.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

let gymId: string;
let otherGymId: string;
let memberUserId: string;

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

beforeAll(async () => {
  gymId = await createTestGym('Apply By Default Gym');
  otherGymId = await createTestGym('Apply By Default Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  memberUserId = `abd-${uniq()}`;
  await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'ABD Member', `${memberUserId}@test.com`, memberUserId]);
  await createTestMembership(gymId, 'member', memberUserId);
});

async function createPlan(gym = gymId): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', '1')`, [gym, `ABD Plan ${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 40, '2020-01-01', 'active')`, [gym, insertId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gym, insertId]);
  return insertId;
}

async function createPromo(
  planIds: number[], opts: { stackable?: boolean; status?: string; isDefault?: boolean; gym?: string } = {},
): Promise<number> {
  const gym = opts.gym ?? gymId;
  const { insertId } = await db.query(
    `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status, stackable,
                             only_applicable_for_new_members, paid_months, applies_to, enrollment_status)
     VALUES (?, ?, '2026-01-01', '2099-12-31', ?, ?, 0, 12, 'membership_plan', 'public')`,
    [gym, `ABD Promo ${uniq()}`, opts.status ?? 'active', opts.stackable === false ? 0 : 1]);
  for (const planId of planIds) {
    await db.query(
      'INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id, apply_by_default) VALUES (?, ?, ?, ?)',
      [gym, insertId, planId, opts.isDefault ? 1 : 0]);
  }
  await db.query(
    `INSERT INTO promotion_membership_fee_benefits (gym_id, promotion_id, duration_months, enabled, action, value)
     VALUES (?, ?, 3, 1, 'percentage_discount', 50)`, [gym, insertId]);
  return insertId;
}

const putPlans = (promoId: number, body: Record<string, unknown>, gym = gymId) =>
  request.put(`/promotions/${promoId}/plans`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym).send(body);

async function storedDefaults(promoId: number): Promise<number[]> {
  const { rows } = await db.query(
    'SELECT membership_plan_id FROM promotion_membership_plans WHERE promotion_id = ? AND apply_by_default = 1 ORDER BY membership_plan_id',
    [promoId]);
  return rows.map((r: any) => Number(r.membership_plan_id));
}

describe('PUT /promotions/:id/plans — default_plan_ids (#4331)', () => {
  it('persists the flag per association and reports it on GET', async () => {
    const a = await createPlan();
    const b = await createPlan();
    const promo = await createPromo([]);
    const res = await putPlans(promo, { membership_plan_ids: [a, b], default_plan_ids: [b] });
    expect(res.status).toBe(200);
    expect(await storedDefaults(promo)).toEqual([b]);

    const get = await request.get(`/promotions/${promo}/plans`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(get.status).toBe(200);
    const byId = Object.fromEntries(get.body.map((p: any) => [p.id, p.apply_by_default]));
    expect(byId).toEqual({ [a]: false, [b]: true });
  });

  it('keeps the stored flags of kept plans when default_plan_ids is absent', async () => {
    const a = await createPlan();
    const b = await createPlan();
    const promo = await createPromo([]);
    await putPlans(promo, { membership_plan_ids: [a, b], default_plan_ids: [a] });
    const res = await putPlans(promo, { membership_plan_ids: [a, b] });
    expect(res.status).toBe(200);
    expect(await storedDefaults(promo)).toEqual([a]);
  });

  it('refuses a default plan that is not selected', async () => {
    const a = await createPlan();
    const b = await createPlan();
    const promo = await createPromo([]);
    const res = await putPlans(promo, { membership_plan_ids: [a], default_plan_ids: [b] });
    expect(res.status).toBe(400);
  });

  it('refuses two non-stackable defaults on one plan and writes nothing', async () => {
    const plan = await createPlan();
    const existing = await createPromo([plan], { stackable: false, isDefault: true });
    const promo = await createPromo([plan], { stackable: false });
    const res = await putPlans(promo, { membership_plan_ids: [plan], default_plan_ids: [plan] });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('default_promotion_conflict');
    expect(res.body.conflicts).toHaveLength(1);
    expect(res.body.conflicts[0].membership_plan_id).toBe(plan);
    expect(res.body.conflicts[0].promotions.map((p: any) => p.id)).toEqual([existing]);
    expect(res.body.conflicts[0].promotions[0]).toHaveProperty('image_thumbnail_url');
    expect(await storedDefaults(promo)).toEqual([]);
  });

  it('refuses a stackable default beside a non-stackable default', async () => {
    const plan = await createPlan();
    await createPromo([plan], { stackable: false, isDefault: true });
    const promo = await createPromo([plan], { stackable: true });
    const res = await putPlans(promo, { membership_plan_ids: [plan], default_plan_ids: [plan] });
    expect(res.status).toBe(409);
  });

  it('allows two stackable defaults on one plan', async () => {
    const plan = await createPlan();
    await createPromo([plan], { stackable: true, isDefault: true });
    const promo = await createPromo([plan], { stackable: true });
    const res = await putPlans(promo, { membership_plan_ids: [plan], default_plan_ids: [plan] });
    expect(res.status).toBe(200);
    expect(await storedDefaults(promo)).toEqual([plan]);
  });

  it('is not blocked by an inactive default or by a default on another plan', async () => {
    const plan = await createPlan();
    const other = await createPlan();
    await createPromo([plan], { stackable: false, isDefault: true, status: 'inactive' });
    await createPromo([other], { stackable: false, isDefault: true });
    const promo = await createPromo([plan], { stackable: false });
    const res = await putPlans(promo, { membership_plan_ids: [plan], default_plan_ids: [plan] });
    expect(res.status).toBe(200);
  });

  it('never reaches another gym', async () => {
    const plan = await createPlan();
    const promo = await createPromo([plan]);
    const res = await putPlans(promo, { membership_plan_ids: [plan], default_plan_ids: [plan] }, otherGymId);
    expect(res.status).toBe(404);
  });
});

describe('GET /promotions/default-conflicts (#4331)', () => {
  const conflicts = (q: string) =>
    request.get(`/promotions/default-conflicts?${q}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

  it('lists the defaults a candidate would conflict with, judged with the form\'s stackable flag', async () => {
    const plan = await createPlan();
    const existing = await createPromo([plan], { stackable: false, isDefault: true });
    const promo = await createPromo([plan], { stackable: true });
    const res = await conflicts(`membership_plan_id=${plan}&stackable=true&promotion_id=${promo}`);
    expect(res.status).toBe(200);
    expect(res.body.conflicts.map((p: any) => p.id)).toEqual([existing]);
  });

  it('answers none for a compatible candidate and never compares a Promotion with itself', async () => {
    const plan = await createPlan();
    const self = await createPromo([plan], { stackable: false, isDefault: true });
    const res = await conflicts(`membership_plan_id=${plan}&stackable=false&promotion_id=${self}`);
    expect(res.status).toBe(200);
    expect(res.body.conflicts).toEqual([]);
  });

  it('refuses a missing stackable flag', async () => {
    const plan = await createPlan();
    expect((await conflicts(`membership_plan_id=${plan}`)).status).toBe(400);
  });
});

describe('PUT /promotions/:id keeps defaults compatible (#4331)', () => {
  it('refuses making a default non-stackable beside another default', async () => {
    const plan = await createPlan();
    await createPromo([plan], { stackable: true, isDefault: true });
    const promo = await createPromo([plan], { stackable: true, isDefault: true });
    const res = await request.put(`/promotions/${promo}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({ stackable: false });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('default_promotion_conflict');
    const { rows } = await db.query('SELECT stackable FROM promotions WHERE id = ?', [promo]);
    expect(Number(rows[0].stackable)).toBe(1);
  });

  it('refuses activating a non-stackable default beside another default', async () => {
    const plan = await createPlan();
    await createPromo([plan], { stackable: false, isDefault: true });
    const promo = await createPromo([plan], { stackable: false, isDefault: true, status: 'inactive' });
    const res = await request.put(`/promotions/${promo}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({ lifecycle_status: 'active' });
    expect(res.status).toBe(409);
  });
});

describe('catalogue reads report the flag (#4331)', () => {
  it('GET /promotions?membership_plan_id= reports apply_by_default for that plan', async () => {
    const plan = await createPlan();
    const def = await createPromo([plan], { isDefault: true });
    const plain = await createPromo([plan]);
    const res = await request.get(`/promotions?lifecycle_status=active&membership_plan_id=${plan}`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.body.map((p: any) => [p.id, p.apply_by_default]));
    expect(byId[def]).toBe(true);
    expect(byId[plain]).toBe(false);
  });

  it('GET /me/membership-plans reports apply_by_default per plan', async () => {
    const plan = await createPlan();
    const other = await createPlan();
    const promo = await createPromo([plan, other]);
    await db.query('UPDATE promotion_membership_plans SET apply_by_default = 1 WHERE promotion_id = ? AND membership_plan_id = ?',
      [promo, plan]);
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: memberUserId } as any);
    const res = await request.get('/me/membership-plans').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const find = (id: number) => res.body.plans.find((p: any) => p.id === id).promotions.find((p: any) => p.id === promo);
    expect(find(plan).apply_by_default).toBe(true);
    expect(find(other).apply_by_default).toBe(false);
  });
});
