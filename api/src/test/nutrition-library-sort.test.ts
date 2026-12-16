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
// #4490: every column sorts. Its rows carry their own tag so #3697's name-order
// assertions above keep their three rows.
const TAG_4490 = `zz4490${Date.now()}`;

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

  // #4490 — gym foods. First category: Alpha → second, Bravo and Charlie → first.
  // First quality: Bravo none, Charlie → first, Alpha → second. Created: Bravo,
  // Alpha, Charlie. Created By: Bravo 'Ann', Charlie 'Mia', Alpha 'Zed'.
  const { rows: cats } = await db.query<{ id: number }>('SELECT id FROM nutrition_library_categories ORDER BY id LIMIT 3');
  const { rows: quals } = await db.query<{ id: number }>('SELECT id FROM nutritional_qualities ORDER BY id LIMIT 2');
  const gymFoods: Array<[string, string, string, number[], number[]]> = [
    ['Bravo', '2026-01-01 10:00:00', 'Ann', [cats[0].id], []],
    ['Alpha', '2026-02-01 10:00:00', 'Zed', [cats[1].id], [quals[1].id]],
    ['Charlie', '2026-03-01 10:00:00', 'Mia', [cats[0].id, cats[1].id], [quals[0].id, quals[1].id]],
  ];
  for (const [name, createdAt, createdBy, catIds, qualIds] of gymFoods) {
    const { insertId } = await db.query(
      "INSERT INTO nutrition_library_items (gym_id, name, status, created_at, created_by) VALUES (?, ?, 'active', ?, ?)",
      [gymId, `${TAG_4490} ${name}`, createdAt, createdBy],
    );
    for (const c of catIds) await db.query('INSERT INTO nutrition_library_item_categories (item_id, category_id) VALUES (?, ?)', [insertId, c]);
    for (const q of qualIds) await db.query('INSERT INTO nutrition_library_item_qualities (item_id, quality_id) VALUES (?, ?)', [insertId, q]);
  }
  // A Base food listed to the gym as a System row: its platform actor is masked.
  // Its id is reserved from the gym table's sequence, as the Base create route
  // does, so it can never share an id (and junction rows) with a gym food.
  const { insertId: systemId } = await db.query(
    "INSERT INTO nutrition_library_items (gym_id, name, status, created_by) VALUES (NULL, CONCAT('__reserved_id_', UUID()), 'deleted', 'System')",
  );
  await db.query('DELETE FROM nutrition_library_items WHERE id = ?', [systemId]);
  await db.query(
    "INSERT INTO base_nutrition_library_items (id, name, slug, created_at, created_by) VALUES (?, ?, ?, '2025-06-01 10:00:00', 'Aaron Platform')",
    [systemId, `${TAG_4490} Delta`, `${TAG_4490}-delta`],
  );
  baseFoodIds.push(systemId);
  await db.query('INSERT INTO base_nutrition_library_item_categories (item_id, category_id) VALUES (?, ?)', [systemId, cats[2].id]);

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
    expect(await foods('sort=bogus')).toEqual([`${TAG} Alpha`, `${TAG} Bravo`, `${TAG} Charlie`]);
  });
});

describe('GET /nutrition-library sorts every column (#4490)', () => {
  const foods = async (query: string) =>
    names((await get(`/nutrition-library?search=${TAG_4490}&limit=all&${query}`)).body.items)
      .map((n) => n.slice(TAG_4490.length + 1));

  it('sorts by the first category and the first quality, in catalogue order', async () => {
    expect(await foods('sort=categories&order=asc')).toEqual(['Bravo', 'Charlie', 'Alpha', 'Delta']);
    expect(await foods('sort=categories&order=desc')).toEqual(['Delta', 'Alpha', 'Charlie', 'Bravo']);
    // A food with no quality sorts first ascending.
    expect((await foods('sort=qualities&order=asc')).slice(0, 2).sort()).toEqual(['Bravo', 'Delta']);
    expect((await foods('sort=qualities&order=asc')).slice(2)).toEqual(['Charlie', 'Alpha']);
  });

  it('sorts by Created At chronologically and by Created By', async () => {
    expect(await foods('sort=created_at&order=asc')).toEqual(['Delta', 'Bravo', 'Alpha', 'Charlie']);
    expect(await foods('sort=created_at&order=desc')).toEqual(['Charlie', 'Alpha', 'Bravo', 'Delta']);
    // The System food's creator is masked to the gym (NULL), so it sorts as an
    // empty value rather than by the platform actor's name.
    expect(await foods('sort=created_by&order=asc')).toEqual(['Delta', 'Bravo', 'Charlie', 'Alpha']);
    const items = (await get(`/nutrition-library?search=${TAG_4490}&limit=all&sort=created_by`)).body.items;
    expect(items[0].created_by).toBeNull();
  });

  it('sorts by Status', async () => {
    // Every listed food is active; the column still sorts, falling back to the id.
    expect(await foods('sort=status&order=asc')).toHaveLength(4);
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

  it('sorts the Base library by every column (#4490)', async () => {
    mockUser(superadminUser);
    const base = async (query: string) =>
      names((await get(`/platform/nutrition-library?search=${TAG_4490}&limit=all&${query}`)).body.items);
    expect(await base('sort=created_at&order=asc')).toEqual([`${TAG_4490} Delta`]);
    const items = (await get(`/platform/nutrition-library?search=${TAG_4490}&limit=all&sort=created_by`)).body.items;
    // Cordel sees its own actor.
    expect(items[0].created_by).toBe('Aaron Platform');
    for (const key of ['categories', 'qualities', 'status']) {
      expect(await base(`sort=${key}&order=desc`)).toEqual([`${TAG_4490} Delta`]);
    }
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
