// #4719 — a workout on a numbered day (Day 1 … Day 7) at the three levels: Base Training Plan
// Templates, gym templates and Assigned Training Plans, and the copies between them.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

// A platform superadmin only while `superadmin.on`: the Base routes need one, the gym's do not.
const superadmin = vi.hoisted(() => ({ on: false }));
vi.mock('@clerk/backend', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@clerk/backend')>()),
  verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
  createClerkClient: vi.fn(() => ({
    users: {
      getUser: vi.fn().mockImplementation(async () => ({
        publicMetadata: superadmin.on ? { platform_role: 'superadmin' } : {}, fullName: 'Test User', firstName: 'Test', lastName: 'User',
      })),
      getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
    },
  })),
}));

const stamp = Date.now();
let gymId: string;
let otherGymId: string;
let memberId: number;
let baseTemplateId: number;
let baseWorkoutId: number;

const as = (gid: string) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gid });
const platform = { Authorization: TEST_AUTH_HEADER };
/** What a tree says about each workout's day, in plan order. */
const days = (workouts: any[]) => workouts.map((w) => [w.scheduled_weekday, w.numbered_day]);
/** Day 3, Monday, Day 1, All Days, Day 7: out of numeric order, so a copy that sorted or converted them shows. */
const MIXED: [number | null, number | null][] = [[null, 3], [0, null], [null, 1], [null, null], [null, 7]];

beforeAll(async () => {
  gymId = await createTestGym('Numbered Template Gym');
  await createTestMembership(gymId, 'admin');
  otherGymId = await createTestGym('Numbered Template Other Gym');
  await createTestMembership(otherGymId, 'admin');
  memberId = (await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'Numbered Member', ?)`, [gymId, `numbered-${stamp}@test.com`])).insertId;
  baseWorkoutId = (await db.query(
    `INSERT INTO workout_templates (gym_id, name) VALUES (NULL, ?)`, [`Numbered Base Workout ${stamp}`])).insertId;
  baseTemplateId = (await db.query(
    `INSERT INTO training_plan_templates (gym_id, name, status) VALUES (NULL, ?, 'active')`, [`Numbered Base ${stamp}`])).insertId;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.query('DELETE FROM training_plan_template_workouts WHERE training_plan_template_id = ?', [baseTemplateId]);
  await db.query('DELETE FROM training_plan_templates WHERE id = ?', [baseTemplateId]);
  await db.query('DELETE FROM workout_templates WHERE id = ?', [baseWorkoutId]);
  await db.end();
});

describe('numbered days in a Base Training Plan Template', () => {
  beforeAll(() => { superadmin.on = true; });
  afterAll(() => { superadmin.on = false; });

  it('adds workouts on weekdays, All Days and numbered days, and reads them back', async () => {
    for (const [scheduled_weekday, numbered_day] of MIXED) {
      const res = await request.post(`/platform/training-plan-templates/${baseTemplateId}/workouts`).set(platform)
        .send({ workout_template_id: baseWorkoutId, scheduled_weekday, numbered_day });
      expect(res.status).toBe(201);
      expect([res.body.scheduled_weekday, res.body.numbered_day]).toEqual([scheduled_weekday, numbered_day]);
    }
    const tree = await request.get(`/platform/training-plan-templates/${baseTemplateId}/hierarchy`).set(platform).expect(200);
    expect(days(tree.body.workouts)).toEqual(MIXED);
    const detail = await request.get(`/platform/training-plan-templates/${baseTemplateId}`).set(platform).expect(200);
    expect(days(detail.body.workouts)).toEqual(MIXED);
  });

  it('moves a workout between a weekday and a numbered day, never leaving both', async () => {
    const link = (await request.get(`/platform/training-plan-templates/${baseTemplateId}/workouts`).set(platform)).body[1];
    const url = `/platform/training-plan-templates/${baseTemplateId}/workouts/${link.id}`;
    const numbered = await request.put(url).set(platform).send({ numbered_day: 5 }).expect(200);
    expect([numbered.body.scheduled_weekday, numbered.body.numbered_day]).toEqual([null, 5]);
    const weekday = await request.put(url).set(platform).send({ scheduled_weekday: 0 }).expect(200);
    expect([weekday.body.scheduled_weekday, weekday.body.numbered_day]).toEqual([0, null]);
  });

  it('refuses a day out of range and a workout on both kinds of day', async () => {
    const url = `/platform/training-plan-templates/${baseTemplateId}/workouts`;
    for (const bad of [{ numbered_day: 0 }, { numbered_day: 8 }, { numbered_day: 1.5 }, { numbered_day: 'x' }, { numbered_day: 1, scheduled_weekday: 0 }]) {
      await request.post(url).set(platform).send({ workout_template_id: baseWorkoutId, ...bad }).expect(400);
    }
  });
});

describe('numbered days in a gym template and an Assigned Training Plan', () => {
  let templateId: number;
  let planId: number;
  const plan = async (id = planId) => (await request.get(`/members/${memberId}/training-plans/${id}`).set(as(gymId)).expect(200)).body;

  it('keeps every day, in order, when a Base template is imported', async () => {
    const res = await request.post('/training-plan-templates/import').set(as(gymId)).send({ baseTemplateIds: [baseTemplateId] });
    expect(res.status).toBeLessThan(300);
    templateId = res.body.imported[0];
    const tree = await request.get(`/training-plan-templates/${templateId}/hierarchy`).set(as(gymId)).expect(200);
    expect(days(tree.body.workouts)).toEqual(MIXED);
  });

  it('edits numbered days in the gym template, and keeps them when it is duplicated', async () => {
    const list = await request.get(`/training-plan-templates/${templateId}/workouts`).set(as(gymId)).expect(200);
    const url = `/training-plan-templates/${templateId}/workouts`;
    const moved = await request.put(`${url}/${list.body[3].id}`).set(as(gymId)).send({ numbered_day: 2 }).expect(200);
    expect([moved.body.scheduled_weekday, moved.body.numbered_day]).toEqual([null, 2]);
    await request.put(`${url}/${list.body[3].id}`).set(as(gymId)).send({ scheduled_weekday: null }).expect(200);
    await request.put(`${url}/${list.body[3].id}`).set(as(gymId)).send({ numbered_day: 9 }).expect(400);
    await request.put(`${url}/${list.body[3].id}`).set(as(otherGymId)).send({ numbered_day: 2 }).expect(404);
    const added = await request.post(url).set(as(gymId)).send({ workout_template_id: list.body[0].workout_template_id, numbered_day: 6 }).expect(201);
    expect(added.body.numbered_day).toBe(6);
    await request.delete(`${url}/${added.body.id}`).set(as(gymId)).expect(204);
    const copy = await request.post(`/training-plan-templates/${templateId}/duplicate`).set(as(gymId));
    expect(copy.status).toBeLessThan(300);
    const tree = await request.get(`/training-plan-templates/${copy.body.id}/hierarchy`).set(as(gymId)).expect(200);
    expect(days(tree.body.workouts)).toEqual(MIXED);
  });

  it('keeps every day, in order, when the template is assigned to a member', async () => {
    const res = await request.post(`/training-plan-templates/${templateId}/assign`).set(as(gymId))
      .send({ member_id: memberId });
    expect(res.status).toBe(201);
    planId = res.body.id;
    expect(days((await plan()).workouts)).toEqual(MIXED);
  });

  it('carries the days into an edit draft, and publishes a changed numbered day as a new version', async () => {
    // A plan that started before today is edited through a version Draft (#3409).
    await db.query("UPDATE member_training_plans SET start_date = '2026-11-01' WHERE id = ?", [planId]);
    const draft = await request.post(`/members/${memberId}/training-plans/${planId}/edit-draft`).set(as(gymId));
    expect(draft.status).toBeLessThan(300);
    const tree = await plan(draft.body.id);
    expect(days(tree.workouts)).toEqual(MIXED);
    const url = `/members/${memberId}/training-plans/${draft.body.id}/workouts`;
    const changed = await request.put(`${url}/${tree.workouts[0].id}`).set(as(gymId)).send({ numbered_day: 4 }).expect(200);
    expect([changed.body.scheduled_weekday, changed.body.numbered_day]).toEqual([null, 4]);
    const published = await request.post(`/members/${memberId}/training-plans/${draft.body.id}/activate`).set(as(gymId)).send({ confirm: true });
    expect(published.status).toBeLessThan(300);
    const { rows } = await db.query('SELECT id, status FROM member_training_plans WHERE id IN (?, ?) ORDER BY id', [planId, draft.body.id]);
    expect(rows.map((r: any) => r.status)).toEqual(['completed', 'active']);
    planId = draft.body.id;
  });

  it('adds, renames and duplicates a workout of the plan without losing its numbered day', async () => {
    const url = `/members/${memberId}/training-plans/${planId}/workouts`;
    const added = await request.post(url).set(as(gymId)).send({ name: 'Legs', numbered_day: 2 }).expect(201);
    expect([added.body.scheduled_weekday, added.body.numbered_day]).toEqual([null, 2]);
    const renamed = await request.put(`${url}/${added.body.id}`).set(as(gymId)).send({ name: 'Legs B' }).expect(200);
    expect(renamed.body.numbered_day).toBe(2);
    await request.post(`${url}/${added.body.id}/duplicate`).set(as(gymId)).expect(201);
    const copy = (await plan()).workouts.at(-1);
    expect(copy).toMatchObject({ name: 'Legs B (copy)', scheduled_weekday: null, numbered_day: 2 });
    await request.post(url).set(as(gymId)).send({ name: 'Both', numbered_day: 2, scheduled_weekday: 1 }).expect(400);
  });
});

describe('the database', () => {
  it('refuses a workout on a weekday and a numbered day, and a numbered day out of 1..7', async () => {
    const { rows } = await db.query('SELECT id FROM member_training_plans WHERE member_id = ? LIMIT 1', [memberId]);
    for (const [weekday, numbered] of [[0, 1], [null, 0], [null, 8]]) {
      await expect(db.query(
        `INSERT INTO workouts (gym_id, training_plan_id, name, position, scheduled_weekday, numbered_day) VALUES (?, ?, 'Bad', 99, ?, ?)`,
        [gymId, rows[0].id, weekday, numbered],
      )).rejects.toThrow();
    }
  });
});
