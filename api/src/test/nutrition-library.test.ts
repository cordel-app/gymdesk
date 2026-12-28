// Tests for nutrition-library.ts router

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request,
  syncLegacySystemFoodsToBase,
} from './helpers';

let gymId: string;
let accountantGymId: string;
let otherGymId: string;
let libraryItemId: number;
let mainDishId: number;
let sideId: number;
let sauceId: number;

async function getCategoryId(slug: string): Promise<number> {
  const { rows } = await db.query<{ id: number }>('SELECT id FROM nutrition_library_categories WHERE slug = ?', [slug]);
  return rows[0]?.id;
}

beforeAll(async () => {
  gymId = await createTestGym('NL Test Gym');
  await createTestMembership(gymId, 'admin');

  accountantGymId = await createTestGym('NL Accountant Gym');
  await createTestMembership(accountantGymId, 'accountant');

  // Same TEST_USER_ID as an admin of a second gym — lets the tenant-isolation
  // test pass the auth/module-access middleware and reach the router's own
  // gym_id ownership check.
  otherGymId = await createTestGym('NL Other Gym');
  await createTestMembership(otherGymId, 'admin');

  mainDishId = await getCategoryId('main_dish');
  sideId = await getCategoryId('side');
  sauceId = await getCategoryId('sauce');

  // Insert a global (system) library item — gym_id IS NULL — cleaned up manually below
  // since cleanupTestGyms only deletes rows scoped to the created test gyms.
  const { insertId } = await db.query(
    "INSERT INTO nutrition_library_items (gym_id, name, status) VALUES (NULL, 'NL Test Chicken', 'active')",
    [],
  );
  libraryItemId = insertId;
  await db.query('INSERT INTO nutrition_library_item_categories (item_id, category_id) VALUES (?, ?)', [libraryItemId, mainDishId]);
  await syncLegacySystemFoodsToBase();
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.query('DELETE FROM nutrition_library_items WHERE id = ?', [libraryItemId]);
  await db.end();
});

// ---------------------------------------------------------------------------
// Auth guard
// ---------------------------------------------------------------------------

describe('GET /nutrition-library — auth guard', () => {
  it('returns 401 without auth', async () => {
    const res = await request.get('/nutrition-library');
    expect(res.status).toBe(401);
  });
});

// ---------------------------------------------------------------------------
// Module access guard
// ---------------------------------------------------------------------------

describe('GET /nutrition-library — module access', () => {
  it('returns 403 for accountant role (NONE permission on NUTRITION)', async () => {
    const res = await request
      .get('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', accountantGymId);
    expect(res.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
// Categories / nutritional qualities catalogues
// ---------------------------------------------------------------------------

describe('GET /nutrition-library/categories', () => {
  it('returns the global category catalogue', async () => {
    const res = await request
      .get('/nutrition-library/categories')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.some((c: any) => c.slug === 'main_dish')).toBe(true);
    expect(res.body.some((c: any) => c.slug === 'side')).toBe(true);
  });
});

describe('GET /nutrition-library/nutritional-qualities', () => {
  it('includes fat and fiber alongside protein and carbohydrate', async () => {
    const res = await request
      .get('/nutrition-library/nutritional-qualities')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const slugs = res.body.map((q: any) => q.slug);
    expect(slugs).toEqual(expect.arrayContaining(['protein', 'carbohydrate', 'fat', 'fiber']));
  });
});

// ---------------------------------------------------------------------------
// Happy path — list, search, filter, pagination
// ---------------------------------------------------------------------------

describe('GET /nutrition-library — happy path', () => {
  it('returns paginated items including system (gym_id null) items, with categories', async () => {
    const res = await request
      .get('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.items)).toBe(true);
    expect(typeof res.body.total).toBe('number');
    const item = res.body.items.find((i: any) => i.id === libraryItemId);
    expect(item).toBeDefined();
    expect(item.name).toBe('NL Test Chicken');
    expect(item.categories.map((c: any) => c.slug)).toEqual(['main_dish']);
    expect(item.gym_id).toBeNull();
  });

  it('filters by ?category_id= and returns only items with that category', async () => {
    const res = await request
      .get(`/nutrition-library?category_id=${mainDishId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    for (const item of res.body.items) {
      expect(item.categories.some((c: any) => c.id === mainDishId)).toBe(true);
    }
    const item = res.body.items.find((i: any) => i.id === libraryItemId);
    expect(item).toBeDefined();
  });

  it('filters by ?search= (case-insensitive partial match)', async () => {
    const res = await request
      .get('/nutrition-library?search=test chicken')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const item = res.body.items.find((i: any) => i.id === libraryItemId);
    expect(item).toBeDefined();
  });

  it('returns 400 for an invalid ?category_id value', async () => {
    const res = await request
      .get('/nutrition-library?category_id=not-a-number')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// Create / Edit — gym-owned items only
// ---------------------------------------------------------------------------

describe('POST /nutrition-library — gym-owned items', () => {
  it('returns 401 without auth', async () => {
    const res = await request.post('/nutrition-library').send({ name: 'X', category_ids: [mainDishId] });
    expect(res.status).toBe(401);
  });

  it('returns 403 for accountant role (no NUTRITION access at all)', async () => {
    const res = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', accountantGymId)
      .send({ name: 'Accountant Item', category_ids: [mainDishId] });
    expect(res.status).toBe(403);
  });

  it('creates a gym-owned item with a single category and returns 201', async () => {
    const res = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: `Gym Item ${Date.now()}`, category_ids: [sideId] });
    expect(res.status).toBe(201);
    expect(res.body.categories.map((c: any) => c.id)).toEqual([sideId]);
    expect(res.body.gym_id).toBe(gymId);
    expect(res.body.image_url).toBeNull();
  });

  it('creates a gym-owned item with multiple categories (e.g. peas: main dish + side)', async () => {
    const res = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: `Peas ${Date.now()}`, category_ids: [mainDishId, sideId] });
    expect(res.status).toBe(201);
    const ids = res.body.categories.map((c: any) => c.id).sort();
    expect(ids).toEqual([mainDishId, sideId].sort());
  });

  it('creates an item without the image_url the request names: only the image route sets one', async () => {
    const res = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: `Gym Item With Image ${Date.now()}`, category_ids: [sideId], image_url: 'https://r2.example/img.png' });
    expect(res.status).toBe(201);
    expect(res.body.image_url).toBeNull();
  });

  it('creates a gym-owned item with nutritional qualities and returns them', async () => {
    const { rows } = await db.query<{ id: number }>("SELECT id FROM nutritional_qualities WHERE slug IN ('fat', 'fiber')");
    const qualityIds = rows.map((r) => r.id);
    const res = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: `High Fiber Item ${Date.now()}`, category_ids: [sideId], quality_ids: qualityIds });
    expect(res.status).toBe(201);
    expect(res.body.qualities.map((q: any) => q.id).sort()).toEqual(qualityIds.sort());
  });

  it('returns 400 when creating without a name', async () => {
    const res = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ category_ids: [mainDishId] });
    expect(res.status).toBe(400);
  });

  it('returns 400 when creating without any category', async () => {
    const res = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: `No Category ${Date.now()}`, category_ids: [] });
    expect(res.status).toBe(400);
  });

  it('returns 400 when creating with an invalid category id', async () => {
    const res = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: `Bad Category ${Date.now()}`, category_ids: [999999] });
    expect(res.status).toBe(400);
  });

  it('returns 409 when creating an item with a name that already exists for this gym', async () => {
    const name = `Duplicate Name ${Date.now()}`;
    const first = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name, category_ids: [mainDishId] });
    expect(first.status).toBe(201);

    const second = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name, category_ids: [sideId] });
    expect(second.status).toBe(409);
  });
});

describe('PUT /nutrition-library/:id — gym-owned items only', () => {
  let ownItemId: number;
  const suffix = `${Date.now()}-edit`;

  beforeAll(async () => {
    const res = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: `Editable Item ${suffix}`, category_ids: [sauceId] });
    expect(res.status).toBe(201);
    ownItemId = res.body.id;
  });

  it('returns 403 when trying to edit a system (gym_id null) item', async () => {
    const res = await request
      .put(`/nutrition-library/${libraryItemId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Hacked Name' });
    expect(res.status).toBe(403);
  });

  it('returns 404 when trying to edit another gym\'s item (tenant isolation)', async () => {
    const res = await request
      .put(`/nutrition-library/${ownItemId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', otherGymId)
      .send({ name: 'Cross Tenant Update' });
    expect(res.status).toBe(404);
  });

  it('edits own gym item and returns 200', async () => {
    const res = await request
      .put(`/nutrition-library/${ownItemId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: `Editable Item Updated ${suffix}` });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe(`Editable Item Updated ${suffix}`);
  });

  it('replaces categories on own gym item, adding a second category', async () => {
    const res = await request
      .put(`/nutrition-library/${ownItemId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ category_ids: [sauceId, mainDishId] });
    expect(res.status).toBe(200);
    expect(res.body.categories.map((c: any) => c.id).sort()).toEqual([sauceId, mainDishId].sort());
  });

  it('returns 400 when replacing categories with an empty array', async () => {
    const res = await request
      .put(`/nutrition-library/${ownItemId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ category_ids: [] });
    expect(res.status).toBe(400);
  });

  it('keeps the stored image whatever address the request names', async () => {
    await db.query("UPDATE nutrition_library_items SET image_url = 'https://r2.example/stored.webp' WHERE id = ?", [ownItemId]);
    const res = await request
      .put(`/nutrition-library/${ownItemId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ image_url: 'https://elsewhere.example/other.png' });
    expect(res.status).toBe(200);
    expect(res.body.image_url).toBe('https://r2.example/stored.webp');
  });

  it('clears image_url when explicitly set to null', async () => {
    const res = await request
      .put(`/nutrition-library/${ownItemId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ image_url: null });
    expect(res.status).toBe(200);
    expect(res.body.image_url).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Translated names for gym staff (#643)
// ---------------------------------------------------------------------------

describe('translated names', () => {
  let gymItemId: number;

  beforeAll(async () => {
    // Cascades away with the system item in afterAll.
    await db.query(
      `INSERT INTO nutrition_library_item_translations (item_id, locale, name)
       VALUES (?, 'es', 'NL Pollo de Prueba'), (?, 'ca', 'NL Pollastre de Prova')
       ON DUPLICATE KEY UPDATE name = VALUES(name)`,
      [libraryItemId, libraryItemId],
    );
    await syncLegacySystemFoodsToBase();

    const res = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: `NL Gym Food ${Date.now()}`, category_ids: [sideId] });
    gymItemId = res.body.id;
  });

  it('shows a system item in the staff member’s locale, keeping name as the base value', async () => {
    const res = await request
      .get('/nutrition-library?search=NL Pollo de Prueba')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .set('x-locale', 'es');
    expect(res.status).toBe(200);
    const item = res.body.items.find((i: any) => i.id === libraryItemId);
    expect(item.display_name).toBe('NL Pollo de Prueba');
    expect(item.name).toBe('NL Test Chicken');
    expect(item.translations.ca).toBe('NL Pollastre de Prova');
  });

  it('finds an item by its name in any locale, not only the displayed one (#1674)', async () => {
    const res = await request
      .get('/nutrition-library?search=NL Pollastre de Prova')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .set('x-locale', 'es');
    expect(res.status).toBe(200);
    const item = res.body.items.find((i: any) => i.id === libraryItemId);
    expect(item).toBeTruthy();
    expect(item.display_name).toBe('NL Pollo de Prueba');
  });

  it('shows a gym-owned item with no translations under its entered name in every locale', async () => {
    const res = await request
      .get('/nutrition-library?limit=200')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .set('x-locale', 'ca');
    const item = res.body.items.find((i: any) => i.id === gymItemId);
    expect(item.display_name).toBe(item.name);
    expect(item.translations).toEqual({});
  });

  // #4012: a gym's own food's name is translatable, as a Base food's is.
  it('stores, shows and searches the name translations of a gym-owned item', async () => {
    const base = `NL Gym Rice ${Date.now()}`;
    const created = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .set('x-locale', 'ca')
      .send({ name: base, category_ids: [sideId], translations: { es: `${base} ES`, ca: `${base} CA` } });
    expect(created.status).toBe(201);
    expect(created.body.name).toBe(base);
    expect(created.body.display_name).toBe(`${base} CA`);
    expect(created.body.translations).toEqual({ es: `${base} ES`, ca: `${base} CA` });

    const list = await request
      .get(`/nutrition-library?search=${encodeURIComponent(`${base} ES`)}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .set('x-locale', 'es');
    const row = list.body.items.find((i: any) => i.id === created.body.id);
    expect(row.display_name).toBe(`${base} ES`);
  });

  it('keeps a gym item\'s name translations when an update omits them, and clears them on {}', async () => {
    const base = `NL Gym Oats ${Date.now()}`;
    const created = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: base, category_ids: [sideId], translations: { es: 'Avena NL' } });
    const id = created.body.id;

    const kept = await request
      .put(`/nutrition-library/${id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: base, category_ids: [mainDishId] });
    expect(kept.status).toBe(200);
    expect(kept.body.translations).toEqual({ es: 'Avena NL' });

    const replaced = await request
      .put(`/nutrition-library/${id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ translations: { ca: 'Civada NL' } });
    expect(replaced.status).toBe(200);
    expect(replaced.body.translations).toEqual({ ca: 'Civada NL' });

    const cleared = await request
      .put(`/nutrition-library/${id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ translations: {} });
    expect(cleared.status).toBe(200);
    expect(cleared.body.translations).toEqual({});
  });

  it('refuses a gym item\'s name translations for an unsupported or the base locale', async () => {
    for (const translations of [{ xx: 'Nope' }, { en: 'Base' }]) {
      const res = await request
        .post('/nutrition-library')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: `NL Bad Tr ${Date.now()}`, category_ids: [sideId], translations });
      expect(res.status).toBe(400);
    }
  });

  it('a gym item created while browsing in Catalan stores the name it was given', async () => {
    const name = `NL Catalan Create ${Date.now()}`;
    const res = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .set('x-locale', 'ca')
      .send({ name, category_ids: [sideId] });
    expect(res.status).toBe(201);
    expect(res.body.name).toBe(name);
    expect(res.body.display_name).toBe(name);
  });
});

// ---------------------------------------------------------------------------
// #644 — the nutritional-quality classification seeded by migration 167.
// The acceptance criterion is that the review is persisted, so assert against
// the migrated database rather than only against the migration's own table.
// ---------------------------------------------------------------------------

describe('nutritional qualities of the system library (#644)', () => {
  async function qualitiesOf(name: string): Promise<string[]> {
    const { rows } = await db.query<{ slug: string }>(
      `SELECT nq.slug
       FROM base_nutrition_library_items nli
       JOIN base_nutrition_library_item_qualities nliq ON nliq.item_id = nli.id
       JOIN nutritional_qualities nq ON nq.id = nliq.quality_id
       WHERE nli.deleted_at IS NULL AND nli.name = ?
       ORDER BY nq.slug`,
      [name],
    );
    return rows.map((r) => r.slug);
  }

  it('assigns fat and fiber, which had no assignments at all before this ticket', async () => {
    const { rows } = await db.query<{ slug: string; total: number }>(
      `SELECT nq.slug, COUNT(*) AS total
       FROM nutritional_qualities nq
       JOIN nutrition_library_item_qualities nliq ON nliq.quality_id = nq.id
       WHERE nq.slug IN ('fat', 'fiber')
       GROUP BY nq.slug`,
    );
    const bySlug = Object.fromEntries(rows.map((r) => [r.slug, Number(r.total)]));
    expect(bySlug.fat).toBeGreaterThan(0);
    expect(bySlug.fiber).toBeGreaterThan(0);
  });

  it('classifies a food by every macronutrient it is a source of', async () => {
    expect(await qualitiesOf('Nuts')).toEqual(['fat', 'fiber', 'protein']);
    expect(await qualitiesOf('Salmon')).toEqual(['fat', 'protein']);
    expect(await qualitiesOf('Brown Rice')).toEqual(['carbohydrate', 'fiber']);
  });

  it('keeps the assignments migration 127 already made', async () => {
    expect(await qualitiesOf('Chicken')).toContain('protein');
    expect(await qualitiesOf('Sugar')).toContain('carbohydrate');
  });

  it('leaves trace-only foods untagged', async () => {
    for (const name of ['Water', 'Coffee', 'Tea', 'Mustard', 'Hot Sauce', 'Tomato Sauce', 'Yogurt Sauce']) {
      expect(await qualitiesOf(name), `${name} should have no qualities`).toEqual([]);
    }
  });

  it('exposes the classification through the gym-facing list endpoint', async () => {
    const res = await request
      .get(`/nutrition-library?search=${encodeURIComponent('Olive Oil')}&limit=10`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const item = res.body.items.find((i: any) => i.name === 'Olive Oil');
    expect(item).toBeTruthy();
    expect(item.qualities.map((q: any) => q.slug)).toContain('fat');
  });
});

// ---------------------------------------------------------------------------
// #799: description + the audit actor snapshot the Details modal reads
// ---------------------------------------------------------------------------

describe('description and audit snapshot (#799)', () => {
  it('round-trips a description on create, and returns it on the list row', async () => {
    const name = `Described ${Date.now()}`;
    const created = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name, description: '  Lean red meat  ', category_ids: [mainDishId] });
    expect(created.status).toBe(201);
    // Stored trimmed, so a read never has to.
    expect(created.body.description).toBe('Lean red meat');

    const list = await request
      .get(`/nutrition-library?search=${encodeURIComponent(name)}&limit=10`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(list.status).toBe(200);
    const row = list.body.items.find((i: any) => i.name === name);
    expect(row.description).toBe('Lean red meat');
  });

  it('stores a blank description as null rather than an empty string', async () => {
    const res = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: `Blank desc ${Date.now()}`, description: '   ', category_ids: [sideId] });
    expect(res.status).toBe(201);
    expect(res.body.description).toBeNull();
  });

  it('leaves the description untouched when a PUT does not mention it', async () => {
    const created = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: `Keep desc ${Date.now()}`, description: 'Keep me', category_ids: [sideId] });
    expect(created.status).toBe(201);

    const renamed = await request
      .put(`/nutrition-library/${created.body.id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: `Keep desc renamed ${Date.now()}`, category_ids: [sideId] });
    expect(renamed.status).toBe(200);
    expect(renamed.body.description).toBe('Keep me');
  });

  it('clears the description when an empty string is submitted', async () => {
    const created = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: `Clear desc ${Date.now()}`, description: 'Temporary', category_ids: [sideId] });
    expect(created.status).toBe(201);

    const cleared = await request
      .put(`/nutrition-library/${created.body.id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ description: '' });
    expect(cleared.status).toBe(200);
    expect(cleared.body.description).toBeNull();
  });

  it('rejects a description longer than the column, and a non-string one', async () => {
    const tooLong = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: `Too long ${Date.now()}`, description: 'x'.repeat(1001), category_ids: [sideId] });
    expect(tooLong.status).toBe(400);

    const notAString = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: `Not a string ${Date.now()}`, description: { nope: true }, category_ids: [sideId] });
    expect(notAString.status).toBe(400);
  });

  it('snapshots the creating actor, and the modifying one on the next edit', async () => {
    const created = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: `Actor ${Date.now()}`, category_ids: [sideId] });
    expect(created.status).toBe(201);
    // The name is snapshotted, not joined: a superadmin acting directly has no
    // gym_memberships row to point at (migration 196).
    expect(created.body.created_by).toBe('Test User');
    expect(created.body.modified_by).toBeNull();
    expect(created.body.deleted_at).toBeNull();
    expect(created.body.deleted_by).toBeNull();

    const updated = await request
      .put(`/nutrition-library/${created.body.id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ description: 'Edited' });
    expect(updated.status).toBe(200);
    expect(updated.body.created_by).toBe('Test User');
    expect(updated.body.modified_by).toBe('Test User');
    expect(updated.body.modified_at).not.toBeNull();
  });

  it('serves the audit columns for a system item too, so both libraries read the same shape', async () => {
    const res = await request
      .get(`/nutrition-library?search=${encodeURIComponent('NL Test Chicken')}&limit=10`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const row = res.body.items.find((i: any) => i.name === 'NL Test Chicken');
    expect(row).toBeTruthy();
    for (const key of ['description', 'created_by', 'modified_by', 'deleted_at', 'deleted_by']) {
      expect(row, `the list row must carry ${key}`).toHaveProperty(key);
    }
  });

  it('does not publish a system item\'s Cordel actor names to a gym', async () => {
    // A system row is administered from Cordel, so its actor is a Cordel
    // employee: the catalogue is shared, the name is not.
    await db.query(
      `UPDATE nutrition_library_items
       SET created_by = 'Cordel Staffer', modified_by = 'Cordel Staffer'
       WHERE id = ?`,
      [libraryItemId],
    );

    const res = await request
      .get(`/nutrition-library?search=${encodeURIComponent('NL Test Chicken')}&limit=10`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const row = res.body.items.find((i: any) => i.id === libraryItemId);
    expect(row.created_by).toBeNull();
    expect(row.modified_by).toBeNull();
    // The dates are not masked — they name nobody.
    expect(row.created_at).toBeTruthy();

    // A gym's own item still carries its own actor.
    const own = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: `Own actor ${Date.now()}`, category_ids: [sideId] });
    expect(own.status).toBe(201);
    expect(own.body.created_by).toBe('Test User');
  });
});

// ---------------------------------------------------------------------------
// Soft delete (#1301)
// ---------------------------------------------------------------------------

describe('DELETE /nutrition-library/:id', () => {
  async function createOwn(name: string): Promise<number> {
    const res = await request
      .post('/nutrition-library')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name, category_ids: [sideId] });
    expect(res.status).toBe(201);
    return res.body.id;
  }

  it('requires authentication', async () => {
    const res = await request.delete(`/nutrition-library/${libraryItemId}`).set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it('soft-deletes a gym item, hides it from the list and shows it under status=deleted', async () => {
    const name = `Soft del ${Date.now()}`;
    const id = await createOwn(name);

    const del = await request.delete(`/nutrition-library/${id}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(del.status).toBe(204);

    const { rows } = await db.query<{ status: string; deleted_at: string | null }>(
      'SELECT status, deleted_at FROM nutrition_library_items WHERE id = ?', [id],
    );
    expect(rows[0].status).toBe('deleted');
    expect(rows[0].deleted_at).not.toBeNull();

    const active = await request.get(`/nutrition-library?search=${encodeURIComponent(name)}&limit=all`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(active.body.items.find((i: any) => i.id === id)).toBeUndefined();

    const deleted = await request.get(`/nutrition-library?status=deleted&search=${encodeURIComponent(name)}&limit=all`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(deleted.body.items.find((i: any) => i.id === id)?.status).toBe('deleted');

    const again = await request.delete(`/nutrition-library/${id}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(again.status).toBe(409);
  });

  it('refuses a System item (403) and another gym\'s item (404)', async () => {
    const sys = await request.delete(`/nutrition-library/${libraryItemId}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(sys.status).toBe(403);

    const id = await createOwn(`Isolation ${Date.now()}`);
    const other = await request.delete(`/nutrition-library/${id}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', otherGymId);
    expect(other.status).toBe(404);
  });

  it('is forbidden for a read-only role', async () => {
    const res = await request.delete(`/nutrition-library/${libraryItemId}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', accountantGymId);
    expect(res.status).toBe(403);
  });
});
