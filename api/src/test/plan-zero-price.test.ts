// #3641 — a Membership Plan may carry a base price of exactly €0.00: the Pricing section saves it,
// and the plan is assigned and committed by the existing workflows as one that owes nothing.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_ASSIGNMENTS } from './assignmentReads';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let centerId: number;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const authed = (req: any) => req.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
const today = () => new Date().toISOString().slice(0, 10);

/** An active, public plan with a monthly billing policy and no price yet. */
async function unpricedPlan(): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit, center_access_mode,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', 1, 'specific_centers', NULL, NULL, 0, 0)`, [gymId, `Zero ${uniq()}`]);
  await db.query('INSERT INTO membership_plan_centers (gym_id, membership_plan_id, center_id) VALUES (?, ?, ?)', [gymId, insertId, centerId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  return insertId as number;
}

async function member(): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'Zero Member', `zero-${uniq()}@test.com`]);
  return insertId as number;
}

beforeAll(async () => {
  gymId = await createTestGym('Zero Price Plan Gym');
  await createTestMembership(gymId, 'admin');
  const { insertId } = await db.query(
    `INSERT INTO centers (gym_id, name, status) VALUES (?, 'Main', 'active')`, [gymId]);
  centerId = insertId as number;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Membership Plan with a €0.00 base price (#3641)', () => {
  it('saves a price of 0.00 as the current price', async () => {
    const planId = await unpricedPlan();
    const res = await authed(request.put(`/membership-plans/${planId}/pricing`)).send({ price: '0.00' });
    expect(res.status).toBe(200);
    expect(res.body.current_price).toBe('0.00');
    const { rows } = await db.query<any>(
      `SELECT price, status FROM membership_plan_prices WHERE membership_plan_id = ?`, [planId]);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].price)).toBe(0);
    expect(rows[0].status).toBe('active');
  });

  it('still refuses a negative or malformed price', async () => {
    const planId = await unpricedPlan();
    for (const price of [-0.01, 'abc', '']) {
      const res = await authed(request.put(`/membership-plans/${planId}/pricing`)).send({ price });
      expect(res.status).toBe(400);
    }
  });

  it('assigns a zero-priced plan and commits it with nothing to pay', async () => {
    const planId = await unpricedPlan();
    expect((await authed(request.put(`/membership-plans/${planId}/pricing`)).send({ price: 0 })).status).toBe(200);
    const memberId = await member();

    const assigned = await authed(request.post(`/membership-plans/${planId}/assign`)).send({
      owner_member_id: memberId, beneficiary_member_ids: [memberId], starts_at: today(), promotion_ids: [],
    });
    expect(assigned.status).toBe(201);
    const assignmentId = Number(assigned.body.id);

    const { rows: setRows } = await db.query<any>(
      `SELECT DISTINCT j.product_set_id AS id FROM product_set_plan_snapshots j
         JOIN product_sets ps ON ps.id = j.product_set_id
        WHERE j.plan_snapshot_id = ? AND ps.status = 'in_cart'`, [assignmentId]);
    const review = await authed(request.get(`/product-sets/${setRows[0].id}/review`));
    expect(review.status).toBe(200);
    expect(Number(review.body.amount_due)).toBe(0);

    const activated = await authed(request.post(`/user-memberships/${assignmentId}/activate`)).send({});
    expect(activated.status).toBeLessThan(300);
    const { rows } = await db.query<any>(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [assignmentId]);
    expect(rows[0].status).toBe('active');
    const { rows: requests } = await db.query<any>(
      `SELECT COUNT(*) AS n FROM payment_requests WHERE gym_id = ? AND member_id = ?`, [gymId, memberId]);
    expect(Number(requests[0].n)).toBe(0);
  });
});
