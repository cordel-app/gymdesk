// #4730: one Save of the Training Plan Template editor persists the template's
// fields and its whole workout list together, or none of it — for a gym's
// templates and for Cordel's Base ones.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const superadmin = vi.hoisted(() => ({ on: true }));
vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockImplementation(async () => ({
          publicMetadata: superadmin.on ? { platform_role: 'superadmin' } : {}, fullName: 'Super Admin', firstName: 'Super', lastName: 'Admin',
        })),
      },
    })),
  };
});

import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, createTestMembership, request, TEST_AUTH_HEADER } from './helpers';

const stamp = Date.now();
let gymId: string;
let otherGymId: string;
const plans: number[] = [];
const systemWorkouts: number[] = [];

const insertWorkout = async (gym: string | null, name: string, status = 'active') => {
  const id = Number((await db.query(
    'INSERT INTO workout_templates (gym_id, name, status) VALUES (?, ?, ?)', [gym, `${name} ${stamp}`, status],
  )).insertId);
  if (gym === null) systemWorkouts.push(id);
  return id;
};

beforeAll(async () => {
  gymId = await createTestGym('Single Save Gym');
  otherGymId = await createTestGym('Single Save Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
});

afterAll(async () => {
  for (const id of plans) {
    await db.query('DELETE FROM training_plan_template_workouts WHERE training_plan_template_id = ?', [id]);
    await db.query('DELETE FROM training_plan_templates WHERE id = ?', [id]);
  }
  await cleanupTestGyms();
  for (const id of systemWorkouts) await db.query('DELETE FROM workout_templates WHERE id = ?', [id]);
  await db.end();
});

const as = (gym: string) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gym });

describe.each([
  ["a gym's template", '/training-plan-templates', true],
  ['a Base template', '/platform/training-plan-templates', false],
])('saving %s', (_label, root, isGym) => {
  let owner: string | null;
  let headers: Record<string, string>;
  let a: number;
  let b: number;
  let c: number;
  let inactive: number;
  let foreign: number;
  let plan: number;
  let links: number[];
  let run = 0;

  beforeAll(async () => {
    owner = isGym ? gymId : null;
    headers = isGym ? as(gymId) : { Authorization: TEST_AUTH_HEADER };
    a = await insertWorkout(owner, 'A');
    b = await insertWorkout(owner, 'B');
    c = await insertWorkout(owner, 'C');
    inactive = await insertWorkout(owner, 'Inactive', 'inactive');
    foreign = await insertWorkout(isGym ? otherGymId : gymId, `Foreign ${isGym}`);
  });

  // Each test starts from: A on Monday, B on Day 2, C on All Days.
  beforeEach(async () => {
    run += 1;
    plan = Number((await db.query(
      "INSERT INTO training_plan_templates (gym_id, name, description, status) VALUES (?, ?, 'Before', 'active')",
      [owner, `Plan ${isGym} ${run} ${stamp}`],
    )).insertId);
    plans.push(plan);
    links = [];
    for (const [i, [workout, weekday, numbered]] of ([[a, 0, null], [b, null, 2], [c, null, null]] as const).entries()) {
      links.push(Number((await db.query(
        `INSERT INTO training_plan_template_workouts
           (gym_id, training_plan_template_id, workout_template_id, position, scheduled_weekday, numbered_day) VALUES (?, ?, ?, ?, ?, ?)`,
        [owner, plan, workout, i + 1, weekday, numbered],
      )).insertId));
    }
  });

  const put = (body: object) => request.put(`${root}/${plan}`).set(headers).send(body);
  /** The stored state an editor would open on: the fields, then [workout, weekday, numbered day] in order. */
  const state = async () => {
    const { body } = await request.get(`${root}/${plan}`).set(headers).expect(200);
    return {
      description: body.description, status: body.status, num_days: Number(body.num_days),
      workouts: (body.workouts ?? []).map((w: any) => [w.workout_template_id, w.scheduled_weekday, w.numbered_day]),
    };
  };
  const BEFORE = () => ({
    description: 'Before', status: 'active', num_days: 7, workouts: [[a, 0, null], [b, null, 2], [c, null, null]],
  });

  it('persists fields, a removal, an addition, a day change and the order in one request', async () => {
    const res = await put({
      description: 'After', status: 'draft',
      workouts: [
        { id: links[2], scheduled_weekday: 4, numbered_day: null },
        { workout_template_id: a, numbered_day: 1, scheduled_weekday: null },
        { id: links[0], scheduled_weekday: 0, numbered_day: null },
      ],
    }).expect(200);
    expect(Number(res.body.workout_count)).toBe(3);
    expect(await state()).toEqual({
      description: 'After', status: 'draft', num_days: 3, workouts: [[c, 4, null], [a, null, 1], [a, 0, null]],
    });
    // The tree the editor opens on lists them in the saved order too.
    const tree = await request.get(`${root}/${plan}/hierarchy`).set(headers).expect(200);
    expect(tree.body.workouts.map((w: any) => [w.position, w.workout_template_id])).toEqual([[1, c], [2, a], [3, a]]);
    const { rows } = await db.query(
      'SELECT id, position, gym_id FROM training_plan_template_workouts WHERE training_plan_template_id = ? ORDER BY position', [plan],
    );
    expect(rows.map((r: any) => r.position)).toEqual([1, 2, 3]);
    expect(rows.map((r: any) => r.gym_id)).toEqual([owner, owner, owner]);
    // A kept workout is the same link, not a copy of it.
    expect([rows[0].id, rows[2].id]).toEqual([links[2], links[0]]);
  });

  it('empties the template with an empty list, and leaves the workouts alone without one', async () => {
    await put({ description: 'Only fields' }).expect(200);
    expect(await state()).toEqual({ ...BEFORE(), description: 'Only fields' });
    await put({ workouts: [] }).expect(200);
    expect((await state()).workouts).toEqual([]);
  });

  it('saves nothing when an added workout is not one it may use', async () => {
    for (const workout of [foreign, inactive, 999999999]) {
      const res = await put({ description: 'After', workouts: [{ id: links[1], numbered_day: 5 }, { workout_template_id: workout }] });
      expect([res.status, res.body.code]).toEqual([400, 'workout_not_assignable']);
      expect(await state()).toEqual(BEFORE());
    }
  });

  it('saves nothing when a workout it keeps is no longer there', async () => {
    await db.query('DELETE FROM training_plan_template_workouts WHERE id = ?', [links[1]]);
    const res = await put({ description: 'After', workouts: links.map((id) => ({ id })) });
    expect([res.status, res.body.code]).toEqual([409, 'workouts_changed']);
    expect(await state()).toEqual({ ...BEFORE(), workouts: [[a, 0, null], [c, null, null]] });
  });

  it("never takes another template's workout", async () => {
    const other = Number((await db.query(
      "INSERT INTO training_plan_templates (gym_id, name, status) VALUES (?, ?, 'active')", [owner, `Other ${isGym} ${run} ${stamp}`],
    )).insertId);
    plans.push(other);
    const link = Number((await db.query(
      'INSERT INTO training_plan_template_workouts (gym_id, training_plan_template_id, workout_template_id, position) VALUES (?, ?, ?, 1)',
      [owner, other, a],
    )).insertId);
    await put({ workouts: [{ id: link, scheduled_weekday: 3 }] }).expect(409);
    const { rows } = await db.query('SELECT training_plan_template_id AS t, scheduled_weekday AS d FROM training_plan_template_workouts WHERE id = ?', [link]);
    expect(rows[0]).toEqual({ t: other, d: null });
  });

  it('refuses a malformed list and saves nothing', async () => {
    for (const workouts of [
      'x', [null], [{}], [{ id: 'x' }], [{ id: links[0] }, { id: links[0] }],
      [{ id: links[0], scheduled_weekday: 7 }], [{ id: links[0], scheduled_weekday: 1, numbered_day: 1 }],
    ]) {
      await put({ description: 'After', workouts }).expect(400);
    }
    expect(await state()).toEqual(BEFORE());
  });

  it('keeps an existing workout that became inactive', async () => {
    await db.query("UPDATE workout_templates SET status = 'inactive' WHERE id = ?", [b]);
    try {
      await put({ workouts: [{ id: links[1], scheduled_weekday: 6 }] }).expect(200);
      expect((await state()).workouts).toEqual([[b, 6, null]]);
    } finally {
      await db.query("UPDATE workout_templates SET status = 'active' WHERE id = ?", [b]);
    }
  });

  it('refuses who may not write it', async () => {
    const body = { description: 'After', workouts: [] };
    await request.put(`${root}/${plan}`).send(body).expect(401);
    if (isGym) {
      await request.put(`${root}/${plan}`).set(as(otherGymId)).send(body).expect(404);
    } else {
      // A gym cannot change a Base template, through either router.
      await request.put(`/training-plan-templates/${plan}`).set(as(gymId)).send(body).expect(403);
      superadmin.on = false;
      try { await request.put(`${root}/${plan}`).set(headers).send(body).expect(403); } finally { superadmin.on = true; }
    }
    expect(await state()).toEqual(BEFORE());
  });
});
