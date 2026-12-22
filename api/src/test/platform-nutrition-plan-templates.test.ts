// Tests for platform-nutrition-plan-templates.ts router — the Base Nutrition
// Plan Templates administered from Cordel.

import { afterAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, request, syncLegacySystemFoodsToBase, baseMealId } from './helpers';

// Override the default @clerk/backend mock: make test-user-id a superadmin.
const mockGetUser = vi.hoisted(() =>
  vi.fn().mockImplementation(async () => ({
    publicMetadata: { platform_role: 'superadmin' },
    fullName: 'Super Admin',
    firstName: 'Super',
    lastName: 'Admin',
  })),
);

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: mockGetUser,
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
      invitations: {
        createInvitation: vi.fn().mockResolvedValue({ id: 'inv-test-id' }),
        revokeInvitation: vi.fn().mockResolvedValue({}),
      },
      emailAddresses: {
        getEmailAddress: vi.fn().mockResolvedValue({ emailAddress: 'test@example.com' }),
      },
    })),
  };
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

// ---------------------------------------------------------------------------
// Food Type options (#812)
// ---------------------------------------------------------------------------

describe('GET /platform/nutrition-plan-templates/component-types', () => {
  it('returns the seven types a template meal item accepts', async () => {
    const res = await request
      .get('/platform/nutrition-plan-templates/component-types')
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);
    expect(res.body.component_types).toEqual([
      'main_dish', 'side', 'sauce', 'drink', 'dessert', 'other', 'additional',
    ]);
  });

  it('requires auth', async () => {
    const res = await request.get('/platform/nutrition-plan-templates/component-types');
    expect(res.status).toBe(401);
  });

  it('requires superadmin', async () => {
    mockGetUser.mockResolvedValueOnce({
      publicMetadata: {},
      fullName: 'Regular User',
      firstName: 'Regular',
      lastName: 'User',
    });
    const res = await request
      .get('/platform/nutrition-plan-templates/component-types')
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(403);
  });

  it('is not shadowed by GET /:id — `component-types` is not read as an id', async () => {
    // Registered before `/:id`; if that order is ever lost this returns the
    // 400/404 of an id lookup instead of the options.
    const res = await request
      .get('/platform/nutrition-plan-templates/component-types')
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.component_types)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// #4671: a Base template's goals come from the System Nutrition Goals catalogue
// ---------------------------------------------------------------------------

describe('Base template goal options and validation (#4671)', () => {
  const auth = { Authorization: TEST_AUTH_HEADER };
  const uniq = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
  const gymSlug = `gym-only-goal-${uniq}`;
  let tplId: number;

  it('offers the System Nutrition Goals only — no gym goal, no Personal Goal', async () => {
    const { createTestGym } = await import('./helpers');
    const gymId = await createTestGym('PNG4671 Gym');
    await db.query("INSERT INTO nutrition_goals (gym_id, name, entity_slug, status) VALUES (?, ?, ?, 'active')", [gymId, `Gym Only ${uniq}`, gymSlug]);

    const res = await request.get('/platform/nutrition-plan-templates/goal-options').set(auth);
    expect(res.status).toBe(200);
    const goals = res.body.goals as { slug: string; is_system: boolean }[];
    const slugs = goals.map((g) => g.slug);
    for (const s of ['protein', 'water', 'calories', 'carbohydrates', 'fats', 'fiber', 'fasting']) expect(slugs).toContain(s);
    expect(slugs).not.toContain(gymSlug);
    for (const s of ['weight_loss', 'weight_gain', 'muscle_gain', 'maintenance', 'performance', 'recovery', 'energy']) {
      expect(slugs).not.toContain(s);
    }
    expect(goals.every((g) => g.is_system)).toBe(true);
  });

  it('requires superadmin', async () => {
    mockGetUser.mockResolvedValueOnce({ publicMetadata: {}, fullName: 'Regular User', firstName: 'Regular', lastName: 'User' });
    const res = await request.get('/platform/nutrition-plan-templates/goal-options').set(auth);
    expect(res.status).toBe(403);
  });

  it('accepts a System goal (Fasting), rejects a Personal Goal and a gym goal', async () => {
    const tpl = await request.post('/platform/nutrition-plan-templates').set(auth).send({ name: `PNG4671 Base ${uniq}` });
    expect(tpl.status).toBe(201);
    tplId = tpl.body.id;
    const post = (item_name: string) => request.post(`/platform/nutrition-plan-templates/${tplId}/goals`).set(auth)
      .send({ item_name, quantity: 1, unit: 'u' });
    expect((await post('fasting')).status).toBe(201);
    expect((await post('weight_loss')).status).toBe(400);
    expect((await post('energy')).status).toBe(400);
    expect((await post(gymSlug)).status).toBe(400);
  });

  // #4698: the Base template router takes the same optional quantity and unit.
  it('accepts a goal without quantity or unit, and still requires its name', async () => {
    const post = (body: object) => request.post(`/platform/nutrition-plan-templates/${tplId}/goals`).set(auth).send(body);
    const nameOnly = await post({ item_name: 'fasting' });
    expect(nameOnly.status).toBe(201);
    expect(nameOnly.body).toMatchObject({ quantity: null, unit: null });
    const quantityOnly = await post({ item_name: 'fasting', quantity: 3 });
    expect(quantityOnly.status).toBe(201);
    expect(Number(quantityOnly.body.quantity)).toBe(3);
    expect(quantityOnly.body.unit).toBeNull();
    const unitOnly = await post({ item_name: 'fasting', unit: 'h' });
    expect(unitOnly.status).toBe(201);
    expect(unitOnly.body).toMatchObject({ quantity: null, unit: 'h' });
    expect((await post({ quantity: 1, unit: 'g' })).status).toBe(400);
  });
});

// ---------------------------------------------------------------------------
// A Base template's goal illustration can be changed after creation (#932)
// ---------------------------------------------------------------------------

describe('PUT /platform/nutrition-plan-templates/:id/goals/:gid', () => {
  const auth = { Authorization: TEST_AUTH_HEADER };
  const uniq = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  let systemFoodId: number;
  let gymFoodId: number;
  let gymId: string;

  async function baseTemplateWithGoal(): Promise<{ tplId: number; goalId: number }> {
    const tpl = await request.post('/platform/nutrition-plan-templates').set(auth).send({ name: `PGI Base ${uniq}-${Math.random()}` });
    expect(tpl.status).toBe(201);
    const goal = await request.post(`/platform/nutrition-plan-templates/${tpl.body.id}/goals`).set(auth)
      .send({ item_name: 'water', quantity: 2, unit: 'l' });
    expect(goal.status).toBe(201);
    return { tplId: tpl.body.id, goalId: goal.body.id };
  }
  const put = (tplId: number, goalId: number, body: Record<string, unknown>) =>
    request.put(`/platform/nutrition-plan-templates/${tplId}/goals/${goalId}`).set(auth).send(body);

  it('sets and clears the System food that illustrates the goal', async () => {
    const { createTestGym } = await import('./helpers');
    gymId = await createTestGym('PGI Gym');
    const sys = await db.query(
      "INSERT INTO nutrition_library_items (gym_id, name, status, image_url) VALUES (NULL, ?, 'active', 'https://cdn.example/pgi/system.png')",
      [`PGI System ${uniq}`],
    );
    systemFoodId = sys.insertId;
    await syncLegacySystemFoodsToBase();
    const gymFood = await db.query(
      "INSERT INTO nutrition_library_items (gym_id, name, status) VALUES (?, ?, 'active')",
      [gymId, `PGI Gym Food ${uniq}`],
    );
    gymFoodId = gymFood.insertId;

    const { tplId, goalId } = await baseTemplateWithGoal();
    const set = await put(tplId, goalId, { nutrition_library_item_id: systemFoodId });
    expect(set.status).toBe(200);
    expect(set.body.nutrition_library_item_id).toBe(systemFoodId);
    expect(set.body.illustration_image_url).toBe('https://cdn.example/pgi/system.png');

    const cleared = await put(tplId, goalId, { nutrition_library_item_id: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.nutrition_library_item_id).toBeNull();

    await db.query('DELETE FROM nutrition_plan_templates WHERE id = ?', [tplId]);
  });

  it('refuses a gym-owned food, a body naming no food and an unknown goal', async () => {
    const { tplId, goalId } = await baseTemplateWithGoal();
    expect((await put(tplId, goalId, { nutrition_library_item_id: gymFoodId })).status).toBe(400);
    expect((await put(tplId, goalId, {})).status).toBe(400);
    expect((await put(tplId, 999999999, { nutrition_library_item_id: null })).status).toBe(404);
    await db.query('DELETE FROM nutrition_plan_templates WHERE id = ?', [tplId]);
  });

  it('requires auth and a superadmin', async () => {
    const anon = await request.put('/platform/nutrition-plan-templates/1/goals/1').send({ nutrition_library_item_id: null });
    expect(anon.status).toBe(401);
    mockGetUser.mockResolvedValueOnce({
      publicMetadata: {},
      fullName: 'Regular User',
      firstName: 'Regular',
      lastName: 'User',
    });
    const res = await put(1, 1, { nutrition_library_item_id: null });
    expect(res.status).toBe(403);
  });

  afterAll(async () => {
    if (systemFoodId) await db.query('DELETE FROM nutrition_library_items WHERE id = ?', [systemFoodId]);
  });
});

// ---------------------------------------------------------------------------
// The Base list (#3333 stage 2): Days column and name search
// ---------------------------------------------------------------------------

describe('GET /platform/nutrition-plan-templates — list', () => {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const ids: number[] = [];

  afterAll(async () => {
    if (ids.length > 0) await db.query(`DELETE FROM nutrition_plan_templates WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
  });

  it('reports num_days and filters by name', async () => {
    for (const [name, days] of [[`Keto ${suffix}`, 5], [`Vegan ${suffix}`, 7]] as const) {
      const res = await request
        .post('/platform/nutrition-plan-templates')
        .set('Authorization', TEST_AUTH_HEADER)
        .send({ name, status: 'active', num_days: days });
      expect(res.status).toBe(201);
      ids.push(res.body.id);
    }
    const all = await request.get('/platform/nutrition-plan-templates').set('Authorization', TEST_AUTH_HEADER);
    expect(all.status).toBe(200);
    const keto = all.body.find((r: any) => r.id === ids[0]);
    expect(Number(keto.num_days)).toBe(5);
    expect(keto.gym_id).toBeNull();

    const filtered = await request
      .get(`/platform/nutrition-plan-templates?name=${encodeURIComponent(`Vegan ${suffix}`)}`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(filtered.status).toBe(200);
    expect(filtered.body.map((r: any) => r.id)).toEqual([ids[1]]);
  });
});

// ---------------------------------------------------------------------------
// #3376: a Base template's foods carry their Base Nutrition Library image
// ---------------------------------------------------------------------------

describe('GET /platform/nutrition-plan-templates/:id/hierarchy — food images', () => {
  const auth = { Authorization: TEST_AUTH_HEADER };
  const uniq = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  let foodId: number;
  let tplId: number;

  afterAll(async () => {
    if (tplId) await db.query('DELETE FROM nutrition_plan_templates WHERE id = ?', [tplId]);
    if (foodId) {
      await db.query('DELETE FROM base_nutrition_library_items WHERE id = ?', [foodId]);
      await db.query('DELETE FROM nutrition_library_items WHERE id = ?', [foodId]);
    }
  });

  it('reports each meal item and restriction image from the Base Nutrition Library', async () => {
    const img = `https://cdn.example/cordel/nutrition/${uniq}.webp`;
    const food = await db.query(
      "INSERT INTO nutrition_library_items (gym_id, name, status, image_url) VALUES (NULL, ?, 'active', ?)",
      [`NPT Img ${uniq}`, img],
    );
    foodId = food.insertId;
    await syncLegacySystemFoodsToBase();

    const tpl = await request.post('/platform/nutrition-plan-templates').set(auth).send({ name: `NPT Img ${uniq}` });
    expect(tpl.status).toBe(201);
    tplId = tpl.body.id;
    const day = await request.post(`/platform/nutrition-plan-templates/${tplId}/days`).set(auth).send({ weekday: 1 });
    expect(day.status).toBe(201);
    const meal = await request.post(`/platform/nutrition-plan-templates/${tplId}/days/${day.body.id}/meals`).set(auth)
      .send({ base_meal_id: await baseMealId('breakfast') });
    expect(meal.status).toBe(201);
    const item = await request.post(`/platform/nutrition-plan-templates/${tplId}/days/${day.body.id}/meals/${meal.body.id}/items`)
      .set(auth).send({ nutrition_library_item_id: foodId, component_type: 'main_dish', quantity: 1, unit: 'g' });
    expect(item.status).toBe(201);
    expect(item.body.item_image_url).toBe(img);
    const restriction = await request.post(`/platform/nutrition-plan-templates/${tplId}/restrictions`).set(auth)
      .send({ nutrition_library_item_id: foodId });
    expect(restriction.status).toBe(201);
    expect(restriction.body.item_image_url).toBe(img);

    const tree = await request.get(`/platform/nutrition-plan-templates/${tplId}/hierarchy`).set(auth);
    expect(tree.status).toBe(200);
    expect(tree.body.days[0].meals[0].items[0].item_image_url).toBe(img);
    expect(tree.body.restrictions[0].item_image_url).toBe(img);
  });
});
