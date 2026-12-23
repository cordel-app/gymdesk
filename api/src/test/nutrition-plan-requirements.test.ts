// #4699: the Dietary Restrictions and Nutrition Goals of a plan are edited in place and ordered,
// each goal has its own weekly frequency and the restrictions share one. The same behaviour on
// the gym template, the Assigned Nutrition Plan and Cordel's Base template.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const session = vi.hoisted(() => ({ sub: '', superadmin: false }));

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn(async () => ({ sub: session.sub })),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn(async () => ({
          publicMetadata: session.superadmin ? { platform_role: 'superadmin' } : {},
          fullName: 'Test User', firstName: 'Test', lastName: 'User',
        })),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
    })),
  };
});

const suffix = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
const MEMBER_CLERK_ID = `npr-member-${suffix}`;
let gymId: string;
let otherGymId: string;
let memberId: number;
let foods: number[];
let otherGymFood: number;
const baseTemplates: number[] = [];

type Method = 'get' | 'post' | 'put' | 'delete';
async function call(method: Method, path: string, body?: object, gym = gymId) {
  session.sub = TEST_USER_ID;
  session.superadmin = path.startsWith('/platform/');
  const req = request[method](path).set('Authorization', TEST_AUTH_HEADER);
  if (!session.superadmin) req.set('x-gym-id', gym);
  return body ? req.send(body) : req;
}

async function createTemplate(): Promise<string> {
  const res = await call('post', '/nutrition-plan-templates', { name: `NPR ${Math.random()}` });
  expect(res.status).toBe(201);
  return `/nutrition-plan-templates/${res.body.id}`;
}

async function assign(template: string, startDate = '2099-01-01', member = memberId): Promise<string> {
  const res = await call('post', `${template}/assign`, { confirm: true, member_id: member, start_date: startDate });
  expect(res.status).toBe(201);
  return `/member-nutrition-plans/${res.body.id}`;
}

async function createBaseTemplate(): Promise<string> {
  const res = await call('post', '/platform/nutrition-plan-templates', { name: `NPR Base ${Math.random()}` });
  expect(res.status).toBe(201);
  baseTemplates.push(res.body.id);
  return `/platform/nutrition-plan-templates/${res.body.id}`;
}

const tree = async (plan: string) => (await call('get', `${plan}/hierarchy`)).body;
async function add(plan: string, kind: 'restrictions' | 'goals', body: object): Promise<number> {
  const res = await call('post', `${plan}/${kind}`, body);
  expect(res.status).toBe(201);
  return res.body.id;
}
const goal = (item_name: string, extra: object = {}) => ({ item_name, quantity: 10, unit: 'g', ...extra });
const ids = (rows: { id: number }[]) => rows.map((r) => r.id);

/** Three restrictions and three goals, the last goal four days a week. */
async function fill(plan: string) {
  const restrictions: number[] = [];
  for (const food of foods.slice(0, 3)) restrictions.push(await add(plan, 'restrictions', { nutrition_library_item_id: food }));
  const goals = [
    await add(plan, 'goals', goal('protein')),
    await add(plan, 'goals', goal('water')),
    await add(plan, 'goals', goal('calories', { frequency: '4_per_week' })),
  ];
  return { restrictions, goals };
}

beforeAll(async () => {
  gymId = await createTestGym('NPR Gym');
  otherGymId = await createTestGym('NPR Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  await createTestMembership(gymId, 'member', MEMBER_CLERK_ID);
  ({ insertId: memberId } = await db.query(
    "INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, 'NPR Member', ?, ?)",
    [gymId, `npr-${suffix}@test.com`, MEMBER_CLERK_ID]));
  const { rows } = await db.query<{ id: number }>("SELECT id FROM nutrition_library_item_catalogue WHERE gym_id IS NULL AND status = 'active' ORDER BY id LIMIT 4", []);
  foods = rows.map((r) => r.id);
  ({ insertId: otherGymFood } = await db.query(
    "INSERT INTO nutrition_library_items (gym_id, name, status) VALUES (?, 'NPR Other Food', 'active')", [otherGymId]));
});

afterAll(async () => {
  for (const id of baseTemplates) await db.query('DELETE FROM nutrition_plan_templates WHERE id = ?', [id]);
  await cleanupTestGyms();
  await db.end();
});

const SURFACES: [string, () => Promise<string>][] = [
  ['gym template', createTemplate],
  // A member of its own each time: assigning a second plan completes the member's first.
  ['assigned plan', async () => {
    const { insertId } = await db.query(
      "INSERT INTO members (gym_id, name, email) VALUES (?, 'NPR Assignee', ?)", [gymId, `npr-${Math.random()}@test.com`]);
    return assign(await createTemplate(), '2099-01-01', insertId);
  }],
  ['Base template', createBaseTemplate],
];

describe.each(SURFACES)('%s', (surface, create) => {
  it('orders each list on its own, and keeps the order and the ids', async () => {
    const plan = await create();
    const { restrictions: [r1, r2, r3], goals: [g1, g2, g3] } = await fill(plan);

    expect((await call('put', `${plan}/goals/reorder`, { order: [g3, g1, g2] })).status).toBe(204);
    let now = await tree(plan);
    expect(ids(now.goals)).toEqual([g3, g1, g2]);
    expect(ids(now.restrictions)).toEqual([r1, r2, r3]);

    expect((await call('put', `${plan}/restrictions/reorder`, { order: [r2, r3, r1] })).status).toBe(204);
    now = await tree(plan);
    expect(ids(now.restrictions)).toEqual([r2, r3, r1]);
    expect(ids(now.goals)).toEqual([g3, g1, g2]);

    // Adding, editing and removing leave the rest of the order alone.
    const g4 = await add(plan, 'goals', goal('fiber'));
    expect((await call('put', `${plan}/goals/${g1}`, { quantity: 5 })).status).toBe(200);
    expect((await call('delete', `${plan}/goals/${g3}`)).status).toBe(204);
    expect(ids((await tree(plan)).goals)).toEqual([g1, g2, g4]);
  });

  it('refuses an order that is not every entry exactly once, and changes nothing', async () => {
    const plan = await create();
    const other = await create();
    const { goals } = await fill(plan);
    const foreign = await fill(other);
    for (const order of [undefined, [], goals.slice(1), [goals[0], goals[0], goals[1]], [...goals.slice(1), foreign.goals[0]], ['a', 'b', 'c']]) {
      expect((await call('put', `${plan}/goals/reorder`, { order })).status).toBe(400);
    }
    expect(ids((await tree(plan)).goals)).toEqual(goals);
    expect(ids((await tree(other)).goals)).toEqual(foreign.goals);
  });

  it('edits a goal in place, each field on its own', async () => {
    const plan = await create();
    const { goals: [id, , third] } = await fill(plan);
    const edited = await call('put', `${plan}/goals/${id}`, { item_name: 'fiber', quantity: 25.5, unit: 'mg', frequency: '3_per_week' });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ id, item_name: 'fiber', unit: 'mg', frequency: '3_per_week' });
    expect((await call('put', `${plan}/goals/${id}`, { frequency: '1_per_week' })).body).toMatchObject({ item_name: 'fiber', unit: 'mg', frequency: '1_per_week' });

    // #4698: quantity and unit are cleared independently.
    const cleared = (await call('put', `${plan}/goals/${id}`, { quantity: null })).body;
    expect(cleared).toMatchObject({ quantity: null, unit: 'mg' });
    expect((await call('put', `${plan}/goals/${id}`, { unit: null })).body).toMatchObject({ quantity: null, unit: null });

    const now = await tree(plan);
    expect(now.goals).toHaveLength(3);
    expect(now.goals.find((g: any) => g.id === third).frequency).toBe('4_per_week');
  });

  it('refuses a frequency outside the seven, for a goal and for the restrictions', async () => {
    const plan = await create();
    const { goals: [id] } = await fill(plan);
    expect((await call('post', `${plan}/goals`, goal('protein', { frequency: 'weekly' }))).status).toBe(400);
    expect((await call('put', `${plan}/goals/${id}`, { frequency: '7_per_week' })).status).toBe(400);
    for (const frequency of [undefined, '', 'weekly', 3]) {
      expect((await call('put', `${plan}/restrictions-frequency`, { frequency })).status).toBe(400);
    }
    const now = await tree(plan);
    expect(now.goals).toHaveLength(3);
    expect(now.restrictions_frequency).toBe('daily');
  });

  it('the restrictions share one frequency, untouched by editing the entries', async () => {
    const plan = await create();
    const { restrictions: [r1, r2, r3] } = await fill(plan);
    expect((await tree(plan)).restrictions_frequency).toBe('daily');
    expect((await call('put', `${plan}/restrictions-frequency`, { frequency: '5_per_week' })).body).toEqual({ restrictions_frequency: '5_per_week' });

    const edited = await call('put', `${plan}/restrictions/${r1}`, { nutrition_library_item_id: foods[3] });
    expect(edited.status).toBe(200);
    expect(edited.body).toMatchObject({ id: r1, nutrition_library_item_id: foods[3] });
    expect((await call('delete', `${plan}/restrictions/${r2}`)).status).toBe(204);

    const table = surface === 'assigned plan' ? 'member_nutrition_plans' : 'nutrition_plan_templates';
    await db.query(`UPDATE ${table} SET modified_by = NULL WHERE id = ?`, [plan.split('/').pop()]);
    await call('put', `${plan}/restrictions-frequency`, { frequency: '5_per_week' });
    const { rows } = await db.query(`SELECT modified_by FROM ${table} WHERE id = ?`, [plan.split('/').pop()]);
    expect(rows[0].modified_by).toBeTruthy();

    const now = await tree(plan);
    expect(now.restrictions_frequency).toBe('5_per_week');
    expect(ids(now.restrictions)).toEqual([r1, r3]);
    expect(now.restrictions[0]).not.toHaveProperty('frequency');
  });

  it('refuses a restriction food outside the plan\'s catalogue, and an entry of another plan', async () => {
    const plan = await create();
    const { restrictions: [r1] } = await fill(plan);
    const other = await fill(await create());
    for (const food of [otherGymFood, 999999999, null, 'x']) {
      expect((await call('put', `${plan}/restrictions/${r1}`, { nutrition_library_item_id: food })).status).toBe(400);
    }
    expect((await call('put', `${plan}/restrictions/${other.restrictions[0]}`, { nutrition_library_item_id: foods[3] })).status).toBe(404);
    expect((await call('put', `${plan}/goals/${other.goals[0]}`, { quantity: 1 })).status).toBe(404);
  });

  it('needs a signed-in user with write access to this plan', async () => {
    const plan = await create();
    const { restrictions, goals } = await fill(plan);
    const writes: [string, object][] = [
      ['restrictions-frequency', { frequency: '2_per_week' }],
      ['restrictions/reorder', { order: [...restrictions].reverse() }],
      [`restrictions/${restrictions[0]}`, { nutrition_library_item_id: foods[3] }],
      ['goals/reorder', { order: [...goals].reverse() }],
      [`goals/${goals[0]}`, { quantity: 1 }],
    ];
    const before = await tree(plan);
    for (const [path, body] of writes) {
      expect((await request.put(`${plan}/${path}`).set('x-gym-id', gymId).send(body)).status).toBe(401);
      session.sub = MEMBER_CLERK_ID;
      session.superadmin = false;
      expect((await request.put(`${plan}/${path}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send(body)).status).toBe(403);
      if (surface !== 'Base template') expect((await call('put', `${plan}/${path}`, body, otherGymId)).status).toBe(404);
    }
    expect(await tree(plan)).toEqual(before);
  });
});

describe('the frequencies and the order travel with the plan', () => {
  const shape = (p: any) => ({
    frequency: p.restrictions_frequency,
    restrictions: p.restrictions.map((r: any) => r.nutrition_library_item_id),
    goals: p.goals.map((g: any) => [g.item_name, g.frequency]),
  });

  async function arranged(plan: string) {
    const { restrictions: [r1, r2, r3], goals: [g1, g2, g3] } = await fill(plan);
    await call('put', `${plan}/restrictions-frequency`, { frequency: '6_per_week' });
    await call('put', `${plan}/restrictions/reorder`, { order: [r3, r1, r2] });
    await call('put', `${plan}/goals/reorder`, { order: [g3, g2, g1] });
    return {
      frequency: '6_per_week',
      restrictions: [foods[2], foods[0], foods[1]],
      goals: [['calories', '4_per_week'], ['water', 'daily'], ['protein', 'daily']],
    };
  }

  it('through clone, duplicate, assign, an assigned duplicate and convert to template', async () => {
    const base = await createBaseTemplate();
    const expected = await arranged(base);
    const cloned = await call('post', `/nutrition-plan-templates/${base.split('/').pop()}/clone`, { name: `NPR clone ${suffix}` });
    expect(cloned.status).toBe(201);
    const template = `/nutrition-plan-templates/${cloned.body.id}`;
    expect(shape(await tree(template))).toEqual(expected);
    const duplicate = await call('post', `${template}/duplicate`);
    expect(shape(await tree(`/nutrition-plan-templates/${duplicate.body.id}`))).toEqual(expected);
    const plan = await assign(template);
    expect(shape(await tree(plan))).toEqual(expected);
    const planCopy = await call('post', `${plan}/duplicate`);
    expect(shape(await tree(`/member-nutrition-plans/${planCopy.body.id}`))).toEqual(expected);
    const converted = await call('post', `${plan}/convert-to-template`);
    expect(converted.status).toBe(201);
    expect(shape(await tree(`/nutrition-plan-templates/${converted.body.id}`))).toEqual(expected);
  });

  it('Cancel of a template\'s edit session restores them, from a checkpoint older than the list too', async () => {
    const template = await createTemplate();
    const id = template.split('/').pop();
    const expected = await arranged(template);
    await call('post', `${template}/edit-session`);
    await call('put', `${template}/restrictions-frequency`, { frequency: '1_per_week' });
    await call('put', `${template}/goals/reorder`, { order: ids((await tree(template)).goals).reverse() });
    expect((await call('post', `${template}/edit-session/cancel`)).status).toBe(204);
    expect(shape(await tree(template))).toEqual(expected);

    await call('post', `${template}/edit-session`);
    await db.query(
      `UPDATE nutrition_plan_template_edit_checkpoints
          SET content = JSON_SET(JSON_REMOVE(content, '$.restrictions_frequency'), '$.goals[0].frequency', 'weekly')
        WHERE nutrition_plan_template_id = ?`, [id]);
    expect((await call('post', `${template}/edit-session/cancel`)).status).toBe(204);
    const restored = shape(await tree(template));
    expect(restored.frequency).toBe('daily');
    expect(restored.goals[0]).toEqual(['calories', '1_per_week']);
  });

  it('a plan in force is changed through a version, and the shared frequency alone is one', async () => {
    const plan = await assign(await createTemplate(), '2026-01-01');
    // Content of a snapshot is written directly here: the API refuses it, which is asserted next.
    const planId = Number(plan.split('/').pop());
    await db.query(
      'INSERT INTO member_nutrition_plan_restrictions (gym_id, member_nutrition_plan_id, base_nutrition_library_item_id) VALUES (?, ?, ?)',
      [gymId, planId, foods[0]]);
    const refused = await call('put', `${plan}/restrictions-frequency`, { frequency: '2_per_week' });
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('edit_as_version');

    const draft = `/member-nutrition-plans/${(await call('post', `${plan}/edit-draft`)).body.id}`;
    expect((await call('put', `${draft}/restrictions-frequency`, { frequency: '2_per_week' })).status).toBe(200);
    expect((await call('post', `${draft}/discard-draft`)).body).toEqual({ discarded: false });
    const published = await call('post', `${draft}/publish-version`);
    expect(published.status).toBe(200);
    expect(published.body.updated_in_place).toBeUndefined();
    expect(published.body.previous_plan_id).toBe(planId);
    expect((await tree(draft)).restrictions_frequency).toBe('2_per_week');
  });

  it('the member reads the same order and frequencies', async () => {
    const template = await createTemplate();
    const expected = await arranged(template);
    const today = new Date().toISOString().slice(0, 10);
    // A plan completed today still applies today, and `created_at` has second precision: the plan
    // assigned last is the member's even when both were created in the same second.
    const older = await assign(await createTemplate(), today);
    const newer = await assign(template, today);
    await db.query('UPDATE member_nutrition_plans SET created_at = UTC_TIMESTAMP() WHERE id IN (?, ?)',
      [older, newer].map((plan) => Number(plan.split('/').pop())));
    session.sub = MEMBER_CLERK_ID;
    session.superadmin = false;
    const res = await request.get('/me/nutrition-plan').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(shape(res.body.plan)).toEqual(expected);
  });
});

it('the goal options carry the catalogue image for the selector', async () => {
  const res = await call('get', '/nutrition-plan-templates/goal-options');
  expect(res.status).toBe(200);
  for (const option of res.body.goals) {
    expect(option).toHaveProperty('image_url');
    expect(option).toHaveProperty('image_thumbnail_url');
  }
});
