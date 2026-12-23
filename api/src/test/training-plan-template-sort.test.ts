// #3697: the Training Plan Templates list sorts by the clicked header, on the
// server, so the order holds across pages and filters and each value sorts by
// its own type (days numerically, Created At chronologically).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  request, TEST_AUTH_HEADER, createTestGym, createTestMembership, cleanupTestGyms,
} from './helpers';

let gymId: string;
let systemTemplateId: number;
let workoutId: number;

/** A template with one workout on each of `numDays` numbered days (#4728: Days is counted from them). */
async function create(name: string, numDays: number, description: string | null = null): Promise<number> {
  const res = await request
    .post('/training-plan-templates')
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId)
    .send({ name, description, status: 'active' })
    .expect(201);
  for (let day = 1; day <= numDays; day++) {
    await request
      .post(`/training-plan-templates/${res.body.id}/workouts`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ workout_template_id: workoutId, numbered_day: day })
      .expect(201);
  }
  return res.body.id;
}

function list(query: string) {
  return request
    .get(`/training-plan-templates?${query}`)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId)
    .expect(200);
}

const names = (res: { body: { items: Array<{ name: string }> } }) => res.body.items.map((r) => r.name);

beforeAll(async () => {
  gymId = await createTestGym('TPT Sort Gym');
  await createTestMembership(gymId);
  workoutId = (await db.query("INSERT INTO workout_templates (gym_id, name) VALUES (?, 'TPT Sort Workout')", [gymId])).insertId;
  await create('Bravo', 7, 'b');
  await create('Alpha', 2, 'c');
  const charlie = await create('Charlie', 3, 'a');
  // A copy of a System template reads as Source = System.
  const sys = await db.query(
    "INSERT INTO training_plan_templates (gym_id, name, status, created_by) VALUES (NULL, 'TPT Sort System', 'active', 'System')",
  );
  systemTemplateId = sys.insertId;
  await db.query('UPDATE training_plan_templates SET cloned_from_id = ? WHERE id = ?', [systemTemplateId, charlie]);
  await db.query(
    "UPDATE training_plan_templates SET created_at = CASE name WHEN 'Alpha' THEN '2026-01-03' WHEN 'Bravo' THEN '2026-01-01' ELSE '2026-01-02' END WHERE gym_id = ?",
    [gymId],
  );
});

afterAll(async () => {
  await db.query('UPDATE training_plan_templates SET cloned_from_id = NULL WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM training_plan_templates WHERE id = ?', [systemTemplateId]);
  await cleanupTestGyms();
  await db.end();
});

describe('GET /training-plan-templates sorting (#3697)', () => {
  it('sorts by name by default', async () => {
    expect(names(await list(''))).toEqual(['Alpha', 'Bravo', 'Charlie']);
  });

  it('sorts days numerically in both directions', async () => {
    expect(names(await list('sort=days&order=asc'))).toEqual(['Alpha', 'Charlie', 'Bravo']);
    expect(names(await list('sort=days&order=desc'))).toEqual(['Bravo', 'Charlie', 'Alpha']);
  });

  it('sorts Created At chronologically and Description by its text', async () => {
    expect(names(await list('sort=created_at&order=desc'))).toEqual(['Alpha', 'Charlie', 'Bravo']);
    expect(names(await list('sort=description&order=asc'))).toEqual(['Charlie', 'Bravo', 'Alpha']);
  });

  it('sorts by the derived Source, a System copy after the Custom templates', async () => {
    // The two Custom rows tie and keep their creation (id) order.
    expect(names(await list('sort=source&order=asc'))).toEqual(['Bravo', 'Alpha', 'Charlie']);
    expect(names(await list('sort=source&order=desc'))[0]).toBe('Charlie');
  });

  it('keeps the order when a filter and pagination apply', async () => {
    const res = await list('sort=days&order=desc&name=a&limit=2&offset=0');
    expect(names(res)).toEqual(['Bravo', 'Charlie']);
    expect(res.body.total).toBe(3);
    expect(names(await list('sort=days&order=desc&name=a&limit=2&offset=2'))).toEqual(['Alpha']);
  });

  it('keeps reading the older dir parameter and ignores an unknown column', async () => {
    expect(names(await list('sort=name&dir=desc'))).toEqual(['Charlie', 'Bravo', 'Alpha']);
    expect(names(await list('sort=nope'))).toEqual(['Alpha', 'Bravo', 'Charlie']);
  });
});
