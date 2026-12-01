// #3697 stage 5: the Exercise lists (a gym's own and Cordel's Base one) sort by
// the clicked header, on the server, so the order holds across filters and
// each value sorts by its own type — Created At chronologically, Name by the
// localized name shown, Description by the text the row shows (the Short
// Description, else the long one).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClerkClient } from '@clerk/backend';
import { db } from '../infra/db';
import {
  request, TEST_AUTH_HEADER, createTestGym, createTestMembership, cleanupTestGyms,
  createBaseExercise, deleteBaseExercises,
} from './helpers';

const BASE_PREFIX = `Zz3697ex${Date.now()} `;
let gymId: string;
const gymExerciseIds: number[] = [];
const baseIds: number[] = [];

const superadminUser = { publicMetadata: { platform_role: 'superadmin' }, fullName: 'Test Admin' };
const regularUser = { publicMetadata: {}, fullName: 'Test User' };

function mockUser(user: unknown) {
  const client = vi.mocked(createClerkClient).mock.results[0]?.value;
  if (client) vi.mocked(client.users.getUser).mockResolvedValue(user as any);
}

beforeEach(() => { mockUser(regularUser); });

async function insertExercise(fields: {
  name: string; createdAt: string; createdBy: string; status?: string;
  shortDescription?: string | null; description?: string | null; baseExerciseId?: number | null;
}): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO exercises (gym_id, name, short_description, description, status, created_at, created_by, base_exercise_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [gymId, fields.name, fields.shortDescription ?? null, fields.description ?? null,
     fields.status ?? 'active', fields.createdAt, fields.createdBy, fields.baseExerciseId ?? null],
  );
  gymExerciseIds.push(Number(insertId));
  return Number(insertId);
}

function list(path: string, locale?: string) {
  const req = request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
  return (locale ? req.set('x-locale', locale) : req).expect(200);
}

const names = (res: { body: Array<{ name: string }> }) => res.body.map((r) => r.name);
const gymList = (query: string, locale?: string) => list(`/exercises?${query}`, locale);

beforeAll(async () => {
  gymId = await createTestGym('Exercise Sort Gym');
  await createTestMembership(gymId);

  const system = await createBaseExercise({ name: `${BASE_PREFIX}System`, created_at: '2026-01-01' });
  baseIds.push(system);
  baseIds.push(await createBaseExercise({ name: `${BASE_PREFIX}B`, created_at: '2026-02-02', short_description: 'a' }));
  baseIds.push(await createBaseExercise({ name: `${BASE_PREFIX}A`, created_at: '2026-02-01', short_description: 'b' }));

  // Created At: Bravo, Charlie, Alpha. Description shown: Charlie 'a',
  // Bravo 'b', Alpha 'c' (its long description, it has no short one).
  await insertExercise({ name: 'Bravo', createdAt: '2026-01-01', createdBy: 'Zed', shortDescription: 'b' });
  const alpha = await insertExercise({
    name: 'Alpha', createdAt: '2026-01-03', createdBy: 'Amy', status: 'inactive', description: 'c',
  });
  await insertExercise({
    name: 'Charlie', createdAt: '2026-01-02', createdBy: 'Mia', shortDescription: 'a', baseExerciseId: system,
  });
  // Alpha reads "Zulu" in Catalan, so a Catalan list puts it last.
  await db.query("INSERT INTO exercise_translations (exercise_id, locale, name) VALUES (?, 'ca', 'Zulu')", [alpha]);
});

afterAll(async () => {
  if (gymExerciseIds.length) {
    const marks = gymExerciseIds.map(() => '?').join(',');
    await db.query(`DELETE FROM exercise_translations WHERE exercise_id IN (${marks})`, gymExerciseIds);
    await db.query(`DELETE FROM exercises WHERE id IN (${marks})`, gymExerciseIds);
  }
  await deleteBaseExercises(baseIds);
  await cleanupTestGyms();
  await db.end();
});

describe('GET /exercises sorting (#3697)', () => {
  it('sorts by name by default', async () => {
    expect(names(await gymList(''))).toEqual(['Alpha', 'Bravo', 'Charlie']);
  });

  it('sorts Created At chronologically, in both directions', async () => {
    expect(names(await gymList('sort=created_at&order=asc'))).toEqual(['Bravo', 'Charlie', 'Alpha']);
    expect(names(await gymList('sort=created_at&order=desc'))).toEqual(['Alpha', 'Charlie', 'Bravo']);
  });

  it('sorts Description by the text the row shows, the long one where there is no short one', async () => {
    expect(names(await gymList('sort=description&order=asc'))).toEqual(['Charlie', 'Bravo', 'Alpha']);
  });

  it('sorts Created By and Status by their values', async () => {
    expect(names(await gymList('sort=created_by&order=asc'))).toEqual(['Alpha', 'Charlie', 'Bravo']);
    expect(names(await gymList('sort=status&order=desc'))[0]).toBe('Alpha');
  });

  it('sorts Name by the localized name the row shows', async () => {
    expect(names(await gymList('sort=name&order=asc', 'ca'))).toEqual(['Bravo', 'Charlie', 'Alpha']);
  });

  it('sorts by the derived Source, a System copy after the Custom exercises', async () => {
    expect(names(await gymList('sort=source&order=asc'))).toEqual(['Bravo', 'Alpha', 'Charlie']);
    expect(names(await gymList('sort=source&order=desc'))[0]).toBe('Charlie');
  });

  it('keeps the order when a filter applies', async () => {
    expect(names(await gymList('status=active&sort=created_at&order=desc'))).toEqual(['Charlie', 'Bravo']);
  });

  it('keeps reading the older dir parameter and ignores an unknown column', async () => {
    expect(names(await gymList('sort=name&dir=desc'))).toEqual(['Charlie', 'Bravo', 'Alpha']);
    expect(names(await gymList('sort=nope'))).toEqual(['Alpha', 'Bravo', 'Charlie']);
  });
});

describe('GET /platform/exercises sorting (#3697)', () => {
  it('sorts the Base list by name by default and by Created At or Description on request', async () => {
    mockUser(superadminUser);
    const q = `q=${encodeURIComponent(BASE_PREFIX.trim())}`;
    expect(names(await list(`/platform/exercises?${q}`)))
      .toEqual([`${BASE_PREFIX}A`, `${BASE_PREFIX}B`, `${BASE_PREFIX}System`]);
    expect(names(await list(`/platform/exercises?${q}&sort=created_at&order=desc`)))
      .toEqual([`${BASE_PREFIX}B`, `${BASE_PREFIX}A`, `${BASE_PREFIX}System`]);
    expect(names(await list(`/platform/exercises?${q}&sort=description&order=asc`)))
      .toEqual([`${BASE_PREFIX}System`, `${BASE_PREFIX}B`, `${BASE_PREFIX}A`]);
  });

  it('offers no Source sort on the Base list', async () => {
    mockUser(superadminUser);
    const q = `q=${encodeURIComponent(BASE_PREFIX.trim())}`;
    expect(names(await list(`/platform/exercises?${q}&sort=source&order=desc`)))
      .toEqual([`${BASE_PREFIX}System`, `${BASE_PREFIX}B`, `${BASE_PREFIX}A`]);
  });
});
