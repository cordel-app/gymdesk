// #4255 — the Add Plan card prices a `per_member` Membership Fee for every
// beneficiary the member ticked: `GET /me/membership-plans/:id/overview?beneficiaries=N`
// quotes N fees through the engine (the fee item's `line_price` and the Initial
// Payment alike), while a `per_family` fee stays one fee whatever N is.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

let gymId: string;
let userId: string;
let perMemberPlanId: number;
let perFamilyPlanId: number;
const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

async function plan(scope: 'per_member' | 'per_family'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit, membership_fee_scope)
     VALUES (?, ?, 'active', 'public', 'family', ?)`, [gymId, `PMF ${scope} ${uniq()}`, scope]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 30, '2020-01-01', 'active')`, [gymId, insertId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  return insertId;
}

beforeAll(async () => {
  gymId = await createTestGym();
  userId = `pmf-${uniq()}`;
  await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'PMF Member', `${userId}@test.com`, userId]);
  await createTestMembership(gymId, 'member', userId);
  perMemberPlanId = await plan('per_member');
  perFamilyPlanId = await plan('per_family');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const h = () => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId });
const asMember = () => vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as any);
const overview = async (planId: number, query = '') => {
  asMember();
  const res = await request.get(`/me/membership-plans/${planId}/overview${query}`).set(h());
  expect(res.status).toBe(200);
  return res.body.overview;
};

describe('per-member Membership Fee in the Add Plan quote (#4255)', () => {
  it('quotes one fee for one beneficiary', async () => {
    const o = await overview(perMemberPlanId);
    expect(o.membership_fee).toMatchObject({ price: 30, units: 1, line_price: 30, scope: 'per_member' });
  });

  it('quotes two members at 30.00 each as 60.00, in the item and in the Initial Payment', async () => {
    const one = await overview(perMemberPlanId);
    const two = await overview(perMemberPlanId, '?beneficiaries=2');
    expect(two.membership_fee).toMatchObject({ price: 30, units: 2, line_price: 60 });
    // The engine multiplied the fee: the first charge and the Initial Payment are twice one member's.
    expect(two.membership_fee.first_charge.actual_charge).toBeCloseTo(one.membership_fee.first_charge.actual_charge * 2, 2);
    expect(two.initial_payment).toBeCloseTo(one.initial_payment * 2, 2);
  });

  it('never multiplies a per-family fee', async () => {
    const one = await overview(perFamilyPlanId);
    const three = await overview(perFamilyPlanId, '?beneficiaries=3');
    expect(three.membership_fee).toMatchObject({ price: 30, units: 1, line_price: 30, scope: 'per_family' });
    expect(three.initial_payment).toBeCloseTo(one.initial_payment, 2);
  });

  it('refuses a beneficiary count that is not a positive integer', async () => {
    for (const bad of ['0', '-1', '1.5', 'two', '51']) {
      asMember();
      const res = await request.get(`/me/membership-plans/${perMemberPlanId}/overview?beneficiaries=${bad}`).set(h());
      expect(res.status).toBe(400);
    }
  });
});
