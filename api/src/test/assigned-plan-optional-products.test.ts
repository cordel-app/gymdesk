// #4158 — an Assigned Plan's Optional Products are toggles: a staff assignment can start with
// every Optional line off (`declined_benefits: 'all_optional'`), the Draft's read reports the
// Plan's Optional lines it does not hold (`snapshot.optional_offers`), and the section `PUT`
// turns one on (the Plan's own line) or off again, so it is never lost from the form.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

let gymId: string;
let otherGymId: string;
let planId: number;
let lockerId: number;
let towelId: number;
let keyId: number;

const h = (gym = gymId) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gym });

async function product(name: string, type: string, frequency: string, amount: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
     VALUES (?, ?, ?, ?, 'active', 'public', 'EUR', ?, 'inclusive')`,
    [gymId, name, type, frequency, amount]);
  return insertId;
}

async function member(): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Optional Member', `opt-${uniq()}@test.com`]);
  return insertId;
}

function assign(memberId: number, extra: Record<string, unknown> = {}) {
  return request.post(`/membership-plans/${planId}/assign`).set(h()).send({
    owner_member_id: memberId, beneficiary_member_ids: [memberId], starts_at: '2026-12-01', ...extra,
  });
}

const ids = (rows: any[]) => rows.map((r) => Number(r.product_id)).sort((a, b) => a - b);

beforeAll(async () => {
  gymId = await createTestGym();
  otherGymId = await createTestGym();
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', '1')`, [gymId, `Optional Plan ${uniq()}`]);
  planId = insertId;
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 40, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  lockerId = await product(`Locker ${uniq()}`, 'fee', 'month', 10);
  towelId = await product(`Towel ${uniq()}`, 'fee', 'once', 5);
  keyId = await product(`Key ${uniq()}`, 'fee', 'once', 3);
  await db.query(`INSERT INTO membership_plan_periodical (gym_id, membership_plan_id, product_id, quantity, mandatory, direct_adjustment_action, direct_adjustment_value)
                  VALUES (?, ?, ?, 2, 0, 'percentage_discount', 10)`, [gymId, planId, lockerId]);
  await db.query(`INSERT INTO membership_plan_oneoff (gym_id, membership_plan_id, product_id, quantity, mandatory)
                  VALUES (?, ?, ?, 1, 0)`, [gymId, planId, towelId]);
  await db.query(`INSERT INTO membership_plan_oneoff (gym_id, membership_plan_id, product_id, quantity, mandatory)
                  VALUES (?, ?, ?, 1, 1)`, [gymId, planId, keyId]);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Optional Products of a Draft assignment (#4158)', () => {
  let assignmentId: number;

  it('starts a staff assignment with every Optional Product off, and offers them on the Draft', async () => {
    const res = await assign(await member(), { declined_benefits: 'all_optional' });
    expect(res.status).toBe(201);
    assignmentId = Number(res.body.id);

    const read = await request.get(`/user-memberships/${assignmentId}`).set(h());
    expect(read.status).toBe(200);
    const { snapshot } = read.body;
    expect(ids(snapshot.oneoff_benefits)).toEqual([keyId]);
    expect(snapshot.periodical_benefits).toEqual([]);
    expect(ids(snapshot.optional_offers.oneoff)).toEqual([towelId]);
    const locker = snapshot.optional_offers.periodical.find((o: any) => Number(o.product_id) === lockerId);
    expect(locker).toMatchObject({ quantity: 2, mandatory: false, direct_adjustment_action: 'percentage_discount', direct_adjustment_value: 10 });
    expect(locker.original_price_incl_tax).toBe(10);
  });

  it('turns an Optional Product on with the Plan line, and off again without losing it', async () => {
    const on = await request.put(`/user-memberships/${assignmentId}/periodical-benefits`).set(h())
      .send({ items: [{ product_id: lockerId, quantity: 2, mandatory: false, direct_adjustment_action: 'percentage_discount', direct_adjustment_value: 10 }] });
    expect(on.status).toBeLessThan(300);
    let read = await request.get(`/user-memberships/${assignmentId}`).set(h());
    const held = read.body.snapshot.periodical_benefits;
    expect(ids(held)).toEqual([lockerId]);
    expect(held[0]).toMatchObject({ quantity: 2, mandatory: false, direct_adjustment_action: 'percentage_discount', direct_adjustment_value: 10 });
    expect(Number(held[0].final_line_price_incl_tax)).toBeGreaterThan(0);
    expect(read.body.snapshot.optional_offers.periodical).toEqual([]);

    const off = await request.put(`/user-memberships/${assignmentId}/periodical-benefits`).set(h()).send({ items: [] });
    expect(off.status).toBeLessThan(300);
    read = await request.get(`/user-memberships/${assignmentId}`).set(h());
    expect(read.body.snapshot.periodical_benefits).toEqual([]);
    expect(ids(read.body.snapshot.optional_offers.periodical)).toEqual([lockerId]);
  });

  it('still refuses to turn a Mandatory line off', async () => {
    const res = await request.put(`/user-memberships/${assignmentId}/oneoff-benefits`).set(h()).send({ items: [] });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('mandatory_line_not_removable');
  });

  it('keeps every Optional line for a request that declines nothing (no offers)', async () => {
    const res = await assign(await member());
    expect(res.status).toBe(201);
    const read = await request.get(`/user-memberships/${res.body.id}`).set(h());
    expect(ids(read.body.snapshot.oneoff_benefits)).toEqual([towelId, keyId].sort((a, b) => a - b));
    expect(ids(read.body.snapshot.periodical_benefits)).toEqual([lockerId]);
    expect(read.body.snapshot.optional_offers).toEqual({ session: [], oneoff: [], periodical: [] });
  });

  it('is not readable from another gym', async () => {
    const res = await request.get(`/user-memberships/${assignmentId}`).set(h(otherGymId));
    expect(res.status).toBe(404);
  });
});
