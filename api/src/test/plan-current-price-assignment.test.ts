// #3886 — a Membership Plan is assigned at its current catalogue price, whatever
// the assignment's `starts_at`. Before the fix the price window covering the
// start date was used, so a start before the current row's `valid_from` froze a
// NULL fee (the Membership Fee vanished from billing) and a past start could pick
// a historical row.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

function dayOffset(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

async function createPlan(gymId: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', '1')`,
    [gymId, `CPA-Plan-${uniq()}`],
  );
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`,
    [gymId, insertId],
  );
  return insertId;
}

async function addPrice(
  gymId: string, planId: number, price: number, validFrom: string, validTo: string | null = null,
  status: 'active' | 'inactive' = 'active',
): Promise<void> {
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, valid_to, status)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [gymId, planId, price, validFrom, validTo, status],
  );
}

async function createMember(gymId: string): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'CPA Member', `cpa-${uniq()}@test.com`],
  );
  return insertId;
}

const assign = (gymId: string, body: Record<string, unknown>) =>
  request.post('/user-memberships').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body);

const getAssignment = (gymId: string, id: number | string) =>
  request.get(`/user-memberships/${id}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

describe('assigning a plan at its current price (#3886)', () => {
  let gymId: string;
  let planId: number;

  beforeAll(async () => {
    gymId = await createTestGym('CPA Gym');
    await createTestMembership(gymId, 'admin');
    planId = await createPlan(gymId);
    // A historical €30 row that ended, then the current €50 row from 10 days ago.
    await addPrice(gymId, planId, 30, dayOffset(-400), dayOffset(-11), 'inactive');
    await addPrice(gymId, planId, 50, dayOffset(-10));
  });

  it.each([
    ['before the current row\'s valid_from (inside the historical window)', -100],
    ['before every price row', -500],
    ['on the current row\'s valid_from', -10],
    ['after the current row\'s valid_from', 5],
  ])('freezes €50 when starts_at is %s', async (_label, offset) => {
    const res = await assign(gymId, {
      member_id: await createMember(gymId), membership_plan_id: planId, starts_at: dayOffset(offset as number),
    });
    expect(res.status).toBe(201);
    const { body } = await getAssignment(gymId, res.body.id);
    expect(body.snapshot.membership_fee_price).toBe(50);
  });

  it('applies the current price through the Plans page bulk assign too', async () => {
    const memberId = await createMember(gymId);
    const res = await request
      .post(`/membership-plans/${planId}/assign`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({ member_ids: [memberId], owner_member_id: memberId, starts_at: dayOffset(-100) });
    expect(res.status).toBe(201);
    const { body } = await getAssignment(gymId, res.body.id);
    expect(body.snapshot.membership_fee_price).toBe(50);
  });

  it('keeps an existing assignment\'s frozen price when the catalogue price changes', async () => {
    const res = await assign(gymId, {
      member_id: await createMember(gymId), membership_plan_id: planId, starts_at: dayOffset(0),
    });
    expect(res.status).toBe(201);
    await db.query(
      'UPDATE membership_plan_prices SET price = 90 WHERE membership_plan_id = ? AND valid_to IS NULL', [planId],
    );
    const { body } = await getAssignment(gymId, res.body.id);
    expect(body.snapshot.membership_fee_price).toBe(50);
    await db.query(
      'UPDATE membership_plan_prices SET price = 50 WHERE membership_plan_id = ? AND valid_to IS NULL', [planId],
    );
  });

  it('assigns a plan whose only price starts later at that next price, not NULL', async () => {
    const future = await createPlan(gymId);
    await addPrice(gymId, future, 65, dayOffset(20));
    const res = await assign(gymId, {
      member_id: await createMember(gymId), membership_plan_id: future, starts_at: dayOffset(0),
    });
    expect(res.status).toBe(201);
    const { body } = await getAssignment(gymId, res.body.id);
    expect(body.snapshot.membership_fee_price).toBe(65);
  });
});
