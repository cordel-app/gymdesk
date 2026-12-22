// #4698 — a Nutrition Plan goal needs only its item name: Quantity and Unit are optional
// independently, stored as NULL when not given, and stay NULL through every copy
// of the plan. Gym templates and Assigned Nutrition Plans here; the Base
// (Cordel) template router is in platform-nutrition-plan-templates.test.ts.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let memberId: number;
let templateId: number;
let planId: number;
const suffix = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;

type Method = 'get' | 'post' | 'put';
function call(method: Method, path: string, body?: object) {
  const req = request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
  return body ? req.send(body) : req;
}

async function createTemplate(name: string): Promise<number> {
  const res = await call('post', '/nutrition-plan-templates', { name: `${name} ${suffix}` });
  expect(res.status).toBe(201);
  return res.body.id;
}

async function assign(tplId: number, startDate: string): Promise<number> {
  const res = await call('post', `/nutrition-plan-templates/${tplId}/assign`, { confirm: true, member_id: memberId, start_date: startDate });
  expect(res.status).toBe(201);
  return res.body.id;
}

/** `[item_name, quantity, unit]` of each goal, the DECIMAL string read as a number. */
function amounts(goals: any[]): unknown[] {
  return goals.map((g) => [g.item_name, g.quantity === null ? null : Number(g.quantity), g.unit]);
}

beforeAll(async () => {
  gymId = await createTestGym('NPGA Test Gym');
  await createTestMembership(gymId, 'admin');
  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'NPGA Member', ?)`,
    [gymId, `npga-${suffix}@test.com`],
  );
  memberId = insertId;
  templateId = await createTemplate('NPGA Template');
  planId = await assign(templateId, '2099-01-01');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe.each([
  ['gym template', () => `/nutrition-plan-templates/${templateId}/goals`],
  ['Assigned Nutrition Plan', () => `/member-nutrition-plans/${planId}/goals`],
])('POST goals on a %s (#4698)', (_name, path) => {
  it.each([
    ['a name only', {}, null, null],
    ['explicit nulls', { quantity: null, unit: null }, null, null],
    ['blank strings', { quantity: ' ', unit: ' ' }, null, null],
    ['a quantity only', { quantity: 3 }, 3, null],
    ['a unit only', { unit: 'h' }, null, 'h'],
    ['both', { quantity: 1, unit: 'g' }, 1, 'g'],
    ['an explicit zero', { quantity: 0, unit: 'g' }, 0, 'g'],
  ])('saves a goal with %s', async (_case, body, quantity, unit) => {
    const res = await call('post', path(), { item_name: 'fasting', ...body });
    expect(res.status).toBe(201);
    expect(amounts([res.body])).toEqual([['fasting', quantity, unit]]);
  });

  it.each([
    ['a missing item name', { quantity: 1, unit: 'g' }],
    ['a quantity that is not a number', { item_name: 'protein', quantity: 'abc', unit: 'g' }],
    ['a unit that is not text', { item_name: 'protein', quantity: 1, unit: 5 }],
  ])('refuses %s', async (_case, body) => {
    expect((await call('post', path(), body)).status).toBe(400);
  });
});

describe('PUT /nutrition-plan-templates/:id/goals/:gid (#4698)', () => {
  it('clears quantity and unit independently, keeps an absent one, and never clears the name', async () => {
    const created = await call('post', `/nutrition-plan-templates/${templateId}/goals`, { item_name: 'protein', quantity: 150, unit: 'g' });
    expect(created.status).toBe(201);
    const put = (body: object) => call('put', `/nutrition-plan-templates/${templateId}/goals/${created.body.id}`, body);

    const noQuantity = await put({ quantity: null });
    expect(noQuantity.status).toBe(200);
    expect(amounts([noQuantity.body])).toEqual([['protein', null, 'g']]);

    const noUnit = await put({ quantity: 120, unit: '' });
    expect(noUnit.status).toBe(200);
    expect(amounts([noUnit.body])).toEqual([['protein', 120, null]]);

    expect((await put({ item_name: '' })).status).toBe(400);
    expect((await put({ quantity: 'abc' })).status).toBe(400);
  });
});

describe('a missing quantity or unit survives the plan\'s journey (#4698)', () => {
  it('duplicating and assigning a template keep NULL', async () => {
    const source = await createTemplate('NPGA Journey');
    for (const goal of [{ item_name: 'fasting' }, { item_name: 'water', quantity: 2 }, { item_name: 'fiber', unit: 'g' }, { item_name: 'protein', quantity: 1, unit: 'g' }]) {
      expect((await call('post', `/nutrition-plan-templates/${source}/goals`, goal)).status).toBe(201);
    }
    const expected = [['fasting', null, null], ['water', 2, null], ['fiber', null, 'g'], ['protein', 1, 'g']];

    const copy = await call('post', `/nutrition-plan-templates/${source}/duplicate`, {});
    expect(copy.status).toBe(201);
    const copied = await call('get', `/nutrition-plan-templates/${copy.body.id}/hierarchy`);
    expect(copied.status).toBe(200);
    expect(amounts(copied.body.goals)).toEqual(expected);

    const assigned = await assign(copy.body.id, '2098-01-01');
    const plan = await call('get', `/member-nutrition-plans/${assigned}/hierarchy`);
    expect(plan.status).toBe(200);
    expect(amounts(plan.body.goals)).toEqual(expected);
  });
});
