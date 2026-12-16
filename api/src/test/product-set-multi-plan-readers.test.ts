// #4471 stage 13 — the last readers that took one assignment per Product Set through its first plan read
// every plan the set carries. A version's end date on the Member card was the first plan's alone, so a
// set whose first plan ends while a further plan runs on read as ending; and a set's recurring lines,
// which belong to the set rather than to one of its plans, must still be reported once, not once per plan.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const staff = (method: 'get' | 'post', path: string, gym = gymId) =>
  request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, 6, 0, 0)`, [gymId, `MPR-Plan-${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return Number(insertId);
}
async function member(name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, name, `mpr-${uniq()}@t.com`]);
  return Number(insertId);
}
async function assign(owner: number): Promise<number> {
  const res = await staff('post', `/membership-plans/${await plan(30)}/assign`).send({
    owner_member_id: owner, beneficiary_member_ids: [owner], starts_at: TODAY, promotion_ids: [],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return Number(res.body.id);
}

/** An Active Product Set of a new member carrying two plans, `a` linked first. */
async function twoPlanActiveSet(name: string) {
  const owner = await member(name);
  const a = await assign(owner);
  const b = await assign(owner);
  const act = await staff('post', `/user-memberships/${a}/activate`).send({ on_conflict: 'add' });
  expect(act.status, JSON.stringify(act.body)).toBe(200);
  const { rows } = await db.query<any>(
    `SELECT ps.id, s.anchor_plan_snapshot_id AS anchor FROM product_sets ps
       JOIN product_set_plan_snapshots j ON j.product_set_id = ps.id AND j.entitlement_only = 0
       JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
      WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ps.status = 'active' ORDER BY j.id`, [gymId, owner]);
  expect(rows.map((r: any) => Number(r.anchor))).toEqual([a, b]);
  return { owner, a, b, setId: Number(rows[0].id) };
}

/** Sets the end date of an assignment on every snapshot of it (its current one included). */
const endAssignment = (anchor: number, endsAt: string | null) =>
  db.query('UPDATE plan_snapshots SET ends_at = ? WHERE gym_id = ? AND anchor_plan_snapshot_id = ?', [endsAt, gymId, anchor]);

const configuration = async (owner: number) => {
  const res = await staff('get', `/user-memberships/member/${owner}/configuration`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body;
};

beforeAll(async () => {
  gymId = await createTestGym('Multi-plan Product Set readers gym');
  otherGymId = await createTestGym('Multi-plan Product Set readers other gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  await db.query("INSERT IGNORE INTO charge_types (code, name, is_system) VALUES ('membership_fee','Membership Fee',1)").catch(() => {});
});
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymId, otherGymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('a version\'s end date is read over every plan it carries (#4471 stage 13)', () => {
  it('is open-ended while a further plan is, even when the first plan ends', async () => {
    const { owner, a } = await twoPlanActiveSet('MPR Open Further');
    await endAssignment(a, '2031-03-31');
    const body = await configuration(owner);
    expect(body.current_product_set?.ends_at).toBeNull();
  });

  it('is the latest end date of its plans once every one of them ends, whichever plan it is', async () => {
    const { owner, a, b } = await twoPlanActiveSet('MPR Both End');
    await endAssignment(a, '2031-03-31');
    await endAssignment(b, '2031-06-30');
    expect((await configuration(owner)).current_product_set?.ends_at).toBe('2031-06-30');
    await endAssignment(b, '2031-01-31');
    expect((await configuration(owner)).current_product_set?.ends_at).toBe('2031-03-31');
  });

  it('is not readable from another gym', async () => {
    const { owner } = await twoPlanActiveSet('MPR Tenant');
    const res = await staff('get', `/user-memberships/member/${owner}/configuration`, otherGymId);
    expect(res.body?.current_product_set ?? null).toBeNull();
  });
});

describe('a set\'s recurring lines are reported once, not once per plan (#4471 stage 13)', () => {
  it('lists the line of a two-plan set a single time, under one plan of it', async () => {
    const { owner, a, b, setId } = await twoPlanActiveSet('MPR Lines');
    const { insertId: productId } = await db.query(
      "INSERT INTO products (gym_id, name, type, sharing_type) VALUES (?, ?, 'other', 'individual')", [gymId, `MPR-Product-${uniq()}`]);
    const { insertId: line } = await db.query(
      `INSERT INTO product_periodical_snapshots (gym_id, member_id, product_id, product_name, status, starts_at)
       VALUES (?, ?, ?, 'MPR line', 'active', ?)`, [gymId, owner, productId, TODAY]);
    await db.query('UPDATE product_periodical_snapshots SET source_id = id WHERE id = ?', [line]);
    await db.query('INSERT INTO product_set_periodical_snapshots (product_set_id, product_periodical_snapshot_id) VALUES (?, ?)', [setId, line]);

    const services = (await configuration(owner)).services as Array<{ id: number; user_membership_id: number }>;
    const ofLine = services.filter((s) => Number(s.id) === Number(line));
    expect(ofLine).toHaveLength(1);
    expect([a, b]).toContain(Number(ofLine[0].user_membership_id));
  });
});
