// #3604 stage 5 — the Members App reads an assigned Workout in the member's
// language: `GET /me/training-plans` reports each Workout's name and
// description already localized for `x-locale` (a read-only consumer takes the
// localized value under the field's own name, #967), falling back to the base
// value where a language has no translation. The staff `GET …/locales` route
// lists the languages the Admin's globe editor offers.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let staffGymId: string;
let memberId: number;

const asMember = (path: string, locale?: string) => {
  const req = request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
  return locale ? req.set('x-locale', locale) : req;
};

beforeAll(async () => {
  gymId = await createTestGym('Me Workout Translations Gym');
  await createTestMembership(gymId, 'member');
  await db.query(
    `INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, 'Translated Member', ?, ?)
     ON DUPLICATE KEY UPDATE gym_id = VALUES(gym_id), email = VALUES(email)`,
    [gymId, `me-wk-tr-${Date.now()}@test.com`, TEST_USER_ID],
  );
  const { rows } = await db.query<{ id: number }>('SELECT id FROM members WHERE clerk_user_id = ?', [TEST_USER_ID]);
  memberId = rows[0].id;

  const { insertId: planId } = await db.query(
    `INSERT INTO training_plans (gym_id, member_id, name, status, start_date)
     VALUES (?, ?, 'Translated Plan', 'active', CURRENT_DATE)`,
    [gymId, memberId],
  );
  await db.query(
    `INSERT INTO member_training_plans (gym_id, member_id, training_plan_id, status) VALUES (?, ?, ?, 'active')`,
    [gymId, memberId, planId],
  );
  const { insertId: translated } = await db.query(
    `INSERT INTO workouts (gym_id, training_plan_id, name, description, position) VALUES (?, ?, 'Leg Day', 'Squat focus', 1)`,
    [gymId, planId],
  );
  await db.query("INSERT INTO workout_translations (workout_id, locale, name) VALUES (?, 'es', 'Día de pierna')", [translated]);
  await db.query(
    "INSERT INTO workout_description_translations (workout_id, locale, description) VALUES (?, 'es', 'Enfoque en sentadilla')",
    [translated],
  );
  await db.query(
    `INSERT INTO workouts (gym_id, training_plan_id, name, description, position) VALUES (?, ?, 'Upper Body', NULL, 2)`,
    [gymId, planId],
  );

  staffGymId = await createTestGym('Me Workout Translations Staff Gym');
  await createTestMembership(staffGymId);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

function workoutsOf(body: any[]): any[] {
  return body.flatMap((p) => p.workouts ?? []).sort((a: any, b: any) => a.position - b.position);
}

describe('Members App Workout translations (#3604 stage 5)', () => {
  it('reports the translated name and description in the requested language', async () => {
    const res = await asMember('/me/training-plans', 'es');
    expect(res.status).toBe(200);
    const [leg, upper] = workoutsOf(res.body);
    expect(leg.name).toBe('Día de pierna');
    expect(leg.description).toBe('Enfoque en sentadilla');
    expect(leg).not.toHaveProperty('translations');
    expect(leg).not.toHaveProperty('description_translations');
    // A Workout with no Spanish translation falls back to its base values.
    expect(upper.name).toBe('Upper Body');
    expect(upper.description).toBeNull();
  });

  it('a language with no translation reads the base values', async () => {
    const res = await asMember('/me/training-plans', 'ca');
    expect(res.status).toBe(200);
    const [leg] = workoutsOf(res.body);
    expect(leg.name).toBe('Leg Day');
    expect(leg.description).toBe('Squat focus');
  });
});

describe('GET /members/:memberId/training-plans/locales (#3604 stage 5)', () => {
  it('lists the base and translatable languages for staff', async () => {
    const res = await request.get('/members/1/training-plans/locales')
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', staffGymId);
    expect(res.status).toBe(200);
    expect(typeof res.body.base_locale).toBe('string');
    expect(Array.isArray(res.body.translatable)).toBe(true);
    expect(res.body.locales).toContain(res.body.base_locale);
  });

  it('rejects an unauthenticated request', async () => {
    const res = await request.get('/members/1/training-plans/locales').set('x-gym-id', staffGymId);
    expect(res.status).toBe(401);
  });
});
