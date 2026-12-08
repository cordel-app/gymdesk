// Tests for gyms.ts router (platform superadmin endpoints)

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { DEFAULT_GYM_PRODUCTS } from '../domain/defaultGymProducts';
import { seedDefaultGymProducts } from '../api/gym-default-products';
import {
  TEST_AUTH_HEADER,
  allocateTestBaseGoalId,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  deleteTestSystemPersonalGoals,
  request, GYM_REGISTRATION_FIELDS } from './helpers';

// Gyms created via the platform API (not via createTestGym) are tracked here
// and hard-deleted in afterAll. centers/products cascade from gyms, so
// deleting the gym row is sufficient.
const extraGymIds: string[] = [];

// Default: TEST_USER_ID is a superadmin. Individual tests that need a
// non-superadmin user override this via mockResolvedValueOnce / mockResolvedValue.
const mockGetUser = vi.hoisted(() =>
  vi.fn().mockResolvedValue({
    publicMetadata: { platform_role: 'superadmin' },
    fullName: 'Super Admin',
    firstName: 'Super',
    lastName: 'Admin',
    emailAddresses: [],
    primaryEmailAddressId: null,
  }),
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

let gymId: string;

beforeAll(async () => {
  gymId = await createTestGym('Platform Gyms Test Gym');
  await createTestMembership(gymId, 'admin');
});

afterAll(async () => {
  if (extraGymIds.length > 0) {
    const marks = extraGymIds.map(() => '?').join(',');
    // products and centers have ON DELETE CASCADE from gyms, so deleting
    // the gym row cascades to them automatically. Explicit deletes here are
    // belt-and-suspenders in case of any non-cascading dependents.
    await db.query(`DELETE FROM products WHERE gym_id IN (${marks})`, extraGymIds);
    await db.query(`DELETE FROM gyms WHERE id IN (${marks})`, extraGymIds);
  }
  await cleanupTestGyms();
  await db.end();
});

beforeEach(() => {
  mockGetUser.mockClear();
  mockGetUser.mockResolvedValue({
    publicMetadata: { platform_role: 'superadmin' },
    fullName: 'Super Admin',
    firstName: 'Super',
    lastName: 'Admin',
    emailAddresses: [],
    primaryEmailAddressId: null,
  });
});

/** POST /platform/gyms with superadmin auth; tracks the created gym for cleanup. */
async function platformCreateGym(body: Record<string, unknown>) {
  const res = await request
    .post('/platform/gyms')
    .set('Authorization', TEST_AUTH_HEADER)
    .send({ ...GYM_REGISTRATION_FIELDS, ...body });
  if (res.status === 201 && res.body?.id) {
    extraGymIds.push(res.body.id);
  }
  return res;
}

// ─── Auth guard ───────────────────────────────────────────────────────────────

describe('Auth guard', () => {
  it('returns 401 when no Authorization header is provided', async () => {
    const res = await request.get('/platform/gyms');
    expect(res.status).toBe(401);
  });

  it('returns 403 when the authenticated user is not a superadmin', async () => {
    // Override the default superadmin mock to simulate a regular gym admin.
    mockGetUser.mockResolvedValue({
      publicMetadata: {},
      fullName: 'Regular User',
      firstName: 'Regular',
      lastName: 'User',
      emailAddresses: [],
      primaryEmailAddressId: null,
    });
    const res = await request
      .get('/platform/gyms')
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(403);
  });
});

// ─── POST /platform/gyms ──────────────────────────────────────────────────────

describe('POST /platform/gyms', () => {
  it('creates a gym with an auto-generated slug and returns 201 with id/name/slug', async () => {
    const res = await platformCreateGym({ name: 'Auto Slug Test Gym' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      id: expect.any(String),
      name: 'Auto Slug Test Gym',
      slug: expect.stringMatching(/auto-slug-test-gym/),
    });
    // UUID format
    expect(res.body.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });

  it('accepts an explicit slug and uses it verbatim', async () => {
    const slug = `explicit-slug-${Date.now()}`;
    const res = await platformCreateGym({ name: 'Explicit Slug Gym', slug });
    expect(res.status).toBe(201);
    expect(res.body.slug).toBe(slug);
  });

  it('returns 400 when name is missing', async () => {
    const res = await request
      .post('/platform/gyms')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ ...GYM_REGISTRATION_FIELDS, description: 'a gym without a name' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/name/);
  });

  it('returns 409 when the slug is already taken', async () => {
    const slug = `dup-slug-${Date.now()}`;
    const first = await platformCreateGym({ name: 'First Dup Gym', slug });
    expect(first.status).toBe(201);

    const second = await request
      .post('/platform/gyms')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ ...GYM_REGISTRATION_FIELDS, name: 'Second Dup Gym', slug });
    expect(second.status).toBe(409);
  });

  it('seeds the system Personal Training 10-session package as active/public, priced with the gym system tax rate', async () => {
    const res = await platformCreateGym({ name: 'PT Package Seed Test Gym' });
    expect(res.status).toBe(201);

    const { rows: taxRows } = await db.query(
      `SELECT id FROM tax_rates WHERE gym_id = ? AND is_system = 1 AND deleted_at IS NULL`,
      [res.body.id],
    );
    expect(taxRows).toHaveLength(1);

    const { rows } = await db.query(
      `SELECT type, units, status, enrollment_status, is_system, validity_days, tax_rate_id, amount
       FROM products WHERE gym_id = ? AND name = ?`,
      [res.body.id, 'Personal Training Class Package (10 Sessions)'],
    );
    expect(rows).toHaveLength(1);
    // #1149: the package is Public and priced at €500 for the ten sessions
    // (`amount` prices the whole package, #942) — it was staff-only and
    // unpriced until the default catalogue was declared.
    expect(rows[0]).toMatchObject({
      type: 'sessions',
      units: 10,
      status: 'active',
      enrollment_status: 'public',
      is_system: 1,
      validity_days: 182,
      tax_rate_id: taxRows[0].id,
    });
    expect(Number(rows[0].amount)).toBe(500);
  });

  // #543: the charge-type-based system Products (Registration Fee,
  // Insurance Fee, etc.) must get name/type populated from charge_types at
  // seed time — previously left NULL, rendering as a blank name + "type_null".
  it('seeds charge-type-based system items with name/type populated from charge_types', async () => {
    const res = await platformCreateGym({ name: 'Charge Type Name Seed Test Gym' });
    expect(res.status).toBe(201);

    const { rows: chargeTypeRows } = await db.query(
      `SELECT id, name FROM charge_types WHERE is_product = 1`,
    );
    expect(chargeTypeRows.length).toBeGreaterThan(0);

    const { rows } = await db.query(
      `SELECT name, type FROM products WHERE gym_id = ? AND charge_type_id IS NOT NULL`,
      [res.body.id],
    );
    expect(rows).toHaveLength(chargeTypeRows.length);
    for (const row of rows) {
      expect(row.name).not.toBeNull();
      expect(row.type).toBe('fee');
    }
    const seededNames = rows.map((r: { name: string }) => r.name).sort();
    const chargeTypeNames = chargeTypeRows.map((r: { name: string }) => r.name).sort();
    expect(seededNames).toEqual(chargeTypeNames);
  });

  // #1149: a new gym opens its Products page onto a configured catalogue —
  // every default's price, frequency, status, enrollment and mandatory flag,
  // not a name and seven dashes.
  it('seeds every default Product with the configuration #1149 declares', async () => {
    const res = await platformCreateGym({ name: 'Default Products Seed Test Gym' });
    expect(res.status).toBe(201);

    const { rows: taxRows } = await db.query(
      `SELECT id FROM tax_rates WHERE gym_id = ? AND is_system = 1 AND deleted_at IS NULL`,
      [res.body.id],
    );
    const { rows } = await db.query(
      `SELECT name, type, units, amount, billing_frequency, status, enrollment_status,
              is_system, mandatory, tax_rate_id, tax_behavior, currency
       FROM products WHERE gym_id = ?`,
      [res.body.id],
    );
    expect(rows).toHaveLength(DEFAULT_GYM_PRODUCTS.length);

    for (const expected of DEFAULT_GYM_PRODUCTS) {
      const row = rows.find((r: { name: string }) => r.name === expected.name);
      expect(row, `no seeded Product named ${expected.name}`).toBeDefined();
      expect(row).toMatchObject({
        type: expected.type,
        units: expected.units,
        billing_frequency: expected.billingFrequency,
        status: expected.status,
        enrollment_status: expected.enrollmentStatus,
        is_system: 1,
        mandatory: expected.mandatory ? 1 : 0,
        // §5: the declared prices are VAT-inclusive of the gym's own rate.
        tax_behavior: 'inclusive',
        currency: 'EUR',
        tax_rate_id: taxRows[0].id,
      });
      // An unpriced default stays NULL — it reads as `—`, never €0.00.
      if (expected.amount === null) expect(row.amount).toBeNull();
      else expect(Number(row.amount)).toBe(expected.amount);
    }
  });

  // §7: re-running the seed is a no-op, and never overwrites a gym's own edit.
  it('re-seeding adds no duplicate and does not overwrite a modified Product', async () => {
    const res = await platformCreateGym({ name: 'Default Products Idempotency Gym' });
    expect(res.status).toBe(201);
    const newGymId = res.body.id as string;

    await db.query(
      `UPDATE products SET amount = 99.00, status = 'inactive' WHERE gym_id = ? AND name = ?`,
      [newGymId, 'Locker Rental'],
    );
    await seedDefaultGymProducts(newGymId);

    const { rows } = await db.query(
      `SELECT name, amount, status FROM products WHERE gym_id = ?`,
      [newGymId],
    );
    expect(rows).toHaveLength(DEFAULT_GYM_PRODUCTS.length);
    const locker = rows.find((r: { name: string }) => r.name === 'Locker Rental');
    expect(Number(locker.amount)).toBe(99);
    expect(locker.status).toBe('inactive');
  });
});

// ─── GET /platform/gyms ───────────────────────────────────────────────────────

describe('gym creation creates no Center (#4086)', () => {
  it('POST /platform/gyms leaves the new gym with zero Centers', async () => {
    const res = await platformCreateGym({ name: 'Centerless Gym 4086' });
    expect(res.status).toBe(201);
    const { rows } = await db.query('SELECT id FROM centers WHERE gym_id = ?', [res.body.id]);
    expect(rows).toHaveLength(0);
  });

  it('POST /platform/gyms/:id/duplicate leaves the copy with zero Centers', async () => {
    const source = await platformCreateGym({ name: 'Centerless Source 4086' });
    expect(source.status).toBe(201);
    await db.query(
      "INSERT INTO centers (gym_id, name, status) VALUES (?, 'Source Center', 'active')",
      [source.body.id],
    );
    const res = await request
      .post(`/platform/gyms/${source.body.id}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(201);
    if (res.body?.id) extraGymIds.push(res.body.id);
    const { rows } = await db.query('SELECT id FROM centers WHERE gym_id = ?', [res.body.id]);
    expect(rows).toHaveLength(0);
    const { rows: sourceCenters } = await db.query('SELECT name FROM centers WHERE gym_id = ?', [source.body.id]);
    expect(sourceCenters).toEqual([{ name: 'Source Center' }]);
  });
});

describe('GET /platform/gyms', () => {
  it('returns an array of non-deleted gyms and excludes soft-deleted ones', async () => {
    const activeRes = await platformCreateGym({ name: 'Active List Test Gym' });
    expect(activeRes.status).toBe(201);
    const activeId = activeRes.body.id as string;

    const toDeleteRes = await platformCreateGym({ name: 'Deleted List Test Gym' });
    expect(toDeleteRes.status).toBe(201);
    const deletedId = toDeleteRes.body.id as string;
    // Soft-delete it
    await request
      .delete(`/platform/gyms/${deletedId}`)
      .set('Authorization', TEST_AUTH_HEADER);

    const res = await request
      .get('/platform/gyms')
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);

    const ids = res.body.map((g: any) => g.id);
    expect(ids).toContain(activeId);
    expect(ids).not.toContain(deletedId);
  });

  it('filters by ?status=inactive and excludes active gyms', async () => {
    const createRes = await platformCreateGym({ name: 'Inactive Filter Test Gym' });
    expect(createRes.status).toBe(201);
    const inactiveId = createRes.body.id as string;

    // Set it to inactive via PUT
    await request
      .put(`/platform/gyms/${inactiveId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ status: 'inactive' });

    const res = await request
      .get('/platform/gyms')
      .set('Authorization', TEST_AUTH_HEADER)
      .query({ status: 'inactive' });
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);

    const ids = res.body.map((g: any) => g.id);
    expect(ids).toContain(inactiveId);
    // The main gymId is active — it must not appear under the inactive filter
    expect(ids).not.toContain(gymId);
    // All returned gyms must have status 'inactive'
    for (const gym of res.body) {
      expect(gym.status).toBe('inactive');
    }
  });
});

// ─── GET /platform/gyms/:id ───────────────────────────────────────────────────

describe('GET /platform/gyms/:id', () => {
  it('returns the gym by ID', async () => {
    const res = await request
      .get(`/platform/gyms/${gymId}`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: gymId, name: 'Platform Gyms Test Gym' });
  });

  it('returns a soft-deleted gym by ID with deleted_at populated', async () => {
    const createRes = await platformCreateGym({ name: 'Will Be Soft Deleted' });
    const id = createRes.body.id as string;
    await request
      .delete(`/platform/gyms/${id}`)
      .set('Authorization', TEST_AUTH_HEADER);

    const res = await request
      .get(`/platform/gyms/${id}`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(id);
    expect(res.body.deleted_at).not.toBeNull();
    expect(res.body.status).toBe('deleted');
  });

  it('returns 404 for an unknown gym ID', async () => {
    const res = await request
      .get('/platform/gyms/00000000-0000-0000-0000-000000000000')
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(404);
  });
});

// ─── PUT /platform/gyms/:id ───────────────────────────────────────────────────

describe('PUT /platform/gyms/:id', () => {
  it('updates name and status; response has modified_at set', async () => {
    const createRes = await platformCreateGym({ name: 'Gym Before PUT Update' });
    expect(createRes.status).toBe(201);
    const id = createRes.body.id as string;

    const res = await request
      .put(`/platform/gyms/${id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Gym After PUT Update', status: 'inactive' });
    expect(res.status).toBe(200);
    expect(res.body.name).toBe('Gym After PUT Update');
    expect(res.body.status).toBe('inactive');
    expect(res.body.modified_at).not.toBeNull();
  });

  it('returns 400 when the request body has no updatable fields', async () => {
    const res = await request
      .put(`/platform/gyms/${gymId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .send({});
    expect(res.status).toBe(400);
  });

  it('returns 400 when status is not active or inactive', async () => {
    const res = await request
      .put(`/platform/gyms/${gymId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ status: 'deleted' });
    expect(res.status).toBe(400);
  });

  it('returns 404 when the target gym has been soft-deleted', async () => {
    const createRes = await platformCreateGym({ name: 'Gym Deleted Before PUT' });
    const id = createRes.body.id as string;
    await request
      .delete(`/platform/gyms/${id}`)
      .set('Authorization', TEST_AUTH_HEADER);

    const res = await request
      .put(`/platform/gyms/${id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Should Not Update' });
    expect(res.status).toBe(404);
  });
});

// ─── DELETE /platform/gyms/:id ────────────────────────────────────────────────

describe('DELETE /platform/gyms/:id', () => {
  it('soft-deletes a gym: returns 204, removes it from the list, keeps it accessible by ID', async () => {
    const createRes = await platformCreateGym({ name: 'Gym To Soft Delete' });
    expect(createRes.status).toBe(201);
    const id = createRes.body.id as string;

    const deleteRes = await request
      .delete(`/platform/gyms/${id}`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(deleteRes.status).toBe(204);

    // Must not appear in the non-deleted list
    const listRes = await request
      .get('/platform/gyms')
      .set('Authorization', TEST_AUTH_HEADER);
    expect(listRes.status).toBe(200);
    const listedIds = listRes.body.map((g: any) => g.id);
    expect(listedIds).not.toContain(id);

    // Still accessible by ID, with deleted_at and status='deleted'
    const getRes = await request
      .get(`/platform/gyms/${id}`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(getRes.status).toBe(200);
    expect(getRes.body.deleted_at).not.toBeNull();
    expect(getRes.body.status).toBe('deleted');
  });

  it('returns 404 when the gym is already deleted', async () => {
    const createRes = await platformCreateGym({ name: 'Double Delete Test Gym' });
    const id = createRes.body.id as string;
    await request
      .delete(`/platform/gyms/${id}`)
      .set('Authorization', TEST_AUTH_HEADER);

    const second = await request
      .delete(`/platform/gyms/${id}`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(second.status).toBe(404);
  });
});

// ─── POST /platform/gyms/:id/duplicate ───────────────────────────────────────

describe('POST /platform/gyms/:id/duplicate', () => {
  it('creates a copy with "Copy of" prefix and a different slug; returns 201', async () => {
    const sourceRes = await platformCreateGym({ name: 'Source For Duplication' });
    expect(sourceRes.status).toBe(201);
    const sourceId = sourceRes.body.id as string;
    const sourceSlug = sourceRes.body.slug as string;

    const res = await request
      .post(`/platform/gyms/${sourceId}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(201);

    // Track the duplicate for cleanup
    if (res.body?.id) extraGymIds.push(res.body.id);

    expect(res.body).toMatchObject({
      id: expect.any(String),
      name: 'Copy of Source For Duplication',
    });
    expect(res.body.id).not.toBe(sourceId);
    expect(res.body.slug).not.toBe(sourceSlug);
    // UUID format
    expect(res.body.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });

  it('returns 404 when the source gym has been soft-deleted', async () => {
    const createRes = await platformCreateGym({ name: 'Deleted Source For Dup' });
    const id = createRes.body.id as string;
    await request
      .delete(`/platform/gyms/${id}`)
      .set('Authorization', TEST_AUTH_HEADER);

    const res = await request
      .post(`/platform/gyms/${id}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(404);
  });

  it('also seeds the system Personal Training 10-session package on the duplicate', async () => {
    const sourceRes = await platformCreateGym({ name: 'Source For PT Package Dup' });
    const res = await request
      .post(`/platform/gyms/${sourceRes.body.id}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(201);
    if (res.body?.id) extraGymIds.push(res.body.id);

    const { rows } = await db.query(
      `SELECT is_system, status, enrollment_status FROM products WHERE gym_id = ? AND name = ?`,
      [res.body.id, 'Personal Training Class Package (10 Sessions)'],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ is_system: 1, status: 'active', enrollment_status: 'public' });
  });

  // #543: same regression as the create-gym seeding, on the duplicate path.
  it('also seeds charge-type-based system items with name/type populated', async () => {
    const sourceRes = await platformCreateGym({ name: 'Source For Charge Type Name Dup' });
    const res = await request
      .post(`/platform/gyms/${sourceRes.body.id}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(201);
    if (res.body?.id) extraGymIds.push(res.body.id);

    const { rows } = await db.query(
      `SELECT name, type FROM products WHERE gym_id = ? AND charge_type_id IS NOT NULL`,
      [res.body.id],
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.name).not.toBeNull();
      expect(row.type).toBe('fee');
    }
  });
});

// ─── #1850: a new gym starts with every Base Personal Goal as its own goal ────

describe('gym creation seeds the Base Personal Goals (#1850)', () => {
  const baseIds: number[] = [];

  beforeAll(async () => {
    // The id comes from the gym-owned goals' sequence (#1849), like a Cordel-created Base goal.
    const insertId = await allocateTestBaseGoalId();
    await db.query(
      `INSERT INTO base_personal_goals (id, name, description, target_value, target_unit, target_type, created_by)
       VALUES (?, 'Gym Seed Test Goal', 'Seeded by gym creation', 4, 'kg', 'relative', 'System')`,
      [insertId],
    );
    baseIds.push(insertId);
  });

  afterAll(async () => {
    // The template is ours to remove, and the gyms created meanwhile hold an activation
    // row for it (RESTRICT FK), which the helper deletes first.
    await deleteTestSystemPersonalGoals('id = ?', [baseIds[0]]);
  });

  async function seededGoals(gymId: string) {
    const { rows } = await db.query<any>(
      `SELECT * FROM personal_goals WHERE gym_id = ? AND base_personal_goal_id IS NOT NULL`,
      [gymId],
    );
    return rows;
  }

  it('POST /platform/gyms gives the new gym a gym-owned copy of every live template', async () => {
    const res = await platformCreateGym({ name: 'Personal Goals Seed Gym' });
    expect(res.status).toBe(201);

    const { rows: templates } = await db.query<any>('SELECT id FROM base_personal_goals WHERE deleted_at IS NULL');
    const goals = await seededGoals(res.body.id);
    expect(goals.map((g: any) => g.base_personal_goal_id).sort()).toEqual(templates.map((t: any) => t.id).sort());

    const ours = goals.find((g: any) => g.base_personal_goal_id === baseIds[0]);
    expect(ours).toMatchObject({
      gym_id: res.body.id, name: 'Gym Seed Test Goal', slug: null,
      target_unit: 'kg', target_type: 'relative', status: 'active',
    });
    expect(Number(ours.target_value)).toBe(4);
  });

  it('POST /platform/gyms/:id/duplicate gives the copy its own goals, once each', async () => {
    const source = await platformCreateGym({ name: 'Personal Goals Duplicate Source' });
    const res = await request
      .post(`/platform/gyms/${source.body.id}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(201);
    extraGymIds.push(res.body.id);

    const copy = await seededGoals(res.body.id);
    const original = await seededGoals(source.body.id);
    expect(copy.map((g: any) => g.base_personal_goal_id).sort())
      .toEqual(original.map((g: any) => g.base_personal_goal_id).sort());
    expect(copy.every((g: any) => g.gym_id === res.body.id)).toBe(true);
    // Goals are the copy's own rows, never the source gym's.
    expect(copy.some((g: any) => original.some((o: any) => o.id === g.id))).toBe(false);
  });
});
