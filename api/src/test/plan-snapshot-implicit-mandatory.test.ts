// #3618 — a plan added to a cart is frozen with every Product the Plan presents, including the
// catalogue-mandatory ones (#893) it shows implicitly with no stored `membership_plan_*` row.
// Integration: the real routers against MySQL.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request,
} from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const today = () => new Date().toISOString().slice(0, 10);

let gymId: string;
let registrationId: number;
let insuranceId: number;
let sessionId: number;
let optionalOneoffId: number;
let optionalPeriodicalId: number;

async function product(name: string, type: string, frequency: string, amount: number, mandatory: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, is_system, mandatory, units)
     VALUES (?, ?, ?, ?, 'EUR', ?, 'active', 0, ?, ?)`,
    [gymId, name, type, amount, frequency, mandatory, type === 'sessions' ? 4 : null]);
  return insertId;
}

async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', '1')`, [gymId, `IM-${uniq()}`]);
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, ?, '2020-01-01', 'active')`, [gymId, insertId, price]);
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  // Only a session benefit and two optional benefits are stored; the two mandatory Products are not.
  await db.query(
    `INSERT INTO membership_plan_session (gym_id, membership_plan_id, product_id, quantity, mandatory) VALUES (?, ?, ?, 2, 1)`,
    [gymId, insertId, sessionId]);
  await db.query(
    `INSERT INTO membership_plan_oneoff (gym_id, membership_plan_id, product_id, quantity, mandatory) VALUES (?, ?, ?, 1, 0)`,
    [gymId, insertId, optionalOneoffId]);
  await db.query(
    `INSERT INTO membership_plan_periodical (gym_id, membership_plan_id, product_id, quantity, mandatory) VALUES (?, ?, ?, 1, 0)`,
    [gymId, insertId, optionalPeriodicalId]);
  return insertId;
}

async function member(): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'IM Member', `im-${uniq()}@test.com`]);
  return insertId;
}

async function linesOf(snapshotId: number) {
  const read = async (table: string) => (await db.query<any>(
    `SELECT product_id, quantity, mandatory, \`action\` FROM ${table} WHERE plan_snapshot_id = ?`, [snapshotId])).rows
    .map((r: any) => ({ product_id: Number(r.product_id), quantity: Number(r.quantity), mandatory: Number(r.mandatory), action: r.action }));
  return {
    session: await read('plan_session_snapshots'),
    oneoff: await read('plan_oneoff_snapshots'),
    periodical: await read('plan_periodical_snapshots'),
  };
}

const ids = (rows: Array<{ product_id: number }>) => rows.map((r) => r.product_id).sort((a, b) => a - b);

beforeAll(async () => {
  gymId = await createTestGym('Implicit Mandatory Gym');
  await createTestMembership(gymId, 'admin');
  // Any mandatory Product seeded with the gym is irrelevant here: make ours the only ones.
  await db.query('UPDATE products SET mandatory = 0 WHERE gym_id = ?', [gymId]);
  registrationId = await product(`Registration Fee ${uniq()}`, 'service', 'once', 30, 1);
  insuranceId = await product(`Insurance Fee ${uniq()}`, 'service', 'year', 25, 1);
  sessionId = await product(`PT Pack ${uniq()}`, 'sessions', 'once', 80, 0);
  optionalOneoffId = await product(`Welcome Kit ${uniq()}`, 'service', 'once', 15, 0);
  optionalPeriodicalId = await product(`Locker ${uniq()}`, 'service', 'month', 10, 0);
});

describe('Plan snapshot includes implicit mandatory Products (#3618)', () => {
  it('the plan read presents the mandatory Products implicitly (precondition)', async () => {
    const planId = await plan(0);
    const res = await request.get(`/membership-plans/${planId}/oneoff-benefits`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const implicit = res.body.find((r: any) => Number(r.product_id) === registrationId);
    expect(implicit?.implicit).toBe(true);
  });

  for (const price of [0, 49]) {
    it(`assigning a plan (fee ${price}) freezes every presented Product, declined optional ones excepted`, async () => {
      const planId = await plan(price);
      const res = await request.post('/user-memberships')
        .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
        .send({
          member_id: await member(), membership_plan_id: planId, starts_at: today(),
          declined_benefits: [{ section: 'oneoff', product_id: optionalOneoffId }],
        });
      expect(res.status).toBe(201);
      const lines = await linesOf(Number(res.body.id));
      expect(ids(lines.session)).toEqual([sessionId]);
      expect(ids(lines.oneoff)).toEqual([registrationId]);
      expect(ids(lines.periodical)).toEqual(ids([{ product_id: insuranceId }, { product_id: optionalPeriodicalId }]));
      const registration = lines.oneoff[0];
      expect(registration).toMatchObject({ quantity: 1, mandatory: 1, action: 'no_benefit' });
      expect(lines.periodical.find((l) => l.product_id === insuranceId)).toMatchObject({ mandatory: 1, action: 'no_benefit' });

      // The forecast of that assignment bills the mandatory periodical Product too.
      const sim = await request.get(`/user-memberships/${res.body.id}/billing-event-simulation`)
        .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
      expect(sim.status).toBe(200);
      expect(JSON.stringify(sim.body)).toContain('Insurance Fee');
    });
  }

  it('a mandatory Product cannot be declined', async () => {
    const planId = await plan(20);
    const res = await request.post('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({
        member_id: await member(), membership_plan_id: planId, starts_at: today(),
        declined_benefits: [{ section: 'oneoff', product_id: registrationId }],
      });
    expect(res.status).toBe(400);
  });

  it('a plan added to a Draft beside the first is frozen with them too', async () => {
    const first = await plan(20);
    const assigned = await request.post('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({ member_id: await member(), membership_plan_id: first, starts_at: today() });
    expect(assigned.status).toBe(201);
    const { rows } = await db.query<any>(
      'SELECT product_set_id FROM product_set_plan_snapshots WHERE plan_snapshot_id = ?', [assigned.body.id]);
    const setId = Number(rows[0].product_set_id);

    const second = await plan(30);
    const added = await request.post(`/product-sets/${setId}/plans`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({ membership_plan_id: second });
    expect(added.status).toBeLessThan(300);
    const { rows: snaps } = await db.query<any>(
      `SELECT ps.id FROM plan_snapshots ps
         JOIN product_set_plan_snapshots j ON j.plan_snapshot_id = ps.id
        WHERE j.product_set_id = ? AND ps.membership_plan_id = ?`, [setId, second]);
    expect(snaps).toHaveLength(1);
    const lines = await linesOf(Number(snaps[0].id));
    expect(ids(lines.oneoff)).toEqual(ids([{ product_id: registrationId }, { product_id: optionalOneoffId }]));
    expect(ids(lines.periodical)).toEqual(ids([{ product_id: insuranceId }, { product_id: optionalPeriodicalId }]));
  });

  it('a later change to the catalogue does not rewrite an existing snapshot', async () => {
    const planId = await plan(20);
    const res = await request.post('/user-memberships')
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({ member_id: await member(), membership_plan_id: planId, starts_at: today() });
    expect(res.status).toBe(201);
    const newlyMandatory = await product(`Late Fee ${uniq()}`, 'service', 'once', 5, 1);
    await db.query('UPDATE products SET amount = 99 WHERE id = ?', [registrationId]);
    const lines = await linesOf(Number(res.body.id));
    expect(ids(lines.oneoff)).not.toContain(newlyMandatory);
    const { rows } = await db.query<any>(
      'SELECT unit_price FROM plan_oneoff_snapshots WHERE plan_snapshot_id = ? AND product_id = ?',
      [res.body.id, registrationId]);
    expect(Number(rows[0].unit_price)).toBe(30);
    await db.query('UPDATE products SET amount = 30 WHERE id = ?', [registrationId]);
    await db.query('UPDATE products SET mandatory = 0 WHERE id = ?', [newlyMandatory]);
  });
});
