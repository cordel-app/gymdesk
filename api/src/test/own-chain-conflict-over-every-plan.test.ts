// #4471 stage 10 — a new version of a member's own chain (`POST /product-sets`) is not a conflict with
// any plan their own Active Product Set carries, whichever plan of the set it is. Before this stage the
// check left out only the set's first plan: a further plan of the same Active set covering the owner
// answered the 409 Add-or-Replace conflict, as if it were somebody else's plan.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const staff = (method: 'post' | 'get', path: string) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

async function plan(price: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', NULL, 6, 0, 0)`, [gymId, `OCC-Plan-${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status) VALUES (?, ?, ?, '2020-01-01', 'active')`,
    [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit) VALUES (?, ?, 1, 'month')`,
    [gymId, insertId]);
  return Number(insertId);
}
async function member(name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, name, `occ-${uniq()}@t.com`]);
  return Number(insertId);
}
async function assign(owner: number, planId: number): Promise<number> {
  const res = await staff('post', `/membership-plans/${planId}/assign`).send({
    owner_member_id: owner, beneficiary_member_ids: [owner], starts_at: TODAY, promotion_ids: [],
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return Number(res.body.id);
}
const carried = async (owner: number) => (await db.query<any>(
  `SELECT s.anchor_plan_snapshot_id AS anchor FROM product_sets ps
     JOIN product_set_plan_snapshots j ON j.product_set_id = ps.id AND j.entitlement_only = 0
     JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
    WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ps.status = 'active' ORDER BY j.id`, [gymId, owner])).rows
  .map((r: any) => Number(r.anchor));

beforeAll(async () => {
  gymId = await createTestGym('Own chain conflict over every plan gym');
  await createTestMembership(gymId, 'admin');
  await db.query("INSERT IGNORE INTO charge_types (code, name, is_system) VALUES ('membership_fee','Membership Fee',1)").catch(() => {});
});
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('a new version of the own chain over every plan of the Active set (#4471 stage 10)', () => {
  it('no plan of the owner\'s own Active set is a conflict, the further one included', async () => {
    const owner = await member('Own Chain Owner');
    const a = await assign(owner, await plan(30));
    const b = await assign(owner, await plan(50));
    const act = await staff('post', `/user-memberships/${a}/activate`).send({ on_conflict: 'add' });
    expect(act.status, JSON.stringify(act.body)).toBe(200);
    expect(await carried(owner)).toEqual([a, b]);

    const res = await staff('post', '/product-sets').send({ member_id: owner, membership_plan_id: await plan(40), starts_at: TODAY });
    expect(res.status, JSON.stringify(res.body)).not.toBe(409);
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  });

  it('a plan of another owner covering the member is still a conflict', async () => {
    const owner = await member('Own Chain Covered');
    const payer = await member('Own Chain Other Payer');
    const { insertId: fam } = await db.query('INSERT INTO families (gym_id, name) VALUES (?, ?)', [gymId, `F-${uniq()}`]);
    await db.query('INSERT INTO family_members (gym_id, family_id, member_id, is_owner) VALUES (?, ?, ?, 1)', [gymId, fam, payer]);
    await db.query('INSERT INTO family_members (gym_id, family_id, member_id, is_owner) VALUES (?, ?, ?, 0)', [gymId, fam, owner]);
    const res0 = await staff('post', `/membership-plans/${await plan(20)}/assign`).send({
      owner_member_id: payer, beneficiary_member_ids: [owner], starts_at: TODAY, promotion_ids: [],
    });
    expect(res0.status, JSON.stringify(res0.body)).toBe(201);
    const act = await staff('post', `/user-memberships/${res0.body.id}/activate`).send({ on_conflict: 'add' });
    expect(act.status, JSON.stringify(act.body)).toBe(200);

    const res = await staff('post', '/product-sets').send({ member_id: owner, membership_plan_id: await plan(40), starts_at: TODAY });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
  });
});
