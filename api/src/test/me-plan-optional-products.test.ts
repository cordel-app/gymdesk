// #4042 — an optional Product of a plan is unselected until the member adds it:
// `GET /me/membership-plans` quotes the plan with every optional line declined,
// and the `/:id/overview` re-quote for a selection reports the recurring total
// with the optionals billed on the plan's cadence and whether the Initial
// Payment carries one.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
let userId: string;
let planId: number;
let lockerId: number;
let towelId: number;
const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function product(name: string, frequency: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
     VALUES (?, ?, 'fee', ?, 'active', 'public', 'EUR', 10, 'inclusive')`,
    [gymId, name, frequency]);
  return insertId;
}

beforeAll(async () => {
  gymId = await createTestGym();
  userId = `opt-${uniq()}`;
  await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'OPT Member', `${userId}@test.com`, userId]);
  await createTestMembership(gymId, 'member', userId);
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', '1')`, [gymId, `OPT Plan ${uniq()}`]);
  planId = insertId;
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 40, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  lockerId = await product(`Locker ${uniq()}`, 'month');
  towelId = await product(`Towel ${uniq()}`, 'once');
  await db.query(`INSERT INTO membership_plan_periodical (gym_id, membership_plan_id, product_id, quantity, mandatory)
                  VALUES (?, ?, ?, 1, 0)`, [gymId, planId, lockerId]);
  await db.query(`INSERT INTO membership_plan_oneoff (gym_id, membership_plan_id, product_id, quantity, mandatory)
                  VALUES (?, ?, ?, 1, 0)`, [gymId, planId, towelId]);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const h = () => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId });
const asMember = () => vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as any);

describe('optional Products in the plan quote (#4042)', () => {
  let baseInitial: number;

  it('quotes the catalogue with every optional Product unselected', async () => {
    asMember();
    const res = await request.get('/me/membership-plans').set(h());
    expect(res.status).toBe(200);
    const o = res.body.plans.find((p: any) => p.id === planId).overview;
    expect(o.products.every((p: any) => p.declined)).toBe(true);
    expect(o.recurring_total_incl_optionals).toBeNull();
    expect(o.initial_includes_optionals).toBe(false);
    baseInitial = o.initial_payment;
    expect(typeof baseInitial).toBe('number');
  });

  it('adds a selected optional on the plan cadence to the recurring total and the initial payment', async () => {
    asMember();
    const res = await request.get(`/me/membership-plans/${planId}/overview?declined=oneoff:${towelId}`).set(h());
    expect(res.status).toBe(200);
    const o = res.body.overview;
    const locker = o.products.find((p: any) => p.product_id === lockerId);
    expect(locker.declined).toBe(false);
    expect(o.recurring_total_incl_optionals).toBeCloseTo(40 + locker.final_line_price_incl_tax, 2);
    expect(o.initial_includes_optionals).toBe(true);
    expect(o.initial_payment).toBeGreaterThan(baseInitial);
  });

  it('keeps the plan price for a selected one-off optional, which only the initial payment carries', async () => {
    asMember();
    const res = await request.get(`/me/membership-plans/${planId}/overview?declined=periodical:${lockerId}`).set(h());
    expect(res.status).toBe(200);
    expect(res.body.overview.recurring_total_incl_optionals).toBeNull();
    expect(res.body.overview.initial_includes_optionals).toBe(true);
  });
});
