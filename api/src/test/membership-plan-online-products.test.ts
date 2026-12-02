// #3744 stage 2: an Online plan carries the `mandatory_online` Products and may select
// Online products only; a physical plan keeps #893 (`mandatory`) and may select
// non-online Products only. Integration: the real routers against MySQL.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const today = () => new Date().toISOString().slice(0, 10);

let gymId: string;
let otherGymId: string;
let centerId: number;
let physicalMandatory: number;   // mandatory = 1
let onlineMandatory: number;     // online_product = 1, mandatory_online = 1
let onlineOptional: number;      // online_product = 1
let physicalOptional: number;    // nothing set

const api = {
  post: (path: string, gym = gymId) => request.post(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym),
  put: (path: string, gym = gymId) => request.put(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym),
  get: (path: string, gym = gymId) => request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym),
};

async function product(name: string, flags: { mandatory?: 1; online_product?: 1; mandatory_online?: 1 }): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, is_system,
                           mandatory, online_product, mandatory_online)
     VALUES (?, ?, 'service', 10, 'EUR', 'once', 'active', 0, ?, ?, ?)`,
    [gymId, `${name} ${uniq()}`, flags.mandatory ?? 0, flags.online_product ?? 0, flags.mandatory_online ?? 0]);
  return insertId;
}

async function createPlan(location: number | 'online'): Promise<any> {
  const res = await api.post('/membership-plans').send({ name: `OP-${uniq()}`, location });
  expect(res.status).toBe(201);
  return res.body;
}

const productIds = (rows: Array<{ product_id: number }>) => rows.map((r) => Number(r.product_id)).sort((a, b) => a - b);
const sorted = (...ids: number[]) => [...ids].sort((a, b) => a - b);

beforeAll(async () => {
  gymId = await createTestGym('Plan Online Products Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Plan Online Products Other Gym');
  await createTestMembership(otherGymId, 'admin');
  // Seeded mandatory Products are irrelevant here: make ours the only ones.
  await db.query('UPDATE products SET mandatory = 0, mandatory_online = 0 WHERE gym_id = ?', [gymId]);
  ({ insertId: centerId } = await db.query(`INSERT INTO centers (gym_id, name, status) VALUES (?, 'Main', 'active')`, [gymId]));
  physicalMandatory = await product('Insurance', { mandatory: 1 });
  onlineMandatory = await product('Online Platform Fee', { online_product: 1, mandatory_online: 1 });
  onlineOptional = await product('Online Coaching', { online_product: 1 });
  physicalOptional = await product('Towel', {});
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('mandatory Products follow the plan location', () => {
  it('a physical plan presents the Mandatory Products, not the Mandatory online ones', async () => {
    const plan = await createPlan(centerId);
    const res = await api.get(`/membership-plans/${plan.id}/oneoff-benefits`);
    expect(res.status).toBe(200);
    expect(productIds(res.body)).toEqual([physicalMandatory]);
    expect(productIds(plan.oneoff_benefits)).toEqual([physicalMandatory]);
  });

  it('an Online plan presents the Mandatory online Products instead', async () => {
    const plan = await createPlan('online');
    const res = await api.get(`/membership-plans/${plan.id}/oneoff-benefits`);
    expect(res.status).toBe(200);
    expect(productIds(res.body)).toEqual([onlineMandatory]);
    expect(res.body[0].implicit).toBe(true);
    expect(productIds(plan.oneoff_benefits)).toEqual([onlineMandatory]);
  });

  it('a save that drops a Mandatory online Product of an Online plan keeps it', async () => {
    const plan = await createPlan('online');
    const res = await api.put(`/membership-plans/${plan.id}/oneoff-benefits`)
      .send({ items: [{ product_id: onlineOptional, quantity: 1 }] });
    expect(res.status).toBe(200);
    expect(productIds(res.body)).toEqual(sorted(onlineMandatory, onlineOptional));
    const { rows } = await db.query<{ product_id: number }>(
      'SELECT product_id FROM membership_plan_oneoff WHERE membership_plan_id = ?', [plan.id]);
    expect(productIds(rows)).toEqual(sorted(onlineMandatory, onlineOptional));
  });

  it('assigning an Online plan freezes its Mandatory online Products, not the Mandatory ones', async () => {
    const plan = await createPlan('online');
    await db.query(`UPDATE membership_plans SET lifecycle_status = 'active', enrollment_status = 'public' WHERE id = ?`, [plan.id]);
    const { insertId: memberId } = await db.query(
      'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'OP Member', `op-${uniq()}@test.com`]);
    const res = await api.post('/user-memberships').send({ member_id: memberId, membership_plan_id: plan.id, starts_at: today() });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    const { rows } = await db.query<{ product_id: number }>(
      'SELECT product_id FROM plan_oneoff_snapshots WHERE plan_snapshot_id = ?', [res.body.id]);
    expect(productIds(rows)).toEqual([onlineMandatory]);
  });
});

describe('Product selection follows the plan location', () => {
  it('an Online plan refuses a non-online Product', async () => {
    const plan = await createPlan('online');
    const res = await api.put(`/membership-plans/${plan.id}/oneoff-benefits`)
      .send({ items: [{ product_id: physicalOptional, quantity: 1 }] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('product_location_mismatch');
    const { rows } = await db.query('SELECT 1 FROM membership_plan_oneoff WHERE membership_plan_id = ?', [plan.id]);
    expect(rows).toHaveLength(0);
  });

  it('a physical plan refuses an Online product', async () => {
    const plan = await createPlan(centerId);
    const res = await api.put(`/membership-plans/${plan.id}/oneoff-benefits`)
      .send({ items: [{ product_id: onlineOptional, quantity: 1 }] });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('product_location_mismatch');
  });

  it('a physical plan accepts a non-online Product', async () => {
    const plan = await createPlan(centerId);
    const res = await api.put(`/membership-plans/${plan.id}/oneoff-benefits`)
      .send({ items: [{ product_id: physicalOptional, quantity: 1 }] });
    expect(res.status).toBe(200);
    expect(productIds(res.body)).toEqual(sorted(physicalMandatory, physicalOptional));
  });

  it('a line the plan already holds is kept even when it no longer matches', async () => {
    const plan = await createPlan(centerId);
    await db.query(
      `INSERT INTO membership_plan_oneoff (gym_id, membership_plan_id, product_id, quantity, mandatory) VALUES (?, ?, ?, 1, 0)`,
      [gymId, plan.id, onlineOptional]);
    const res = await api.put(`/membership-plans/${plan.id}/oneoff-benefits`)
      .send({ items: [{ product_id: onlineOptional, quantity: 2 }] });
    expect(res.status).toBe(200);
  });

  it('the plan read reports which Products its sections may select', async () => {
    const online = await api.get(`/membership-plans/${(await createPlan('online')).id}`);
    expect(online.status).toBe(200);
    expect(online.body.selectable_product_ids).toEqual(expect.arrayContaining([onlineMandatory, onlineOptional]));
    expect(online.body.selectable_product_ids).not.toContain(physicalOptional);
    expect(online.body.selectable_product_ids).not.toContain(physicalMandatory);
    const physical = await api.get(`/membership-plans/${(await createPlan(centerId)).id}`);
    expect(physical.body.selectable_product_ids).toEqual(expect.arrayContaining([physicalMandatory, physicalOptional]));
    expect(physical.body.selectable_product_ids).not.toContain(onlineOptional);
  });

  it("is tenant-scoped: another gym cannot read or write the plan's sections", async () => {
    const plan = await createPlan('online');
    expect((await api.get(`/membership-plans/${plan.id}/oneoff-benefits`, otherGymId)).status).toBe(404);
    expect((await api.put(`/membership-plans/${plan.id}/oneoff-benefits`, otherGymId)
      .send({ items: [] })).status).toBe(404);
  });
});
