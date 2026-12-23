import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

// #4725, #4734: an assigned plan is one row, so the Member card's Training Plans and the global
// Assigned Training Plans list report the same name and status, exactly as stored.

let gymId: string;
let otherGymId: string;
let memberId: number;

async function insertPlan(name: string, status: string, start = '2026-01-01'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO member_training_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, ?, ?, ?)`,
    [gymId, memberId, name, status, start],
  );
  return insertId;
}

const as = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const cardUrl = () => `/members/${memberId}/member-training-plans`;

async function memberRow(id: number) {
  const res = await as(request.get(cardUrl()));
  expect(res.status).toBe(200);
  return res.body.find((r: any) => r.id === id);
}

async function globalRow(id: number, query = '') {
  const res = await as(request.get(`/training-plans?member_id=${memberId}&limit=100${query}`));
  expect(res.status).toBe(200);
  return res.body.items.find((r: any) => r.id === id);
}

beforeAll(async () => {
  gymId = await createTestGym('MTP Status Gym');
  otherGymId = await createTestGym('MTP Status Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'Status Member', ?)`,
    [gymId, `mtp-status-${Date.now()}@test.com`],
  );
  memberId = insertId;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('both Admin views read the one assigned-plan row', () => {
  it.each(['active', 'completed', 'expired', 'cancelled'])('a plan that is %s is reported as stored', async (status) => {
    const id = await insertPlan(`Plan ${status}`, status);
    expect(await memberRow(id)).toMatchObject({ id, name: `Plan ${status}`, status });
    expect(await globalRow(id)).toMatchObject({ id, name: `Plan ${status}`, status });
  });

  it('a Draft is in the global list and not among the plans the member holds', async () => {
    const id = await insertPlan('Unassigned draft', 'draft');
    expect(await globalRow(id, '&status=active,draft&name=Unassigned')).toMatchObject({ status: 'draft' });
    expect(await memberRow(id)).toBeUndefined();
  });

  it('a deleted plan is in neither', async () => {
    const id = await insertPlan('Gone', 'deleted');
    expect(await globalRow(id)).toBeUndefined();
    expect(await memberRow(id)).toBeUndefined();
  });

  it('completing the plan and renaming it are read by both', async () => {
    const id = await insertPlan('Before', 'active');
    await as(request.put(`/members/${memberId}/training-plans/${id}`)).send({ name: 'After' }).expect(200);
    await as(request.post(`/members/${memberId}/training-plans/${id}/complete`)).send({}).expect(200);
    for (const row of [await memberRow(id), await globalRow(id)]) {
      expect(row).toMatchObject({ name: 'After', status: 'completed' });
      expect(row.end_date).not.toBeNull();
    }
  });
});

describe('GET /training-plans filters and sorts by the values it shows', () => {
  it('filters by status, cancelled included, and by name', async () => {
    const id = await insertPlan('Giraffe', 'cancelled');
    expect(await globalRow(id, '&status=cancelled&name=Giraffe')).toBeDefined();
    expect(await globalRow(id, '&status=completed')).toBeUndefined();
    expect(await globalRow(id, '&name=Zebra')).toBeUndefined();
  });

  it('sorts by name and status', async () => {
    const a = await insertPlan('Sort A', 'completed');
    const b = await insertPlan('Sort B', 'active');
    const order = async (sort: string) =>
      (await as(request.get(`/training-plans?name=Sort&sort=${sort}&dir=asc`))).body.items.map((r: any) => r.id);
    expect(await order('name')).toEqual([a, b]);
    expect(await order('status')).toEqual([b, a]);
  });
});

describe('PATCH /members/:id/member-training-plans/:id ends the plan itself', () => {
  it('cancelling stamps the end date and makes the plan read-only history', async () => {
    const id = await insertPlan('To cancel', 'active');
    const res = await as(request.patch(`${cardUrl()}/${id}`)).send({ status: 'cancelled' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id, status: 'cancelled' });
    expect(res.body.end_date).not.toBeNull();
    const plan = `/members/${memberId}/training-plans/${id}`;
    await as(request.put(plan)).send({ name: 'Nope' }).expect(403);
    await as(request.post(`${plan}/workouts`)).send({ name: 'Nope' }).expect(403);
    await as(request.post(`${plan}/complete`)).send({}).expect(400);
  });

  it('refuses a Draft, does not find a deleted plan and does not reopen an ended one', async () => {
    await as(request.patch(`${cardUrl()}/${await insertPlan('D', 'draft')}`)).send({ status: 'completed' }).expect(409);
    await as(request.patch(`${cardUrl()}/${await insertPlan('X', 'deleted')}`)).send({ status: 'completed' }).expect(404);
    await as(request.patch(`${cardUrl()}/${await insertPlan('C', 'cancelled')}`)).send({ status: 'active' }).expect(409);
  });

  it('a Draft cannot be completed: it was never the member\'s plan', async () => {
    const id = await insertPlan('Draft to complete', 'draft');
    const res = await as(request.post(`/members/${memberId}/training-plans/${id}/complete`)).send({});
    expect(res.status).toBe(409);
    expect((await globalRow(id)).status).toBe('draft');
  });
});

describe('an assignment\'s end date is the plan\'s', () => {
  it('is stored on the plan, and one before the start is refused', async () => {
    const { insertId: other } = await db.query(
      `INSERT INTO members (gym_id, name, email) VALUES (?, 'End Member', ?)`, [gymId, `mtp-end-${Date.now()}@test.com`]);
    const url = `/members/${other}/member-training-plans`;
    await as(request.post(url)).send({ name: 'Bounded', end_date: '2020-01-01' }).expect(400);
    const res = await as(request.post(url)).send({ name: 'Bounded', end_date: '2099-12-31' });
    expect(res.status).toBe(201);
    const plan = await as(request.get(`/members/${other}/training-plans/${res.body.id}`));
    expect(plan.body).toMatchObject({ id: res.body.id, status: 'active' });
    expect(plan.body.end_date).toMatch(/^2099-12-31/);
  });
});

describe('access', () => {
  it("serves neither view another gym's member, and writes nothing to it", async () => {
    const id = await insertPlan('Isolated', 'active');
    expect((await as(request.get(cardUrl()), otherGymId)).body).toEqual([]);
    expect((await as(request.get(`/training-plans?member_id=${memberId}`), otherGymId)).body.items).toEqual([]);
    await as(request.patch(`${cardUrl()}/${id}`), otherGymId).send({ status: 'cancelled' }).expect(404);
    expect((await memberRow(id)).status).toBe('active');
  });

  it('refuses an unauthenticated request', async () => {
    await request.get(cardUrl()).expect(401);
  });
});
