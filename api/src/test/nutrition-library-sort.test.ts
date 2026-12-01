// #3697 stage 4: the Nutrition Library lists (a gym's Foods and Cordel's Base
// Nutrition Library) and Cordel's Base Meals sort by the clicked header, on the
// server, so the order holds across filters and each value sorts by its own
// type (dates chronologically, the meal order as the default).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClerkClient } from '@clerk/backend';
import { db } from '../infra/db';
import {
  request, TEST_AUTH_HEADER, createTestGym, createTestMembership, cleanupTestGyms,
} from './helpers';

const TAG = `zz3697s4${Date.now()}`;
// Base foods reach a gym's list as System rows, so they carry their own tag.
const BASE_TAG = `zz3697s4b${Date.now()}`;
let gymId: string;
const baseFoodIds: number[] = [];
const baseMealIds: number[] = [];

const superadminUser = { publicMetadata: { platform_role: 'superadmin' }, fullName: 'Test Admin' };
const regularUser = { publicMetadata: {}, fullName: 'Test User' };

function mockUser(user: unknown) {
  const client = vi.mocked(createClerkClient).mock.results[0]?.value;
  if (client) vi.mocked(client.users.getUser).mockResolvedValue(user as any);
}

beforeEach(() => { mockUser(regularUser); });

function get(path: string) {
  return request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).expect(200);
}

const names = (items: Array<{ name: string }>) => items.map((r) => r.name);

async function insertMeal(name: string, position: number, status: string, createdAt: string, description: string) {
  const { insertId } = await db.query(
    `INSERT INTO base_meals (name, slug, description, position, status, created_at, created_by)
     VALUES (?, ?, ?, ?, ?, ?, 'Test')`,
    [`${TAG} ${name}`, `${TAG}-${name.toLowerCase()}`, description, position, status, createdAt],
  );
  baseMealIds.push(insertId);
}

beforeAll(async () => {
  gymId = await createTestGym('Nutrition Library Sort Gym');
  await createTestMembership(gymId);

  for (const name of ['Bravo', 'Alpha', 'Charlie']) {
    await db.query("INSERT INTO nutrition_library_items (gym_id, name, status) VALUES (?, ?, 'active')", [gymId, `${TAG} ${name}`]);
  }
  for (const name of ['Bravo', 'Alpha', 'Charlie']) {
    const { insertId } = await db.query(
      'INSERT INTO base_nutrition_library_items (name, slug) VALUES (?, ?)',
      [`${BASE_TAG} ${name}`, `${BASE_TAG}-${name.toLowerCase()}`],
    );
    baseFoodIds.push(insertId);
  }

  // Meal order (position): Bravo, Charlie, Alpha. Created: Charlie newest, then Alpha, then Bravo.
  await insertMeal('Bravo', 900001, 'active', '2026-01-01 10:00:00', 'c');
  await insertMeal('Charlie', 900002, 'inactive', '2026-03-01 10:00:00', 'a');
  await insertMeal('Alpha', 900003, 'active', '2026-02-01 10:00:00', 'b');
});

afterAll(async () => {
  await cleanupTestGyms();
  for (const id of baseFoodIds) await db.query('DELETE FROM base_nutrition_library_items WHERE id = ?', [id]);
  for (const id of baseMealIds) await db.query('DELETE FROM base_meals WHERE id = ?', [id]);
  await db.end();
});

describe('GET /nutrition-library sorting (#3697)', () => {
  const foods = async (query: string) =>
    names((await get(`/nutrition-library?search=${TAG}&limit=all&${query}`)).body.items);

  it('sorts by name ascending by default and descending on request', async () => {
    expect(await foods('')).toEqual([`${TAG} Alpha`, `${TAG} Bravo`, `${TAG} Charlie`]);
    expect(await foods('sort=name&order=desc')).toEqual([`${TAG} Charlie`, `${TAG} Bravo`, `${TAG} Alpha`]);
  });

  it('keeps the order across pages and ignores an unknown column', async () => {
    const first = await get(`/nutrition-library?search=${TAG}&sort=name&order=desc&limit=2&offset=0`);
    expect(names(first.body.items)).toEqual([`${TAG} Charlie`, `${TAG} Bravo`]);
    expect(first.body.total).toBe(3);
    const second = await get(`/nutrition-library?search=${TAG}&sort=name&order=desc&limit=2&offset=2`);
    expect(names(second.body.items)).toEqual([`${TAG} Alpha`]);
    expect(await foods('sort=categories')).toEqual([`${TAG} Alpha`, `${TAG} Bravo`, `${TAG} Charlie`]);
  });
});

describe('GET /platform/nutrition-library sorting (#3697)', () => {
  it('sorts the Base library by name in both directions', async () => {
    mockUser(superadminUser);
    const base = async (query: string) =>
      names((await get(`/platform/nutrition-library?search=${BASE_TAG}&limit=all&${query}`)).body.items);
    expect(await base('')).toEqual([`${BASE_TAG} Alpha`, `${BASE_TAG} Bravo`, `${BASE_TAG} Charlie`]);
    expect(await base('sort=name&order=desc')).toEqual([`${BASE_TAG} Charlie`, `${BASE_TAG} Bravo`, `${BASE_TAG} Alpha`]);
  });
});

describe('GET /platform/base-meals sorting (#3697)', () => {
  const meals = async (query: string) => {
    mockUser(superadminUser);
    return names((await get(`/platform/base-meals?search=${TAG}&${query}`)).body)
      .map((n) => n.slice(TAG.length + 1));
  };

  it('keeps the meal order by default', async () => {
    expect(await meals('')).toEqual(['Bravo', 'Charlie', 'Alpha']);
  });

  it('sorts Name, Description and Created At by their own values', async () => {
    expect(await meals('sort=name&order=asc')).toEqual(['Alpha', 'Bravo', 'Charlie']);
    expect(await meals('sort=description&order=asc')).toEqual(['Charlie', 'Alpha', 'Bravo']);
    expect(await meals('sort=created_at&order=desc')).toEqual(['Charlie', 'Alpha', 'Bravo']);
  });

  it('sorts by Status and keeps the order under the status filter', async () => {
    expect((await meals('sort=status&order=desc'))[0]).toBe('Charlie');
    expect(await meals('status=active&sort=created_at&order=asc')).toEqual(['Bravo', 'Alpha']);
  });
});
