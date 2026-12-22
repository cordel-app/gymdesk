// #4671 — a plan goal's options and its validation come from the Nutrition Goals
// catalogue of the plan's scope, never from a hardcoded list, and Personal Goals
// are never Nutrition Goals. Gym templates and Assigned Nutrition Plans here; the
// Base (Cordel) template scope is in platform-nutrition-plan-templates.test.ts.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const PERSONAL_GOAL_SLUGS = ['weight_loss', 'weight_gain', 'muscle_gain', 'maintenance', 'performance', 'recovery', 'energy'];

let gymId: string;
let otherGymId: string;
let memberId: number;
let templateId: number;
let planId: number;
const suffix = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
const ownSlug = `hydration-days-${suffix}`;
const otherSlug = `other-gym-goal-${suffix}`;

async function addGymGoal(gym: string, name: string, slug: string, status = 'active'): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO nutrition_goals (gym_id, name, entity_slug, status) VALUES (?, ?, ?, ?)',
    [gym, name, slug, status],
  );
  return insertId;
}

async function options(path: string, gym = gymId): Promise<{ slug: string; name: string; is_system: boolean }[]> {
  const res = await request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
  expect(res.status).toBe(200);
  return res.body.goals;
}

function postGoal(path: string, itemName: unknown, gym = gymId) {
  return request.post(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym)
    .send({ item_name: itemName, quantity: 1, unit: 'u' });
}

beforeAll(async () => {
  gymId = await createTestGym('NPGC Test Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('NPGC Other Gym');
  await createTestMembership(otherGymId, 'admin');

  await addGymGoal(gymId, `Hydration Days ${suffix}`, ownSlug);
  await addGymGoal(otherGymId, `Other Gym Goal ${suffix}`, otherSlug);

  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'NPGC Member', ?)`,
    [gymId, `npgc-${suffix}@test.com`],
  );
  memberId = insertId;

  const tpl = await request.post('/nutrition-plan-templates')
    .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
    .send({ name: `NPGC Template ${suffix}` });
  expect(tpl.status).toBe(201);
  templateId = tpl.body.id;

  const assigned = await request.post(`/nutrition-plan-templates/${templateId}/assign`)
    .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
    .send({ confirm: true, member_id: memberId, start_date: '2099-01-01' });
  expect(assigned.status).toBe(201);
  planId = assigned.body.id;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe.each([
  ['/nutrition-plan-templates', () => `/nutrition-plan-templates/${templateId}/goals`],
  ['/member-nutrition-plans', () => `/member-nutrition-plans/${planId}/goals`],
])('%s goal options and validation (#4671)', (base, goalsPath) => {
  it('requires auth', async () => {
    const res = await request.get(`${base}/goal-options`).set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it('offers the System Nutrition Goals and the gym\'s own, never a Personal Goal or another gym\'s goal', async () => {
    const slugs = (await options(`${base}/goal-options`)).map((g) => g.slug);
    for (const s of ['protein', 'water', 'calories', 'carbohydrates', 'fats', 'fiber', 'fasting']) expect(slugs).toContain(s);
    expect(slugs).toContain(ownSlug);
    expect(slugs).not.toContain(otherSlug);
    for (const s of PERSONAL_GOAL_SLUGS) expect(slugs).not.toContain(s);
    // Each value once, so the selector has no duplicate options.
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it('labels the gym\'s own goal with its catalogue name', async () => {
    const own = (await options(`${base}/goal-options`)).find((g) => g.slug === ownSlug);
    expect(own).toMatchObject({ name: `Hydration Days ${suffix}`, is_system: false });
  });

  it('accepts a System goal (Fasting) and the gym\'s own goal, reporting its catalogue name', async () => {
    const fasting = await postGoal(goalsPath(), 'fasting');
    expect(fasting.status).toBe(201);
    expect(fasting.body.item_name).toBe('fasting');

    const own = await postGoal(goalsPath(), ownSlug);
    expect(own.status).toBe(201);
    expect(own.body.goal_name).toBe(`Hydration Days ${suffix}`);
  });

  it.each(PERSONAL_GOAL_SLUGS)('rejects the Personal Goal %s', async (slug) => {
    const res = await postGoal(goalsPath(), slug);
    expect(res.status).toBe(400);
  });

  it('rejects another gym\'s goal, an unknown value and a missing one', async () => {
    expect((await postGoal(goalsPath(), otherSlug)).status).toBe(400);
    expect((await postGoal(goalsPath(), 'sleep')).status).toBe(400);
    expect((await postGoal(goalsPath(), undefined)).status).toBe(400);
  });
});

describe('catalogue changes reach the selector and the write paths (#4671)', () => {
  it('a goal added to the gym catalogue is offered and accepted; once deleted it is neither', async () => {
    const slug = `late-goal-${suffix}`;
    const id = await addGymGoal(gymId, `Late Goal ${suffix}`, slug);
    expect((await options('/nutrition-plan-templates/goal-options')).map((g) => g.slug)).toContain(slug);
    expect((await postGoal(`/nutrition-plan-templates/${templateId}/goals`, slug)).status).toBe(201);

    await db.query("UPDATE nutrition_goals SET status = 'deleted' WHERE id = ?", [id]);
    expect((await options('/nutrition-plan-templates/goal-options')).map((g) => g.slug)).not.toContain(slug);
    expect((await postGoal(`/member-nutrition-plans/${planId}/goals`, slug)).status).toBe(400);
  });

  it('PUT refuses a Personal Goal as the new item_name', async () => {
    const created = await postGoal(`/nutrition-plan-templates/${templateId}/goals`, 'protein');
    expect(created.status).toBe(201);
    const res = await request.put(`/nutrition-plan-templates/${templateId}/goals/${created.body.id}`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({ item_name: 'muscle_gain' });
    expect(res.status).toBe(400);
    const ok = await request.put(`/nutrition-plan-templates/${templateId}/goals/${created.body.id}`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({ item_name: ownSlug });
    expect(ok.status).toBe(200);
    expect(ok.body.item_name).toBe(ownSlug);
  });
});

describe('existing Personal Goal rows are kept, not rewritten (#4671)', () => {
  it('a legacy weight_loss goal stays readable, editable in its other fields and removable', async () => {
    const { insertId } = await db.query(
      `INSERT INTO nutrition_plan_template_goals (gym_id, nutrition_plan_template_id, item_name, quantity, unit, frequency, applies_all_days, position)
       VALUES (?, ?, 'weight_loss', 2, 'kg', 'daily', 1, 99)`,
      [gymId, templateId],
    );
    const list = await request.get(`/nutrition-plan-templates/${templateId}/goals`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(list.status).toBe(200);
    const legacy = list.body.find((g: any) => g.id === insertId);
    expect(legacy).toMatchObject({ item_name: 'weight_loss', goal_name: null });

    const edit = await request.put(`/nutrition-plan-templates/${templateId}/goals/${insertId}`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({ quantity: 3 });
    expect(edit.status).toBe(200);
    expect(edit.body.item_name).toBe('weight_loss');

    const del = await request.delete(`/nutrition-plan-templates/${templateId}/goals/${insertId}`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect([200, 204]).toContain(del.status);
  });
});
