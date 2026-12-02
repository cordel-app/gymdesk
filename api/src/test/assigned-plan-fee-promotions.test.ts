// #3753 — the Assigned Plan card's Membership Fee row names the Promotion that priced it.
//
// `GET /user-memberships/:id` reports `membership_fee_promotions`: the Promotion benefits the fee
// resolver applied to the current cycle, the same ones the Initial Payment's fee line carries. The
// regression is a Promotion whose Free Period waives the fee with no Membership Fee Benefit
// configured on it: the fee priced at €0 while the row's Promotion columns read a dash.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, createTestDraftAssignment, request,
} from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

let gymId: string;

beforeAll(async () => {
  gymId = await createTestGym();
  await createTestMembership(gymId, 'admin');
});

let planId: number;

async function draftAssignment(): Promise<number> {
  ({ insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'staff_only', '1')`,
    [gymId, `FeePromo-Plan-${uniq()}`],
  ));
  const { insertId: memberId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'Fee Promo', `fp-${uniq()}@test.com`],
  );
  return createTestDraftAssignment(gymId, memberId, planId, { config: { base_price: 50 } });
}

async function promotion(name: string, freeMonths: number, feeBenefit?: { action: string; value: number }) {
  const { insertId } = await db.query(
    `INSERT INTO promotions
       (gym_id, name, description, starts_at, ends_at, lifecycle_status, stackable,
        only_applicable_for_new_members, free_months, paid_months, bonus_months)
     VALUES (?, ?, '', '2026-01-01', '2099-12-31', 'active', 1, 0, ?, 6, 0)`,
    [gymId, name, freeMonths],
  );
  await db.query(
    'INSERT INTO promotion_membership_plans (gym_id, promotion_id, membership_plan_id) VALUES (?, ?, ?)',
    [gymId, insertId, planId],
  );
  if (feeBenefit) {
    await db.query(
      `INSERT INTO promotion_membership_fee_benefits (gym_id, promotion_id, duration_months, enabled, action, value)
       VALUES (?, ?, NULL, 1, ?, ?)`,
      [gymId, insertId, feeBenefit.action, feeBenefit.value],
    );
  }
  return insertId;
}

async function apply(umId: number, promotionId: number) {
  const res = await request.post(`/user-memberships/${umId}/promotions`)
    .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send({ promotion_id: promotionId });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
}

const detail = (umId: number) =>
  request.get(`/user-memberships/${umId}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

describe('GET /user-memberships/:id — membership_fee_promotions (#3753)', () => {
  it('names a Promotion whose Free Period waives the fee, with no fee benefit configured', async () => {
    const umId = await draftAssignment();
    const name = `Free first month ${uniq()}`;
    await apply(umId, await promotion(name, 1));

    const res = await detail(umId);
    expect(res.status).toBe(200);
    expect(res.body.membership_fee).toBe(0);
    expect(res.body.membership_fee_promotions).toEqual([
      { name, action: 'waive', value: null, period_status: 'free_promotion' },
    ]);
  });

  it('reports the fee discount a Promotion applied to the current cycle', async () => {
    const umId = await draftAssignment();
    const name = `Twenty off ${uniq()}`;
    await apply(umId, await promotion(name, 0, { action: 'percentage_discount', value: 20 }));

    const res = await detail(umId);
    expect(res.status).toBe(200);
    expect(res.body.membership_fee).toBe(40);
    expect(res.body.membership_fee_promotions).toEqual([
      { name, action: 'percentage_discount', value: 20, period_status: 'pay_promotion' },
    ]);
  });

  it('is empty when no Promotion is applied', async () => {
    const umId = await draftAssignment();
    const res = await detail(umId);
    expect(res.status).toBe(200);
    expect(res.body.membership_fee_promotions).toEqual([]);
  });
});
