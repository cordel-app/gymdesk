// #4040: Cordel → Base Muscles — the localized name, the sortable list and the
// exercises that use a muscle (Base and gym-owned, each once).

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createBaseExercise, createTestGym, deleteBaseExercises, request } from './helpers';

const mockGetUser = vi.hoisted(() =>
  vi.fn().mockImplementation(async () => ({
    publicMetadata: { platform_role: 'superadmin' },
    fullName: 'Super Admin', firstName: 'Super', lastName: 'Admin',
  })),
);

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: { getUser: mockGetUser, getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }) },
      invitations: { createInvitation: vi.fn().mockResolvedValue({ id: 'inv' }), revokeInvitation: vi.fn().mockResolvedValue({}) },
      emailAddresses: { getEmailAddress: vi.fn().mockResolvedValue({ emailAddress: 't@example.com' }) },
    })),
  };
});

const H = { Authorization: TEST_AUTH_HEADER };
const PREFIX = 'Test Muscle T4040';
const suffix = Date.now().toString(36);

let muscleId = 0;
let muscleSlug = '';
let baseId = 0;
let unlinkedBaseId = 0;
let gymExerciseId = 0;
let gymId = 0;

beforeAll(async () => {
  const created = await request.post('/platform/muscles').set(H)
    .send({ name: `${PREFIX} Zeta`, translations: { es: `${PREFIX} Alfa ES` } });
  expect(created.status).toBe(201);
  muscleId = created.body.id;
  muscleSlug = created.body.slug;

  baseId = await createBaseExercise({ name: `T4040 Base Press ${suffix}`, slug: `t4040-base-press-${suffix}` });
  unlinkedBaseId = await createBaseExercise({ name: `T4040 Base Other ${suffix}`, slug: `t4040-base-other-${suffix}` });
  await db.query(
    `INSERT INTO base_exercise_muscles (exercise_id, muscle, muscle_id, role) VALUES (?, ?, ?, 'principal')`,
    [baseId, muscleSlug, muscleId],
  );
  // A second link of the same exercise to the same muscle (another key, other role).
  await db.query(
    `INSERT INTO base_exercise_muscles (exercise_id, muscle, muscle_id, role) VALUES (?, ?, ?, 'secondary')`,
    [baseId, `${muscleSlug}_alias`, muscleId],
  );

  gymId = await createTestGym(`T4040 Gym ${suffix}`);
  const { insertId } = await db.query(
    `INSERT INTO exercises (gym_id, name, slug, status) VALUES (?, ?, ?, 'active')`,
    [gymId, `T4040 Gym Row ${suffix}`, `t4040-gym-row-${suffix}`],
  );
  gymExerciseId = Number(insertId);
  await db.query(
    `INSERT INTO exercise_muscles (gym_id, exercise_id, muscle, muscle_id, role) VALUES (?, ?, ?, ?, 'secondary')`,
    [gymId, gymExerciseId, muscleSlug, muscleId],
  );
});

afterAll(async () => {
  await db.query('DELETE FROM base_exercise_muscles WHERE muscle_id = ?', [muscleId]);
  await db.query('DELETE FROM exercise_muscles WHERE muscle_id = ?', [muscleId]);
  await deleteBaseExercises([baseId, unlinkedBaseId]);
  await cleanupTestGyms();
  await db.query(`DELETE FROM muscles WHERE name LIKE '${PREFIX}%'`);
  await db.end();
});

describe('GET /platform/muscles (#4040)', () => {
  it('reports the name in the request locale, falling back to the base name', async () => {
    const es = await request.get(`/platform/muscles?q=${encodeURIComponent(PREFIX)}`).set(H).set('x-locale', 'es');
    expect(es.status).toBe(200);
    const row = es.body.find((m: any) => m.id === muscleId);
    expect(row.display_name).toBe(`${PREFIX} Alfa ES`);
    expect(row.name).toBe(`${PREFIX} Zeta`);

    const ca = await request.get(`/platform/muscles/${muscleId}`).set(H).set('x-locale', 'ca');
    expect(ca.body.display_name).toBe(`${PREFIX} Zeta`);
  });

  it('sorts by the displayed name and toggles the direction', async () => {
    const other = await request.post('/platform/muscles').set(H).send({ name: `${PREFIX} Mid` });
    expect(other.status).toBe(201);
    const q = `q=${encodeURIComponent(PREFIX)}`;

    const enAsc = await request.get(`/platform/muscles?${q}&sort=name&order=asc`).set(H).set('x-locale', 'en');
    expect(enAsc.body.map((m: any) => m.display_name)).toEqual([`${PREFIX} Mid`, `${PREFIX} Zeta`]);
    const enDesc = await request.get(`/platform/muscles?${q}&sort=name&order=desc`).set(H).set('x-locale', 'en');
    expect(enDesc.body.map((m: any) => m.display_name)).toEqual([`${PREFIX} Zeta`, `${PREFIX} Mid`]);

    // In Spanish the translated name ("Alfa") sorts first.
    const esAsc = await request.get(`/platform/muscles?${q}&sort=name&order=asc`).set(H).set('x-locale', 'es');
    expect(esAsc.body.map((m: any) => m.id)).toEqual([muscleId, other.body.id]);
  });

  it('sorts by created_at and reports created_by', async () => {
    const q = `q=${encodeURIComponent(PREFIX)}`;
    const res = await request.get(`/platform/muscles?${q}&sort=created_at&order=desc`).set(H);
    expect(res.status).toBe(200);
    expect(res.body.every((m: any) => typeof m.created_by === 'string' && m.created_at)).toBe(true);
    const byBy = await request.get(`/platform/muscles?${q}&sort=created_by&order=asc`).set(H);
    expect(byBy.status).toBe(200);
  });
});

describe('GET /platform/muscles/:id/exercises (#4040)', () => {
  it('requires authentication', async () => {
    const res = await request.get(`/platform/muscles/${muscleId}/exercises`);
    expect(res.status).toBe(401);
  });

  it('answers 404 for an unknown muscle', async () => {
    const res = await request.get('/platform/muscles/999999999/exercises').set(H);
    expect(res.status).toBe(404);
  });

  it('lists Base and gym exercises using the muscle, each once, with their roles', async () => {
    const res = await request.get(`/platform/muscles/${muscleId}/exercises`).set(H);
    expect(res.status).toBe(200);
    const ids = res.body.map((e: any) => e.id);
    expect(ids.sort()).toEqual([baseId, gymExerciseId].sort());

    const base = res.body.find((e: any) => e.id === baseId);
    expect(base).toMatchObject({ gym_id: null, is_primary: true, is_secondary: true });
    const gym = res.body.find((e: any) => e.id === gymExerciseId);
    expect(gym).toMatchObject({ gym_id: gymId, is_primary: false, is_secondary: true, gym_name: `T4040 Gym ${suffix}` });
    expect(gym.display_name).toBe(`T4040 Gym Row ${suffix}`);
  });

  it('changes no exercise link', async () => {
    const before = await db.query('SELECT COUNT(*) AS n FROM exercise_muscle_catalogue WHERE muscle_id = ?', [muscleId]);
    await request.get(`/platform/muscles/${muscleId}/exercises`).set(H);
    const after = await db.query('SELECT COUNT(*) AS n FROM exercise_muscle_catalogue WHERE muscle_id = ?', [muscleId]);
    expect(Number((after.rows[0] as any).n)).toBe(Number((before.rows[0] as any).n));
  });
});
