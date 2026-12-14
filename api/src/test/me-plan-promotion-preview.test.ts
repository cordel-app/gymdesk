// #4200 — the Add Plan card's Initial Payment reflects the Promotion the member
// applied: `GET /me/membership-plans/:id/overview?promotion_id=` prices the
// plan's first billing event through the engine with that Promotion standing,
// judged by the plan choice's own rule, and leaves the plain quote unchanged.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
let otherGymId: string;
let userId: string;
let planId: number;
let otherPlanId: number;
const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function plan(gym: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', '1')`, [gym, `PPV Plan ${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 40, '2020-01-01', 'active')`, [gym, insertId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gym, insertId]);
  return insertId;
}

async function promotion(gym: string, forPlan: number, opts: { enrollment?: string; appliesTo?: string } = {}): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status, stackable,
                             only_applicable_for_new_members, paid_months, applies_to, enrollment_status)
     VALUES (?, ?, '2026-01-01', '2099-12-31', 'active', 1, 0, 12, ?, ?)`,
    [gym, `PPV Promo ${uniq()}`, opts.appliesTo ?? 'membership_plan', opts.enrollment ?? 'public']);
  await db.query('INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)',
    [gym, insertId, forPlan]);
  await db.query(
    `INSERT INTO promotion_membership_fee_benefits (gym_id, promotion_id, duration_months, enabled, action, value)
     VALUES (?, ?, 3, 1, 'percentage_discount', 50)`, [gym, insertId]);
  return insertId;
}

beforeAll(async () => {
  gymId = await createTestGym();
  otherGymId = await createTestGym();
  userId = `ppv-${uniq()}`;
  await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'PPV Member', `${userId}@test.com`, userId]);
  await createTestMembership(gymId, 'member', userId);
  planId = await plan(gymId);
  otherPlanId = await plan(gymId);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const h = () => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId });
const overview = (query = '') => {
  vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as any);
  return request.get(`/me/membership-plans/${planId}/overview${query}`).set(h());
};

describe('GET /me/membership-plans/:id/overview?promotion_id= (#4200)', () => {
  it('prices the Initial Payment with the applied Promotion', async () => {
    const promo = await promotion(gymId, planId);
    const plain = await overview();
    expect(plain.status).toBe(200);
    const base = plain.body.overview.initial_payment;
    expect(base).toBeGreaterThan(0);

    const withPromo = await overview(`?promotion_id=${promo}`);
    expect(withPromo.status).toBe(200);
    // #4378 — the quote is the prorated stretch to the 1st unless today is the 1st, and each
    // figure is rounded to the cent on its own, so half of it can differ by one cent.
    expect(Math.abs(withPromo.body.overview.initial_payment - base / 2)).toBeLessThanOrEqual(0.01);

    // The plain quote is untouched by the preview.
    const again = await overview();
    expect(again.body.overview.initial_payment).toBe(base);
  });

  it('refuses a malformed promotion_id', async () => {
    const res = await overview('?promotion_id=abc');
    expect(res.status).toBe(400);
  });

  it('refuses a Promotion not compatible with the plan', async () => {
    const promo = await promotion(gymId, otherPlanId);
    const res = await overview(`?promotion_id=${promo}`);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it('refuses a Staff Only Promotion', async () => {
    const promo = await promotion(gymId, planId, { enrollment: 'staff_only' });
    const res = await overview(`?promotion_id=${promo}`);
    expect(res.status).toBe(400);
  });

  it("refuses another gym's Promotion", async () => {
    const promo = await promotion(otherGymId, await plan(otherGymId));
    const res = await overview(`?promotion_id=${promo}`);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });
});

describe('the Membership Fee item and Centers of the overview (#4200 stage 2)', () => {
  it('reports the fee as an item with the applied Promotion on its first charge', async () => {
    const promo = await promotion(gymId, planId);
    const res = await overview(`?promotion_id=${promo}`);
    expect(res.status).toBe(200);
    const fee = res.body.overview.membership_fee;
    expect(fee).toMatchObject({ price: 40, scope: 'per_family' });
    expect(fee.first_charge.adjustments.some((a: any) => a.source === 'promotion' && a.action === 'percentage_discount')).toBe(true);
  });

  it("names the member's default center for a plan granting it", async () => {
    const { insertId: centerId } = await db.query(
      'INSERT INTO centers (gym_id, name, status) VALUES (?, ?, ?)', [gymId, `PPV Center ${uniq()}`, 'active']);
    const { rows } = await db.query<{ id: number; name: string }>('SELECT id, name FROM members WHERE gym_id = ? AND clerk_user_id = ?', [gymId, userId]);
    await db.query('INSERT INTO member_centers (gym_id, member_id, center_id, is_default) VALUES (?, ?, ?, 1)', [gymId, rows[0].id, centerId]);
    await db.query("UPDATE membership_plans SET center_access_mode = 'member_default_center' WHERE id = ?", [planId]);
    const res = await overview();
    expect(res.status).toBe(200);
    const { rows: c } = await db.query<{ name: string }>('SELECT name FROM centers WHERE id = ?', [centerId]);
    expect(res.body.overview.center_access).toMatchObject({ mode: 'member_default_center', default_center_name: c[0].name });
    await db.query("UPDATE membership_plans SET center_access_mode = 'specific_centers' WHERE id = ?", [planId]);
  });
});
