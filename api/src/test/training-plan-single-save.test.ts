// #4731: one Save of an Assigned Training Plan persists its fields and its whole workout tree
// (workouts, blocks, exercises) together, or none of it, and a workout can be added only from a
// Workout Template the gym may assign.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createBaseExercise, createTestGym, createTestMembership, deleteBaseExercises, request,
} from './helpers';

const stamp = Date.now();
let gymId: string;
let otherGymId: string;
let memberId: number;
let squat: number;
let press: number;
let foreignExercise: number;
let basePlank: number;
let baseUnused: number;
let planId: number;
let systemTemplate: number;

const auth = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const url = (id = planId) => `/members/${memberId}/training-plans/${id}`;
const read = async (id = planId) => (await auth(request.get(url(id))).expect(200)).body;
const put = (body: object, id = planId) => auth(request.put(url(id))).send(body);

const insert = async (sql: string, params: unknown[]) => Number((await db.query(sql, params)).insertId);
const exercise = (gym: string, name: string) =>
  insert('INSERT INTO exercises (gym_id, name) VALUES (?, ?)', [gym, `${name} ${stamp}`]);
const template = (gym: string | null, name: string, status = 'active') =>
  insert('INSERT INTO workout_templates (gym_id, name, status) VALUES (?, ?, ?)', [gym, `${name} ${stamp}`, status]);

/** What a member would train, in order; ids are left out so before and after can be compared. */
const outline = (plan: any) => (plan.workouts ?? []).map((w: any) => [
  w.name, w.scheduled_weekday, w.numbered_day,
  (w.blocks ?? []).map((b: any) => [b.type, b.rounds, (b.exercises ?? []).map((e: any) => [e.exercise_id, e.sets, e.notes])]),
]);

beforeAll(async () => {
  gymId = await createTestGym('Plan Single Save Gym');
  otherGymId = await createTestGym('Plan Single Save Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  memberId = await insert('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'Saver', `pss-${stamp}@test.com`]);
  squat = await exercise(gymId, 'Squat');
  press = await exercise(gymId, 'Press');
  foreignExercise = await exercise(otherGymId, 'Foreign');
  basePlank = await createBaseExercise({ name: `Base Plank ${stamp}` });
  baseUnused = await createBaseExercise({ name: `Base Unused ${stamp}` });
  systemTemplate = await template(null, 'System');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.query('DELETE FROM workout_templates WHERE id = ?', [systemTemplate]);
  await deleteBaseExercises([basePlank, baseUnused]);
  await db.end();
});

// Each test starts from a Draft holding: Push on Monday (a Circuit of squat + a Base plank with a
// note, then a Standard press) and Pull on Day 2 (no blocks), with a removed workout behind them.
beforeEach(async () => {
  planId = await insert(
    `INSERT INTO member_training_plans (gym_id, member_id, name, description, status, start_date)
     VALUES (?, ?, 'Strength', 'Before', 'draft', CURRENT_DATE)`, [gymId, memberId]);
  const workout = (name: string, position: number, weekday: number | null, day: number | null, deleted = false) => insert(
    `INSERT INTO workouts (gym_id, training_plan_id, name, position, scheduled_weekday, numbered_day, deleted_at)
     VALUES (?, ?, ?, ?, ?, ?, ${deleted ? 'UTC_TIMESTAMP()' : 'NULL'})`, [gymId, planId, name, position, weekday, day]);
  await workout('Removed', 1, null, null, true);
  const push = await workout('Push', 2, 0, null);
  await workout('Pull', 3, null, 2);
  await db.query("INSERT INTO workout_translations (workout_id, locale, name) VALUES (?, 'es', 'Empuje')", [push]);
  const block = (type: string, position: number, rounds: number | null) => insert(
    'INSERT INTO workout_blocks (gym_id, workout_id, position, type, rounds) VALUES (?, ?, ?, ?, ?)', [gymId, push, position, type, rounds]);
  const circuit = await block('Circuit', 1, 4);
  const standard = await block('Standard', 2, null);
  const line = (blockId: number, position: number, own: number | null, base: number | null, notes: string | null) => db.query(
    `INSERT INTO workout_exercises (gym_id, workout_block_id, position, exercise_id, base_exercise_id, sets, target_value, notes)
     VALUES (?, ?, ?, ?, ?, 3, 12.5, ?)`, [gymId, blockId, position, own, base, notes]);
  await line(circuit, 1, squat, null, null);
  await line(circuit, 2, null, basePlank, 'Hold it');
  await line(standard, 1, press, null, null);
});

const START = () => [
  ['Push', 0, null, [['Circuit', 4, [[squat, 3, null], [basePlank, 3, 'Hold it']]], ['Standard', null, [[press, 3, null]]]]],
  ['Pull', null, 2, []],
];
/** The tree as the editor sends it: `null` lists as empty ones. */
const editable = (plan: any) => (plan.workouts ?? []).map((w: any) => ({
  ...w, blocks: (w.blocks ?? []).map((b: any) => ({ ...b, exercises: b.exercises ?? [] })),
}));

describe('one Save of an Assigned Training Plan (#4731)', () => {
  it('stores the fields and every level of the tree together, keeping the ids of what stays', async () => {
    const before = await read();
    const [push, pull] = editable(before);
    const [circuit, standard] = push.blocks;
    const [squatLine, plankLine] = circuit.exercises;
    const res = await put({
      name: 'Strength 2', description: 'After', member_notes: 'Drink water',
      workouts: [
        { ...pull, name: 'Pull heavy', description: 'Slowly', scheduled_weekday: 4, numbered_day: null },
        {
          ...push,
          translations: { es: 'Empuje fuerte' },
          blocks: [
            { ...standard, exercises: [] },
            { type: 'Superset', name: 'New', exercises: [{ exercise_id: press, sets: 5 }] },
            { ...circuit, rounds: 6, exercises: [{ ...plankLine, sets: 9 }, squatLine, { exercise_id: press, rest_seconds: 90 }] },
          ],
        },
      ],
    });
    expect(res.status).toBe(200);
    const after = await read();
    expect(after).toMatchObject({ name: 'Strength 2', description: 'After', member_notes: 'Drink water', status: 'draft' });
    expect(outline(after)).toEqual([
      ['Pull heavy', 4, null, []],
      ['Push', 0, null, [
        ['Standard', null, []],
        ['Superset', null, [[press, 5, null]]],
        ['Circuit', 6, [[basePlank, 9, 'Hold it'], [squat, 3, null], [press, null, null]]],
      ]],
    ]);
    expect(outline(res.body)).toEqual(outline(after));
    expect(after.workouts.map((w: any) => w.id)).toEqual([pull.id, push.id]);
    expect(after.workouts[0].description).toBe('Slowly');
    expect(after.workouts[1].translations).toEqual({ es: 'Empuje fuerte' });
    expect(after.workouts[1].blocks[2].id).toBe(circuit.id);
    expect(after.workouts[1].blocks[2].exercises.slice(0, 2).map((e: any) => e.id)).toEqual([plankLine.id, squatLine.id]);
    expect(Number(after.workouts[1].blocks[2].exercises[0].target_value)).toBe(12.5);
  });

  it('moves an exercise to another block and keeps its row', async () => {
    const [push, pull] = editable(await read());
    const [circuit, standard] = push.blocks;
    const moved = standard.exercises[0];
    await put({ workouts: [{ ...push, blocks: [{ ...circuit, exercises: [moved, ...circuit.exercises] }, { ...standard, exercises: [] }] }, pull] }).expect(200);
    const after = await read();
    expect(after.workouts[0].blocks[0].exercises.map((e: any) => e.id)).toEqual([moved.id, ...circuit.exercises.map((e: any) => e.id)]);
    expect(after.workouts[0].blocks[1].exercises ?? []).toEqual([]);
  });

  it('removes what the list leaves out, and can empty the plan', async () => {
    const [push] = editable(await read());
    await put({ workouts: [{ ...push, blocks: [push.blocks[1]] }] }).expect(200);
    expect(outline(await read())).toEqual([['Push', 0, null, [['Standard', null, [[press, 3, null]]]]]]);
    await put({ workouts: [] }).expect(200);
    expect((await read()).workouts ?? []).toEqual([]);
  });

  it('changes nothing in the tree when it is sent back as read, or not sent', async () => {
    const before = await read();
    await put({ name: 'Renamed', workouts: editable(before) }).expect(200);
    await put({ description: 'Only this' }).expect(200);
    const after = await read();
    expect(after).toMatchObject({ name: 'Renamed', description: 'Only this' });
    const content = (plan: any) => plan.workouts.map(({ position: _p, ...w }: any) => w);
    expect(content(after)).toEqual(content(before));
    const { rows } = await db.query('SELECT COUNT(*) AS n FROM workout_exercises e JOIN workout_blocks b ON b.id = e.workout_block_id JOIN workouts w ON w.id = b.workout_id WHERE w.training_plan_id = ? AND e.modified_at IS NOT NULL', [planId]);
    expect(Number(rows[0].n)).toBe(0);
  });

  it('accepts a long plan, past the default request size', async () => {
    const blocks = Array.from({ length: 20 }, () => ({
      type: 'Circuit', exercises: Array.from({ length: 6 }, () => ({ exercise_id: squat, sets: 3, notes: 'x'.repeat(200) })),
    }));
    const workouts = Array.from({ length: 6 }, (_, i) => ({ name: `Day ${i + 1}`, blocks }));
    expect(JSON.stringify(workouts).length).toBeGreaterThan(110_000);
    await put({ workouts }).expect(200);
    expect((await read()).workouts).toHaveLength(6);
  }, 30_000);
});

describe('a refused Save keeps nothing (#4731)', () => {
  const refused = async (change: (tree: any[]) => any[], status: number, code?: string) => {
    const tree = editable(await read());
    const res = await put({ name: 'Must not stay', workouts: change(tree) });
    expect(res.status).toBe(status);
    if (code) expect(res.body.code).toBe(code);
    const after = await read();
    expect(after).toMatchObject({ name: 'Strength', description: 'Before' });
    expect(outline(after)).toEqual(START());
  };

  it('when an exercise is not the gym\'s, even with valid changes before it', async () => {
    const withExercise = (id: number) => ([push, pull]: any[]) => [
      { ...pull, name: 'Valid change' },
      { ...push, blocks: [...push.blocks, { type: 'Standard', exercises: [{ exercise_id: id }] }] },
    ];
    await refused(withExercise(foreignExercise), 400, 'exercise_not_available');
    await refused(withExercise(baseUnused), 400, 'exercise_not_available');
  });

  it('when a workout, block or exercise it names was removed meanwhile or is another plan\'s', async () => {
    const [push] = editable(await read());
    const other = await insert(
      "INSERT INTO member_training_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, 'Other', 'draft', CURRENT_DATE)", [gymId, memberId]);
    const res = await put({ workouts: [push] }, other);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('workouts_changed');
    await refused(([p, q]) => [p, { ...q, blocks: [{ id: 999999999, type: 'Standard', exercises: [] }] }], 409, 'workouts_changed');
  });

  it('when a block would go over its type\'s limit', () => refused(([push, pull]) => [
    { ...push, blocks: [push.blocks[0], { ...push.blocks[1], exercises: [...push.blocks[1].exercises, { exercise_id: squat }] }] }, pull,
  ], 422, 'too_many_exercises'));

  it('when the body is malformed', async () => {
    await refused(() => 'nope' as any, 400);
    await refused(([push]) => [push, push], 400);
    await refused(([push]) => [{ ...push, name: ' ' }], 400);
    await refused(([push]) => [{ ...push, blocks: undefined }], 400);
    await refused(([push]) => [{ ...push, blocks: [{ type: 'Standard' }] }], 400);
    await refused(([push]) => [{ ...push, blocks: [{ type: 'Nope', exercises: [] }] }], 400);
    await refused(([push]) => [{ ...push, blocks: [{ type: 'Standard', name: 7, exercises: [] }] }], 400);
    await refused(([push]) => [{ ...push, blocks: [{ type: 'Standard', exercises: [{ exercise_id: squat, sets: -1 }] }] }], 400);
    await refused(([push]) => [{ ...push, blocks: [{ type: 'Standard', exercises: [{ exercise_id: squat, result_type_id: 999999 }] }] }], 400);
  });

  it('on a completed plan', async () => {
    const tree = editable(await read());
    await db.query("UPDATE member_training_plans SET status = 'completed' WHERE id = ?", [planId]);
    expect((await put({ name: 'No', workouts: tree.slice(1) })).status).toBe(403);
    expect(outline(await read())).toEqual(START());
  });

  it('for another gym, a role without write access, and no session', async () => {
    const body = { name: 'No', workouts: [] };
    expect((await auth(request.put(url()), otherGymId).send(body)).status).toBe(404);
    expect((await request.put(url()).send(body)).status).toBe(401);
    await db.query("UPDATE gym_memberships SET role = 'member' WHERE gym_id = ?", [gymId]);
    try {
      expect((await put(body)).status).toBe(403);
    } finally {
      await db.query("UPDATE gym_memberships SET role = 'admin' WHERE gym_id = ?", [gymId]);
    }
    expect(outline(await read())).toEqual(START());
  });
});

describe('adding a workout from a Workout Template (#4731)', () => {
  /** What the editor does: reads the template and puts its content in the list. */
  const fromTemplate = async (id: number, gym = gymId) => {
    const { body } = await auth(request.get(`/workout-templates/${id}`), gym);
    return {
      workout_template_id: id, name: body.name ?? 'Unreadable', description: body.description, translations: body.translations,
      blocks: (body.blocks ?? []).map(({ id: _b, ...b }: any) => ({
        ...b, exercises: (b.exercises ?? []).map(({ id: _e, ...e }: any) => e),
      })),
    };
  };

  it('copies its structure, Base Exercises included, and leaves the template alone', async () => {
    const id = await template(gymId, 'Legs');
    await db.query("INSERT INTO workout_template_translations (workout_template_id, locale, name) VALUES (?, 'es', 'Piernas')", [id]);
    const block = await insert(
      "INSERT INTO workout_template_blocks (gym_id, workout_template_id, position, name, type, rounds, result_unit) VALUES (?, ?, 1, 'Main', 'Circuit', 5, 'reps')", [gymId, id]);
    await db.query(
      `INSERT INTO workout_template_exercises (gym_id, workout_template_block_id, position, exercise_id, base_exercise_id, sets, min_reps, max_reps, rest_seconds, tempo)
       VALUES (?, ?, 1, ?, NULL, 4, 8, 10, 60, '3010'), (?, ?, 2, NULL, ?, 2, NULL, NULL, NULL, NULL)`,
      [gymId, block, squat, gymId, block, baseUnused]);
    const added = { ...(await fromTemplate(id)), numbered_day: 3 };
    await put({ workouts: [...editable(await read()), added] }).expect(200);
    const workout = (await read()).workouts[2];
    expect(workout).toMatchObject({ numbered_day: 3, translations: { es: 'Piernas' } });
    expect(workout.blocks[0]).toMatchObject({ name: 'Main', type: 'Circuit', rounds: 5, result_unit: 'reps' });
    expect(workout.blocks[0].exercises).toMatchObject([
      { exercise_id: squat, sets: 4, min_reps: 8, max_reps: 10, rest_seconds: 60, tempo: '3010' },
      { exercise_id: baseUnused, sets: 2 },
    ]);
  });

  it('refuses a template of another gym, a System one, an inactive one and a deleted one', async () => {
    const deleted = await template(gymId, 'Deleted');
    await db.query('UPDATE workout_templates SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [deleted]);
    for (const id of [await template(otherGymId, 'Theirs'), systemTemplate, await template(gymId, 'Off', 'inactive'), deleted]) {
      const res = await put({ name: 'No', workouts: [...editable(await read()), { workout_template_id: id, name: 'X', blocks: [] }] });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('workout_not_assignable');
    }
    const after = await read();
    expect(after.name).toBe('Strength');
    expect(outline(after)).toEqual(START());
  });
});

describe('an edit session of an active plan (#4731)', () => {
  it('publishes a removal made in the version Draft instead of taking it for a metadata edit', async () => {
    await db.query("UPDATE member_training_plans SET status = 'active', start_date = CURRENT_DATE - INTERVAL 10 DAY WHERE id = ?", [planId]);
    const draft = (await auth(request.post(`${url()}/edit-draft`)).expect(201)).body;
    const [push] = editable(await read(draft.id));
    await put({ name: 'Strength', workouts: [push] }, draft.id).expect(200);
    expect(outline(await read())).toEqual(START());

    const activated = await auth(request.post(`${url(draft.id)}/activate`)).send({ confirm: true });
    expect(activated.status).toBe(200);
    expect(activated.body.updated_in_place).toBeFalsy();
    expect(outline(await read(draft.id)).map((w: any) => w[0])).toEqual(['Push']);
    await db.query("UPDATE member_training_plans SET status = 'completed' WHERE member_id = ?", [memberId]);
  });

  it('still discards the Draft when nothing was saved, although the plan has a removed workout', async () => {
    await db.query("UPDATE member_training_plans SET status = 'active', start_date = CURRENT_DATE - INTERVAL 10 DAY WHERE id = ?", [planId]);
    const draft = (await auth(request.post(`${url()}/edit-draft`)).expect(201)).body;
    const res = await auth(request.post(`${url(draft.id)}/discard-draft`)).expect(200);
    expect(res.body).toEqual({ discarded: true });
  });

  it('says whether Edit made the Draft or resumed one, so Cancel keeps one that was already there', async () => {
    await db.query("UPDATE member_training_plans SET status = 'completed' WHERE id = ?", [planId]);
    expect((await auth(request.post(`${url()}/edit-draft`)).expect(201)).body.draft_created).toBe(true);
    expect((await auth(request.post(`${url()}/edit-draft`)).expect(200)).body.draft_created).toBe(false);
  });
});
