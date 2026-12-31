// #4200 stage 3 / #4225 — the Members App's plan choice with a Promotion that requires a Product
// the plan does not include: the overview shows it as the Promotion's own optional item, the
// assignment refuses it until the member confirms (`409 promotion_requires_products`, #3651's
// rule), and once confirmed the Product is added to the plan snapshot once, as an optional line.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
let userId: string;
let memberId: number;
let planId: number;
let promotionId: number;
let tshirtId: number;
const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

beforeAll(async () => {
  gymId = await createTestGym();
  userId = `mprp-${uniq()}`;
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'MPRP Member', `${userId}@test.com`, userId]);
  memberId = Number(insertId);
  await createTestMembership(gymId, 'member', userId);
  const plan = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', '1')`, [gymId, `MPRP Plan ${uniq()}`]);
  planId = Number(plan.insertId);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 40, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  const product = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, availability, is_system)
     VALUES (?, ?, 'service', 25, 'EUR', 'once', 'active', 'available', 0)`, [gymId, `T-shirt ${uniq()}`]);
  tshirtId = Number(product.insertId);
  const promo = await db.query(
    `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status, stackable,
                             only_applicable_for_new_members, paid_months, applies_to, enrollment_status)
     VALUES (?, ?, '2026-01-01', '2099-12-31', 'active', 1, 0, 12, 'membership_plan', 'public')`, [gymId, `MPRP Promo ${uniq()}`]);
  promotionId = Number(promo.insertId);
  await db.query('INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)',
    [gymId, promotionId, planId]);
  await db.query(`INSERT INTO promotion_membership_fee_benefits (gym_id, promotion_id, duration_months, enabled, action, value)
                  VALUES (?, ?, 3, 1, 'percentage_discount', 50)`, [gymId, promotionId]);
  await db.query(
    `INSERT INTO promotion_oneoff (gym_id, promotion_id, product_id, quantity, \`action\`, \`value\`, requirement)
     VALUES (?, ?, ?, 1, 'fixed_price', 10, 'mandatory')`, [gymId, promotionId, tshirtId]);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const as = () => {
  vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as any);
  return { Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId };
};

describe('a Promotion requiring a Product the plan does not include (#4200 stage 3)', () => {
  it('lists the required Product on the offered Promotion', async () => {
    const res = await request.get('/me/membership-plans').set(as());
    expect(res.status).toBe(200);
    const offer = res.body.plans.find((p: any) => p.id === planId);
    const promo = offer.promotions.find((p: any) => p.id === promotionId);
    expect(promo.required_products).toEqual([expect.objectContaining({ product_id: tshirtId, section: 'oneoff' })]);
  });

  it('shows it in the overview as an optional item the Promotion brings', async () => {
    const res = await request.get(`/me/membership-plans/${planId}/overview?promotion_id=${promotionId}`).set(as());
    expect(res.status).toBe(200);
    const item = res.body.overview.products.find((p: any) => p.product_id === tshirtId);
    expect(item).toMatchObject({ mandatory: false, promotion_only: true, required_by_promotion_ids: [promotionId] });
  });

  it('refuses the assignment until the member confirms, creating nothing', async () => {
    const res = await request.post(`/me/membership-plans/${planId}/assign`).set(as())
      .send({ promotion_ids: [promotionId] });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('promotion_requires_products');
    expect(res.body.products.map((p: any) => p.id)).toEqual([tshirtId]);
    const { rows } = await db.query<any>(`SELECT ps.id FROM product_sets ps WHERE ps.gym_id = ? AND ps.owner_member_id = ?
        AND EXISTS (SELECT 1 FROM product_set_plan_snapshots j WHERE j.product_set_id = ps.id)`,
      [gymId, memberId]);
    expect(rows).toHaveLength(0);
  });

  it('adds the Product once, as an optional plan line, when confirmed', async () => {
    const res = await request.post(`/me/membership-plans/${planId}/assign`).set(as())
      .send({ promotion_ids: [promotionId], confirm_required_products: true });
    expect(res.status).toBe(201);
    const { rows } = await db.query<any>(
      `SELECT l.product_id, l.mandatory FROM plan_oneoff_snapshots l
         JOIN product_set_plan_snapshots j ON j.plan_snapshot_id = l.plan_snapshot_id
        WHERE j.product_set_id = ?`, [res.body.id]);
    expect(rows.filter((r: any) => Number(r.product_id) === tshirtId)).toEqual([expect.objectContaining({ mandatory: 0 })]);
  });
});
