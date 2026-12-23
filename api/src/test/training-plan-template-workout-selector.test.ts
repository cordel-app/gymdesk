// #4729: every Workout Template the Training Plan Template editor offers is one
// the API accepts, and neither offers nor accepts another owner's.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockResolvedValue({
          publicMetadata: { platform_role: 'superadmin' }, fullName: 'Super Admin', firstName: 'Super', lastName: 'Admin',
        }),
      },
    })),
  };
});

import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

const stamp = Date.now();
let gymId: string;
let otherGymId: string;
let own: number;
let ownInactive: number;
let ownDeleted: number;
let foreign: number;
let system: number;
let systemInactive: number;
let gymPlan: number;
let basePlan: number;

const insertWorkout = async (gym: string | null, name: string, status = 'active') => Number((await db.query(
  `INSERT INTO workout_templates (gym_id, name, status, deleted_at) VALUES (?, ?, ?, ${status === 'deleted' ? 'UTC_TIMESTAMP()' : 'NULL'})`,
  [gym, `${name} ${stamp}`, status],
)).insertId);
const insertPlan = async (gym: string | null, name: string) => Number((await db.query(
  "INSERT INTO training_plan_templates (gym_id, name, num_days, status, created_by) VALUES (?, ?, 0, 'active', 'Test')",
  [gym, `${name} ${stamp}`],
)).insertId);

const asGym = () => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId });
const asCordel = { Authorization: TEST_AUTH_HEADER };
const linkInGym = (plan: number, workout: number) =>
  request.post(`/training-plan-templates/${plan}/workouts`).set(asGym()).send({ workout_template_id: workout });
const linkInBase = (workout: number) =>
  request.post(`/platform/training-plan-templates/${basePlan}/workouts`).set(asCordel).send({ workout_template_id: workout });
const linkCount = async (plan: number) => Number((await db.query(
  'SELECT COUNT(*) AS n FROM training_plan_template_workouts WHERE training_plan_template_id = ?', [plan],
)).rows[0].n);

beforeAll(async () => {
  gymId = await createTestGym('Workout Selector Gym');
  otherGymId = await createTestGym('Workout Selector Other Gym');
  await createTestMembership(gymId, 'admin');
  own = await insertWorkout(gymId, 'Own');
  ownInactive = await insertWorkout(gymId, 'Own inactive', 'inactive');
  ownDeleted = await insertWorkout(gymId, 'Own deleted', 'deleted');
  foreign = await insertWorkout(otherGymId, 'Foreign');
  system = await insertWorkout(null, 'System');
  systemInactive = await insertWorkout(null, 'System inactive', 'inactive');
  gymPlan = await insertPlan(gymId, 'Gym plan');
  basePlan = await insertPlan(null, 'Base plan');
});

afterAll(async () => {
  await db.query('DELETE FROM training_plan_template_workouts WHERE training_plan_template_id = ?', [basePlan]);
  await cleanupTestGyms();
  await db.query('DELETE FROM training_plan_templates WHERE id = ?', [basePlan]);
  await db.query('DELETE FROM workout_templates WHERE id IN (?, ?) AND gym_id IS NULL', [system, systemInactive]);
  await db.end();
});

describe("a gym's Training Plan Template", () => {
  it("offers the gym's own active workouts and nobody else's", async () => {
    const res = await request.get('/workout-templates?status=active').set(asGym()).expect(200);
    expect(res.body.map((w: any) => w.id)).toEqual([own]);
  });

  it('accepts every workout it offers', async () => {
    const { body } = await request.get('/workout-templates?status=active').set(asGym()).expect(200);
    for (const w of body) await linkInGym(gymPlan, w.id).expect(201);
    expect(await linkCount(gymPlan)).toBe(body.length);
  });

  it('refuses a forged id: another gym, System, inactive or deleted', async () => {
    const before = await linkCount(gymPlan);
    for (const id of [foreign, system, ownInactive, ownDeleted]) await linkInGym(gymPlan, id).expect(400);
    expect(await linkCount(gymPlan)).toBe(before);
  });

  it('offers and accepts a System workout once the gym imports it', async () => {
    await request.post('/workout-templates/import').set(asGym()).send({ baseTemplateIds: [system] }).expect(201);
    const { body } = await request.get('/workout-templates?status=active').set(asGym()).expect(200);
    const copy = body.find((w: any) => w.cloned_from_id === system);
    expect(copy.gym_id).toBe(gymId);
    await linkInGym(gymPlan, copy.id).expect(201);
  });

  it('keeps an existing link to a workout it would no longer offer', async () => {
    const plan = await insertPlan(gymId, 'Legacy plan');
    const links: number[] = [];
    for (const [i, id] of [system, ownInactive].entries()) {
      links.push(Number((await db.query(
        'INSERT INTO training_plan_template_workouts (gym_id, training_plan_template_id, workout_template_id, position) VALUES (?, ?, ?, ?)',
        [gymId, plan, id, i + 1],
      )).insertId));
    }
    await request.put(`/training-plan-templates/${plan}`).set(asGym()).send({ description: 'Edited' }).expect(200);
    await request.put(`/training-plan-templates/${plan}/workouts/${links[0]}`).set(asGym()).send({ scheduled_weekday: 2 }).expect(200);
    await request.put(`/training-plan-templates/${plan}/workouts/reorder`).set(asGym()).send({ order: [links[1], links[0]] }).expect(200);
    const { body } = await request.get(`/training-plan-templates/${plan}/hierarchy`).set(asGym()).expect(200);
    expect(body.workouts.map((w: any) => [w.id, w.workout_template_id, w.scheduled_weekday]))
      .toEqual([[links[1], ownInactive, null], [links[0], system, 2]]);
  });
});

describe('a Base Training Plan Template', () => {
  it('offers active System workouts only, and accepts them', async () => {
    const res = await request.get(`/platform/workout-templates?status=active&limit=100&name=${stamp}`).set(asCordel).expect(200);
    expect(res.body.items.map((w: any) => w.id)).toEqual([system]);
    await linkInBase(system).expect(201);
  });

  it("refuses a gym's workout and an inactive System one", async () => {
    const before = await linkCount(basePlan);
    for (const id of [own, foreign, systemInactive]) await linkInBase(id).expect(400);
    expect(await linkCount(basePlan)).toBe(before);
  });

  it('cannot have its workouts added or reordered by a gym', async () => {
    const { rows } = await db.query(
      'SELECT id, position FROM training_plan_template_workouts WHERE training_plan_template_id = ?', [basePlan],
    );
    await linkInGym(basePlan, own).expect(403);
    await request.put(`/training-plan-templates/${basePlan}/workouts/reorder`).set(asGym())
      .send({ order: rows.map((r: any) => r.id) }).expect(403);
    expect(await linkCount(basePlan)).toBe(rows.length);
  });
});
