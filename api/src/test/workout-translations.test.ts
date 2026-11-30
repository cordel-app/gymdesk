// #3604 stage 4 — an assigned Workout carries its name and description in
// every language. Assigning a Training Plan Template copies each Workout
// Template's translations onto the Workout created from it; the staff plan
// tree reports `display_name` / `display_description` for `x-locale` beside
// the stored maps; the Workout write routes take `translations` /
// `description_translations` (omitted keeps, `{}` clears); and a Duplicate or
// a plan copy carries them.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let memberId: number;
let tptId: number;

function call(method: 'get' | 'post' | 'put', path: string, locale?: string, g = gymId) {
  const req = request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', g);
  return locale ? req.set('x-locale', locale) : req;
}

async function readTree(planId: number, locale?: string) {
  const res = await call('get', `/members/${memberId}/training-plans/${planId}`, locale);
  expect(res.status).toBe(200);
  return res.body;
}

beforeAll(async () => {
  gymId = await createTestGym('Workout Translations Gym');
  otherGymId = await createTestGym('Workout Translations Other Gym');
  await createTestMembership(gymId);
  await createTestMembership(otherGymId);
  const { insertId: mId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Translations Member', `wk-tr-${Date.now()}@test.com`],
  );
  memberId = mId;

  const { insertId: wtId } = await db.query(
    "INSERT INTO workout_templates (gym_id, name, description, status) VALUES (?, 'Leg Day', 'Squat focus', 'active')",
    [gymId],
  );
  await db.query(
    "INSERT INTO workout_template_translations (workout_template_id, locale, name) VALUES (?, 'es', 'Día de pierna')",
    [wtId],
  );
  await db.query(
    "INSERT INTO workout_template_description_translations (workout_template_id, locale, description) VALUES (?, 'es', 'Enfoque en sentadilla')",
    [wtId],
  );
  const { insertId: tId } = await db.query(
    "INSERT INTO training_plan_templates (gym_id, name, status) VALUES (?, 'Strength Base', 'active')",
    [gymId],
  );
  tptId = tId;
  await db.query(
    'INSERT INTO training_plan_template_workouts (training_plan_template_id, workout_template_id, position) VALUES (?, ?, 1)',
    [tptId, wtId],
  );
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('Assigned Workout translations (#3604 stage 4)', () => {
  let planId: number;
  let workoutId: number;

  it('assigning a template copies its Workout Templates\' translations onto the Workouts', async () => {
    const res = await call('post', `/members/${memberId}/member-training-plans`).send({ template_id: tptId });
    expect(res.status).toBe(201);
    planId = res.body.training_plan_id;

    const es = await readTree(planId, 'es');
    const w = es.workouts[0];
    workoutId = w.id;
    expect(w.name).toBe('Leg Day');
    expect(w.display_name).toBe('Día de pierna');
    expect(w.translations).toEqual({ es: 'Día de pierna' });
    expect(w.display_description).toBe('Enfoque en sentadilla');
    expect(w.description_translations).toEqual({ es: { description: 'Enfoque en sentadilla' } });

    // A locale with no translation falls back to the base values.
    const ca = await readTree(planId, 'ca');
    expect(ca.workouts[0].display_name).toBe('Leg Day');
    expect(ca.workouts[0].display_description).toBe('Squat focus');
  });

  it('PUT that omits the maps keeps them, a map replaces them, {} clears them, a bad locale is a 400', async () => {
    const rename = await call('put', `/members/${memberId}/training-plans/${planId}/workouts/${workoutId}`, 'es')
      .send({ name: 'Leg Day A' });
    expect(rename.status).toBe(200);
    expect(rename.body.name).toBe('Leg Day A');
    expect(rename.body.translations).toEqual({ es: 'Día de pierna' });
    expect(rename.body.display_name).toBe('Día de pierna');

    const set = await call('put', `/members/${memberId}/training-plans/${planId}/workouts/${workoutId}`, 'ca')
      .send({ translations: { ca: 'Dia de cama' }, description_translations: { ca: { description: 'Esquat' } } });
    expect(set.status).toBe(200);
    expect(set.body.translations).toEqual({ ca: 'Dia de cama' });
    expect(set.body.display_name).toBe('Dia de cama');
    expect(set.body.display_description).toBe('Esquat');

    const bad = await call('put', `/members/${memberId}/training-plans/${planId}/workouts/${workoutId}`)
      .send({ translations: { xx: 'Nope' } });
    expect(bad.status).toBe(400);

    const clear = await call('put', `/members/${memberId}/training-plans/${planId}/workouts/${workoutId}`)
      .send({ translations: {}, description_translations: {} });
    expect(clear.status).toBe(200);
    expect(clear.body.translations).toEqual({});
    expect(clear.body.description_translations).toEqual({});
  });

  it('POST a Workout stores its translations', async () => {
    const res = await call('post', `/members/${memberId}/training-plans/${planId}/workouts`, 'es')
      .send({ name: 'Upper', translations: { es: 'Tren superior' } });
    expect(res.status).toBe(201);
    expect(res.body.name).toBe('Upper');
    expect(res.body.display_name).toBe('Tren superior');
    expect(res.body.translations).toEqual({ es: 'Tren superior' });
    expect(res.body.description_translations).toEqual({});
  });

  it('Duplicate and a plan copy carry the translations', async () => {
    await call('put', `/members/${memberId}/training-plans/${planId}/workouts/${workoutId}`)
      .send({ translations: { es: 'Pierna' } });

    const dup = await call('post', `/members/${memberId}/training-plans/${planId}/workouts/${workoutId}/duplicate`, 'es');
    expect(dup.status).toBe(201);
    expect(dup.body.id).not.toBe(workoutId);
    expect(dup.body.translations).toEqual({ es: 'Pierna' });

    const copy = await call('post', `/members/${memberId}/training-plans/${planId}/duplicate`);
    expect(copy.status).toBe(201);
    const tree = await readTree(copy.body.id, 'es');
    const copied = tree.workouts.find((w: any) => w.name === 'Leg Day A');
    expect(copied).toBeTruthy();
    expect(copied.id).not.toBe(workoutId);
    expect(copied.display_name).toBe('Pierna');
  });

  it('another gym cannot read or write the Workout', async () => {
    const read = await call('get', `/members/${memberId}/training-plans/${planId}`, undefined, otherGymId);
    expect(read.status).toBe(404);
    const write = await call('put', `/members/${memberId}/training-plans/${planId}/workouts/${workoutId}`, undefined, otherGymId)
      .send({ translations: { es: 'Hack' } });
    expect(write.status).toBe(404);
    const { rows } = await db.query("SELECT name FROM workout_translations WHERE workout_id = ? AND locale = 'es'", [workoutId]);
    expect(rows[0].name).toBe('Pierna');
  });

  it('rejects an unauthenticated request', async () => {
    const res = await request.get(`/members/${memberId}/training-plans/${planId}`).set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });
});
