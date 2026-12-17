// Tests for the Products router (`api/src/api/products.ts`, mounted at
// `/products` since #949 stage 3).

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request,
} from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

/**
 * Replicates the seeding that platformRouter.post('/gyms') runs.
 * createTestGym uses a direct INSERT so the trigger in the route handler
 * does not fire — we must seed products manually in tests.
 */
async function seedProducts(gymId: string): Promise<void> {
  await db.query(
    `INSERT IGNORE INTO products (gym_id, charge_type_id, name, type, is_system, created_at)
     SELECT ?, id, name, 'fee', 1, UTC_TIMESTAMP() FROM charge_types WHERE is_product = 1`,
    [gymId],
  );
}

/** Returns the id of the first product row for the given gym, or undefined. */
async function firstChargeId(gymId: string): Promise<number | undefined> {
  const { rows } = await db.query<{ id: number }>(
    'SELECT id FROM products WHERE gym_id = ? ORDER BY id ASC LIMIT 1',
    [gymId],
  );
  return rows[0]?.id;
}

/** Inserts a custom tax rate directly and returns its id (mirrors createTestGym-style direct seeding). */
async function createTaxRate(gymId: string, name: string, ratePercent: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO tax_rates (gym_id, name, rate_percent, is_system, status, created_at)
     VALUES (?, ?, ?, 0, 'active', UTC_TIMESTAMP())`,
    [gymId, name, ratePercent],
  );
  return insertId;
}

/** Inserts a custom (non-system) professional_services row for a gym directly, mirroring professional-services.test.ts. */
async function createProfessionalService(gymId: string, name: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)`,
    [gymId, name],
  );
  await db.query(
    `INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, 'active')`,
    [gymId, insertId],
  );
  return insertId;
}

/**
 * Resolves the id of a migration-seeded global system Professional Service
 * (gym_id IS NULL) by its system_key, mirroring professional-services.test.ts.
 * createTestGym() bypasses the POST /gyms seeding trigger, so a fresh test
 * gym has no gym_professional_services row for these — used to verify that
 * linking a system service does not depend on that per-gym row existing.
 */
let _systemServiceIdsBySystemKey: Record<string, number> | null = null;
async function systemProfessionalServiceId(systemKey: string): Promise<number> {
  if (!_systemServiceIdsBySystemKey) {
    const { rows } = await db.query<{ id: number; system_key: string }>(
      'SELECT id, system_key FROM professional_services WHERE is_system = 1',
    );
    _systemServiceIdsBySystemKey = {};
    for (const row of rows) _systemServiceIdsBySystemKey[row.system_key] = row.id;
  }
  const id = _systemServiceIdsBySystemKey[systemKey];
  if (id === undefined) throw new Error(`No seeded system professional service with system_key=${systemKey}`);
  return id;
}

// ─── GET /products ─────────────────────────────────────────────────────────

describe('GET /products', () => {
  let gymId: string;
  let gymNoModule: string;  // trainer_performance — FINANCIALS = NONE → 403
  let gymReadOnly: string;  // accountant — FINANCIALS = R → 200
  let gymNoMembership: string; // TEST_USER_ID has no row here → 403

  beforeAll(async () => {
    gymId = await createTestGym('Charges Admin Gym');
    await createTestMembership(gymId, 'admin');
    await seedProducts(gymId);

    gymNoModule = await createTestGym('Charges No Module Gym');
    await createTestMembership(gymNoModule, 'trainer_performance');

    gymReadOnly = await createTestGym('Charges Read Only Gym');
    await createTestMembership(gymReadOnly, 'accountant');
    await seedProducts(gymReadOnly);

    // Intentionally no createTestMembership call — user has no row in this gym.
    gymNoMembership = await createTestGym('Charges No Membership Gym');
  });

  it('returns 401 without auth', async () => {
    const res = await request.get('/products').set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it('returns 403 when user has no membership in the gym (tenant isolation)', async () => {
    const res = await request
      .get('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymNoMembership);
    expect(res.status).toBe(403);
  });

  it('returns 403 when the role has no FINANCIALS module access (trainer_performance)', async () => {
    const res = await request
      .get('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymNoModule);
    expect(res.status).toBe(403);
  });

  it('returns 200 with an array for admin', async () => {
    const res = await request
      .get('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  it('returns 200 with an array for accountant (FINANCIALS read-only access)', async () => {
    const res = await request
      .get('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymReadOnly);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  // #543: charge-type-based system items must always have a name/type — a
  // NULL name/type renders as a blank name + "type_null" in the admin UI.
  it('returns non-null name/type for every charge-type-based system item', async () => {
    const res = await request
      .get('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const systemItems = (res.body as Array<{ charge_type_id: number | null; name: string | null; type: string | null }>)
      .filter((item) => item.charge_type_id !== null);
    expect(systemItems.length).toBeGreaterThan(0);
    for (const item of systemItems) {
      expect(item.name).not.toBeNull();
      expect(item.type).toBe('fee');
    }
  });
});

// ─── GET /products/:id ─────────────────────────────────────────────────────

describe('GET /products/:id', () => {
  let gymA: string;
  let gymB: string;

  beforeAll(async () => {
    gymA = await createTestGym('Charges GET Gym A');
    await createTestMembership(gymA, 'admin');
    await seedProducts(gymA);

    gymB = await createTestGym('Charges GET Gym B');
    await createTestMembership(gymB, 'admin');
    await seedProducts(gymB);
  });

  it('returns 200 for a valid charge id belonging to the gym', async () => {
    const chargeId = await firstChargeId(gymA);
    if (!chargeId) return; // no is_product rows in this DB — skip gracefully

    const res = await request
      .get(`/products/${chargeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymA);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(chargeId);
    expect(res.body.gym_id).toBe(gymA);
  });

  it('returns 404 when the charge belongs to a different gym (cross-gym isolation)', async () => {
    const chargeId = await firstChargeId(gymA);
    if (!chargeId) return; // no is_product rows in this DB — skip gracefully

    // chargeId is from gymA; request scoped to gymB → WHERE id = ? AND gym_id = ? → empty
    const res = await request
      .get(`/products/${chargeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymB);
    expect(res.status).toBe(404);
  });
});

// ─── GET /products filters ─────────────────────────────────────────────────

describe('GET /products filters', () => {
  let gymId: string;
  let activeChargeId: number | undefined;

  beforeAll(async () => {
    gymId = await createTestGym('Charges Filter Gym');
    await createTestMembership(gymId, 'admin');
    await seedProducts(gymId);

    // Mark the first charge active and a second inactive for filter tests.
    const { rows: charges } = await db.query<{ id: number }>(
      'SELECT id FROM products WHERE gym_id = ? ORDER BY id ASC LIMIT 2',
      [gymId],
    );
    if (charges.length >= 1) {
      activeChargeId = charges[0].id;
      await db.query(`UPDATE products SET status = 'active' WHERE id = ?`, [charges[0].id]);
    }
    if (charges.length >= 2) {
      await db.query(`UPDATE products SET status = 'inactive' WHERE id = ?`, [charges[1].id]);
    }
  });

  it('returns 400 for an invalid status query value', async () => {
    const res = await request
      .get('/products?status=bad')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(400);
  });

  it('returns 400 for an invalid type query value', async () => {
    const res = await request
      .get('/products?type=bad')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(400);
  });

  it('returns 400 for an invalid enrollment_status query value', async () => {
    const res = await request
      .get('/products?enrollment_status=bad')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(400);
  });

  it('returns only active charges when ?status=active', async () => {
    const res = await request
      .get('/products?status=active')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.every((c: { status: string }) => c.status === 'active')).toBe(true);
  });

  it('returns only inactive charges when ?status=inactive', async () => {
    const res = await request
      .get('/products?status=inactive')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.every((c: { status: string }) => c.status === 'inactive')).toBe(true);
  });

  it('charge moves to ?status=inactive after deactivate endpoint', async () => {
    if (!activeChargeId) return;

    const deactivate = await request
      .post(`/products/${activeChargeId}/deactivate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(deactivate.status).toBe(200);
    expect(deactivate.body.status).toBe('inactive');

    const after = await request
      .get('/products?status=inactive')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(after.status).toBe(200);
    const ids = (after.body as Array<{ id: number }>).map((c) => c.id);
    expect(ids).toContain(activeChargeId);
  });
});

// ─── PUT /products/:id ─────────────────────────────────────────────────────

describe('PUT /products/:id', () => {
  let gymAdmin: string;    // TEST_USER_ID = admin here → PUT allowed
  let gymAccountant: string; // TEST_USER_ID = accountant here → PUT blocked by requireRole
  let gymOther: string;    // used as cross-gym isolation source

  beforeAll(async () => {
    gymAdmin = await createTestGym('Charges PUT Admin Gym');
    await createTestMembership(gymAdmin, 'admin');
    await seedProducts(gymAdmin);

    gymAccountant = await createTestGym('Charges PUT Accountant Gym');
    await createTestMembership(gymAccountant, 'accountant');
    await seedProducts(gymAccountant);

    gymOther = await createTestGym('Charges PUT Other Gym');
    await createTestMembership(gymOther, 'admin');
    await seedProducts(gymOther);
  });

  it('returns 403 for accountant role (FINANCIALS access granted but requireRole("admin") blocks PUT)', async () => {
    const chargeId = await firstChargeId(gymAccountant);
    if (!chargeId) return; // no is_product rows in this DB — skip gracefully

    const res = await request
      .put(`/products/${chargeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymAccountant)
      .send({ amount: 9.99, billing_frequency: 'month', availability: 'available' });
    expect(res.status).toBe(403);
  });

  it('returns 200 for admin and reflects updated values in the response', async () => {
    const chargeId = await firstChargeId(gymAdmin);
    if (!chargeId) return; // no is_product rows in this DB — skip gracefully

    const payload = {
      amount: 49.99,
      billing_frequency: 'month',
      status: 'active',
      notes: 'Updated by test',
    };

    const res = await request
      .put(`/products/${chargeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymAdmin)
      .send(payload);

    expect(res.status).toBe(200);
    expect(res.body.id).toBe(chargeId);
    expect(parseFloat(res.body.amount)).toBeCloseTo(49.99, 2);
    expect(res.body.billing_frequency).toBe('month');
    expect(res.body.status).toBe('active');
    expect(res.body.notes).toBe('Updated by test');
  });

  it('accepts billing_frequency = four_weeks on update', async () => {
    const chargeId = await firstChargeId(gymAdmin);
    if (!chargeId) return; // no is_product rows in this DB — skip gracefully

    const res = await request
      .put(`/products/${chargeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymAdmin)
      .send({ billing_frequency: 'four_weeks' });
    expect(res.status).toBe(200);
    expect(res.body.billing_frequency).toBe('four_weeks');
  });

  it('returns 404 when the charge belongs to a different gym (cross-gym isolation on write)', async () => {
    // chargeId comes from gymOther; request scoped to gymAdmin → WHERE id = ? AND gym_id = ? → 0 rows
    const chargeId = await firstChargeId(gymOther);
    if (!chargeId) return; // no is_product rows in this DB — skip gracefully

    const res = await request
      .put(`/products/${chargeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymAdmin)
      .send({ amount: 1.0 });
    expect(res.status).toBe(404);
  });
});

// ─── enrollment_status ────────────────────────────────────────────────────────

describe('Product enrollment_status', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Charges Enrollment Gym');
    await createTestMembership(gymId, 'admin');
    await seedProducts(gymId);
  });

  it('defaults new custom items to enrollment_status = public', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Public By Default', type: 'fee', amount: 10 });
    expect(res.status).toBe(201);
    expect(res.body.enrollment_status).toBe('public');
  });

  it('creates a custom item with an explicit enrollment_status = staff_only', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Internal Only Item', type: 'fee', amount: 10, enrollment_status: 'staff_only' });
    expect(res.status).toBe(201);
    expect(res.body.enrollment_status).toBe('staff_only');
  });

  it('returns 400 for an invalid enrollment_status on create', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Bad Enrollment', type: 'fee', enrollment_status: 'members_only' });
    expect(res.status).toBe(400);
  });

  it('returns 400 for an invalid enrollment_status on update', async () => {
    const chargeId = await firstChargeId(gymId);
    if (!chargeId) return; // no is_product rows in this DB — skip gracefully

    const res = await request
      .put(`/products/${chargeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ enrollment_status: 'members_only' });
    expect(res.status).toBe(400);
  });

  it('updates enrollment_status to staff_only and back to public independently of status', async () => {
    const chargeId = await firstChargeId(gymId);
    if (!chargeId) return; // no is_product rows in this DB — skip gracefully

    const toStaffOnly = await request
      .put(`/products/${chargeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ status: 'active', enrollment_status: 'staff_only' });
    expect(toStaffOnly.status).toBe(200);
    expect(toStaffOnly.body.status).toBe('active');
    expect(toStaffOnly.body.enrollment_status).toBe('staff_only');

    const backToPublic = await request
      .put(`/products/${chargeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ enrollment_status: 'public' });
    expect(backToPublic.status).toBe(200);
    expect(backToPublic.body.enrollment_status).toBe('public');
    // status is left untouched by the enrollment_status-only update
    expect(backToPublic.body.status).toBe('active');
  });

  it('filters by ?enrollment_status=staff_only', async () => {
    const chargeId = await firstChargeId(gymId);
    if (!chargeId) return; // no is_product rows in this DB — skip gracefully

    await request
      .put(`/products/${chargeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ enrollment_status: 'staff_only' });

    const res = await request
      .get('/products?enrollment_status=staff_only')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.every((c: { enrollment_status: string }) => c.enrollment_status === 'staff_only')).toBe(true);
    expect((res.body as Array<{ id: number }>).map((c) => c.id)).toContain(chargeId);
  });

  it('deactivating an item does not change its enrollment_status', async () => {
    const chargeId = await firstChargeId(gymId);
    if (!chargeId) return; // no is_product rows in this DB — skip gracefully

    await request
      .put(`/products/${chargeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ status: 'active', enrollment_status: 'public' });

    const deactivate = await request
      .post(`/products/${chargeId}/deactivate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(deactivate.status).toBe(200);
    expect(deactivate.body.status).toBe('inactive');
    expect(deactivate.body.enrollment_status).toBe('public');
  });
});

// ─── POST /products — create custom product ─────────────────────────

describe('POST /products', () => {
  let gymId: string;
  // #4557: a sessions Product is created with a Professional Service linked.
  let psId: number;

  beforeAll(async () => {
    gymId = await createTestGym('Charges POST Gym');
    await createTestMembership(gymId, 'admin');
    psId = await createProfessionalService(gymId, 'POST Gym Training');
  });

  it('returns 400 when name is missing', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ type: 'fee', amount: 10 });
    expect(res.status).toBe(400);
  });

  it('returns 400 when type is missing', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Test Item' });
    expect(res.status).toBe(400);
  });

  it('returns 400 when units is not a positive integer', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Bad Units', type: 'sessions', units: -5 });
    expect(res.status).toBe(400);
  });

  it('creates a custom product and returns 201 with is_system = 0', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({
        name: 'Custom Fee',
        type: 'fee',
        amount: 25.0,
        billing_frequency: 'month',
        description: 'A custom test fee',
      });
    expect(res.status).toBe(201);
    expect(res.body.name).toBe('Custom Fee');
    expect(res.body.type).toBe('fee');
    expect(res.body.is_system).toBe(0);
    expect(parseFloat(res.body.amount)).toBeCloseTo(25.0, 2);
  });

  it('creates a sessions item with units', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Session Pack 10', type: 'sessions', units: 10, amount: 90, professional_service_ids: [psId] });
    expect(res.status).toBe(201);
    expect(res.body.units).toBe(10);
    expect(res.body.type).toBe('sessions');
  });

  it('creates an item with billing_frequency = four_weeks', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: '4-Week Package', type: 'sessions', units: 10, amount: 90, billing_frequency: 'four_weeks', professional_service_ids: [psId] });
    expect(res.status).toBe(201);
    expect(res.body.billing_frequency).toBe('four_weeks');
  });

  it('returns 400 for an invalid billing_frequency', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Bad Frequency', type: 'fee', amount: 10, billing_frequency: 'fortnight' });
    expect(res.status).toBe(400);
  });

  // #821: 'week' left the product surface. It is still a value the column may
  // hold (migration 123's CHECK is untouched, so rows written before the ticket
  // stay valid), but no new item may be created on it.
  it('returns 400 for billing_frequency = week and writes nothing', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Weekly Locker', type: 'service', amount: 5, billing_frequency: 'week' });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('no longer offered');
    const { rows } = await db.query(
      'SELECT id FROM products WHERE gym_id = ? AND name = ?',
      [gymId, 'Weekly Locker'],
    );
    expect(rows).toHaveLength(0);
  });

  // #945: 'per_session' left the product surface for the reason 'week' did —
  // a session package's size is its Units and its frequency is when the whole
  // package is billed, so "Per Session" names a usage-based model the Product
  // Item does not have.
  it('returns 400 for billing_frequency = per_session and writes nothing', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'PT Per Session', type: 'sessions', units: 10, amount: 500, billing_frequency: 'per_session' });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('no longer offered');
    const { rows } = await db.query(
      'SELECT id FROM products WHERE gym_id = ? AND name = ?',
      [gymId, 'PT Per Session'],
    );
    expect(rows).toHaveLength(0);
  });

  // #945 §4: the Sessions model itself is untouched — the package the ticket's
  // own example describes is still exactly what a gym creates.
  it('creates the ticket\'s 10-session package on billing_frequency = once', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Personal Training Package', type: 'sessions', units: 10, amount: 500, billing_frequency: 'once', professional_service_ids: [psId] });
    expect(res.status).toBe(201);
    expect(res.body.type).toBe('sessions');
    expect(res.body.units).toBe(10);
    expect(parseFloat(res.body.amount)).toBeCloseTo(500, 2);
    expect(res.body.billing_frequency).toBe('once');
    expect(res.body.benefit_category).toBe('session');
  });

  it('creates an item on each offered billing_frequency', async () => {
    for (const freq of ['once', 'four_weeks', 'month', 'year']) {
      const res = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: `Offered ${freq}`, type: 'service', amount: 10, billing_frequency: freq });
      expect(res.status).toBe(201);
      expect(res.body.billing_frequency).toBe(freq);
    }
  });
});

// ─── #821 — a Product stored on the retired 'week' frequency ──────────────

describe('#821 legacy week frequency', () => {
  let gymId: string;
  let weeklyId: number;
  let monthlyId: number;

  beforeAll(async () => {
    gymId = await createTestGym();
    await createTestMembership(gymId, 'admin');
    // Written directly, the way a pre-#821 item exists in a real gym: the API
    // refuses to create one now, which is the point of the ticket.
    const weekly = await db.query(
      `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, enrollment_status, is_system)
       VALUES (?, 'Legacy Weekly Locker', 'service', 5.00, 'EUR', 'week', 'active', 'public', 0)`,
      [gymId],
    );
    weeklyId = weekly.insertId as number;
    const monthly = await db.query(
      `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, enrollment_status, is_system)
       VALUES (?, 'Monthly Locker', 'service', 20.00, 'EUR', 'month', 'active', 'public', 0)`,
      [gymId],
    );
    monthlyId = monthly.insertId as number;
  });

  const put = (id: number, body: Record<string, unknown>) => request
    .put(`/products/${id}`)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId)
    .send(body);

  it('still reads the stored frequency back', async () => {
    const res = await request
      .get(`/products/${weeklyId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.billing_frequency).toBe('week');
  });

  it('still classifies it as a periodical benefit', async () => {
    const res = await request
      .get(`/products/${weeklyId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.body.benefit_category).toBe('periodical');
  });

  it('lets another field be edited with the frequency submitted back unchanged', async () => {
    const res = await put(weeklyId, { name: 'Legacy Weekly Locker', amount: 6.5, billing_frequency: 'week' });
    expect(res.status).toBe(200);
    expect(res.body.billing_frequency).toBe('week');
    expect(parseFloat(res.body.amount)).toBeCloseTo(6.5, 2);
  });

  it('lets it move onto an offered frequency', async () => {
    const res = await put(weeklyId, { name: 'Legacy Weekly Locker', billing_frequency: 'four_weeks' });
    expect(res.status).toBe(200);
    expect(res.body.billing_frequency).toBe('four_weeks');
    // …and cannot come back once it has moved.
    const back = await put(weeklyId, { name: 'Legacy Weekly Locker', billing_frequency: 'week' });
    expect(back.status).toBe(400);
    expect(back.body.error).toContain('no longer offered');
    const { rows } = await db.query(
      'SELECT billing_frequency FROM products WHERE id = ?', [weeklyId],
    );
    expect(rows[0].billing_frequency).toBe('four_weeks');
  });

  it('refuses to move an item that never was weekly onto week', async () => {
    const res = await put(monthlyId, { name: 'Monthly Locker', billing_frequency: 'week' });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('no longer offered');
    const { rows } = await db.query(
      'SELECT billing_frequency FROM products WHERE id = ?', [monthlyId],
    );
    expect(rows[0].billing_frequency).toBe('month');
  });

  it('duplicates a weekly item faithfully, frequency included', async () => {
    const legacy = await db.query(
      `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, enrollment_status, is_system)
       VALUES (?, 'Weekly To Duplicate', 'service', 7.00, 'EUR', 'week', 'active', 'public', 0)`,
      [gymId],
    );
    const res = await request
      .post(`/products/${legacy.insertId}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(201);
    expect(res.body.billing_frequency).toBe('week');
  });
});

// ─── #945 — a Product stored on the retired 'per_session' frequency ───────
//
// The same shape as the #821 block above, because it is the same rule: the
// value is retired from the product surface, not deleted from the data. What
// differs is that #945 deliberately does **no** backfill — a per-session item
// bills exactly like a `once` one today (`cadenceForProduct()` gives
// neither a schedule), but what the gym meant by it is not knowable from the
// row, so the ticket's §3 "flag the value for correction rather than guessing"
// applies and the row keeps its value until someone edits it.

describe('#945 legacy per_session frequency', () => {
  let gymId: string;
  let perSessionId: number;
  let onceId: number;

  beforeAll(async () => {
    gymId = await createTestGym();
    await createTestMembership(gymId, 'admin');
    // Written directly, the way a pre-#945 item exists in a real gym: the API
    // refuses to create one now, which is the point of the ticket.
    const perSession = await db.query(
      `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, enrollment_status, is_system)
       VALUES (?, 'Legacy PT Pack', 'sessions', 10, 500.00, 'EUR', 'per_session', 'active', 'public', 0)`,
      [gymId],
    );
    perSessionId = perSession.insertId as number;
    const once = await db.query(
      `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, enrollment_status, is_system)
       VALUES (?, 'Once PT Pack', 'sessions', 5, 250.00, 'EUR', 'once', 'active', 'public', 0)`,
      [gymId],
    );
    onceId = once.insertId as number;
  });

  const put = (id: number, body: Record<string, unknown>) => request
    .put(`/products/${id}`)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId)
    .send(body);

  const get = (id: number) => request
    .get(`/products/${id}`)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId);

  it('still reads the stored frequency back', async () => {
    const res = await get(perSessionId);
    expect(res.status).toBe(200);
    expect(res.body.billing_frequency).toBe('per_session');
  });

  it('keeps its units and its price — nothing was migrated', async () => {
    const { rows } = await db.query(
      'SELECT billing_frequency, units, amount FROM products WHERE id = ?', [perSessionId],
    );
    expect(rows[0].billing_frequency).toBe('per_session');
    expect(rows[0].units).toBe(10);
    expect(parseFloat(rows[0].amount)).toBeCloseTo(500, 2);
  });

  it('still classifies as a session benefit', async () => {
    const res = await get(perSessionId);
    expect(res.body.benefit_category).toBe('session');
  });

  /** A fresh pre-#945 row, so the mutating cases below do not depend on order. */
  const newLegacyItem = async (name: string): Promise<number> => {
    const { insertId } = await db.query(
      `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, enrollment_status, is_system)
       VALUES (?, ?, 'sessions', 10, 500.00, 'EUR', 'per_session', 'active', 'public', 0)`,
      [gymId, name],
    );
    return insertId as number;
  };

  it('lets another field be edited with the frequency submitted back unchanged', async () => {
    const id = await newLegacyItem(`Legacy PT Edit ${Date.now()}`);
    const res = await put(id, { name: 'Legacy PT Edited', amount: 550, billing_frequency: 'per_session' });
    expect(res.status).toBe(200);
    expect(res.body.billing_frequency).toBe('per_session');
    expect(parseFloat(res.body.amount)).toBeCloseTo(550, 2);
  });

  it('duplicates it faithfully, frequency included', async () => {
    const id = await newLegacyItem(`Legacy PT Duplicate ${Date.now()}`);
    const res = await request
      .post(`/products/${id}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(201);
    expect(res.body.billing_frequency).toBe('per_session');
  });

  it('lets it be corrected to Once, which changes no benefit section', async () => {
    const id = await newLegacyItem(`Legacy PT Correct ${Date.now()}`);
    const before = await get(id);
    const res = await put(id, { name: 'Legacy PT Corrected', billing_frequency: 'once' });
    expect(res.status).toBe(200);
    expect(res.body.billing_frequency).toBe('once');
    expect(res.body.benefit_category).toBe(before.body.benefit_category);
    // …and cannot come back once it has moved.
    const back = await put(id, { name: 'Legacy PT Corrected', billing_frequency: 'per_session' });
    expect(back.status).toBe(400);
    expect(back.body.error).toContain('no longer offered');
    const { rows } = await db.query(
      'SELECT billing_frequency FROM products WHERE id = ?', [id],
    );
    expect(rows[0].billing_frequency).toBe('once');
  });

  // Pre-existing route behaviour, pinned here so #945 is not read as having
  // changed it: `PUT /products/:id` assigns `billing_frequency` directly
  // rather than COALESCE-ing it (exactly as it does `amount`), so a request
  // that omits the field **clears** the column. That is the dropdown's `—`,
  // which the rule allows — it is not a legacy value being coerced to
  // something else — and the editor always submits the frequency back, which
  // is what keeps a legacy item's value where it is.
  it('clears the frequency when a write omits it, as it always has', async () => {
    const id = await newLegacyItem(`Legacy PT Omitted ${Date.now()}`);
    const res = await put(id, { name: 'Legacy PT Omitted', notes: 'bought in 2024' });
    expect(res.status).toBe(200);
    expect(res.body.notes).toBe('bought in 2024');
    expect(res.body.billing_frequency).toBeNull();
  });

  it('refuses to move an item that never was per-session onto it', async () => {
    const res = await put(onceId, { name: 'Once PT Pack', billing_frequency: 'per_session' });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('no longer offered');
    const { rows } = await db.query(
      'SELECT billing_frequency FROM products WHERE id = ?', [onceId],
    );
    expect(rows[0].billing_frequency).toBe('once');
  });

  it('names the four offered values in the refusal, and neither retired one', async () => {
    const res = await put(onceId, { name: 'Once PT Pack', billing_frequency: 'fortnight' });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('billing_frequency must be one of: once, four_weeks, month, year');
  });
});

// ─── DELETE /products/:id — soft-delete custom items ──────────────────────

describe('DELETE /products/:id', () => {
  let gymId: string;
  let gymOther: string;
  let systemChargeId: number | undefined;
  let customChargeId: number | undefined;

  beforeAll(async () => {
    gymId = await createTestGym('Charges DELETE Gym');
    await createTestMembership(gymId, 'admin');
    await seedProducts(gymId);
    systemChargeId = await firstChargeId(gymId);

    gymOther = await createTestGym('Charges DELETE Other Gym');
    await createTestMembership(gymOther, 'admin');

    // Create a custom item to test soft-delete
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Deletable Item', type: 'service', amount: 5 });
    customChargeId = res.body?.id;
  });

  it('returns 403 when attempting to delete a system item', async () => {
    if (!systemChargeId) return;
    const res = await request
      .delete(`/products/${systemChargeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(403);
  });

  it('returns 404 when charge belongs to a different gym (cross-gym isolation)', async () => {
    if (!customChargeId) return;
    const res = await request
      .delete(`/products/${customChargeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymOther);
    expect(res.status).toBe(404);
  });

  it('soft-deletes a custom item and returns 204', async () => {
    if (!customChargeId) return;
    const res = await request
      .delete(`/products/${customChargeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(204);
  });

  it('deleted item is hidden from GET / list', async () => {
    if (!customChargeId) return;
    const res = await request
      .get('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    const ids = (res.body as Array<{ id: number }>).map((c) => c.id);
    expect(ids).not.toContain(customChargeId);
  });

  it('deleted item is still accessible by GET /:id (Recycle Bin access)', async () => {
    if (!customChargeId) return;
    const res = await request
      .get(`/products/${customChargeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(200);
    expect(res.body.deleted_at).not.toBeNull();
  });

  it('returns 404 on second delete attempt (already soft-deleted)', async () => {
    if (!customChargeId) return;
    const res = await request
      .delete(`/products/${customChargeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });
});

// ─── Computed tax fields ───────────────────────────────────────────────────────

describe('GET /products — computed price fields', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Tax Fields Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('returns amount_incl_tax and amount_excl_tax for inclusive tax_behavior', async () => {
    // Create a custom item with amount=100 and inclusive tax (no explicit tax_rate_id — null → no rate)
    const create = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Tax Test Item', type: 'fee', amount: 100, tax_behavior: 'inclusive' });
    expect(create.status).toBe(201);
    // With no tax_rate_id, applied_tax_rate is null → incl/excl amounts are also null
    expect(create.body.tax_behavior).toBe('inclusive');
    expect(create.body.applied_tax_rate).toBeNull();
    expect(create.body.amount_incl_tax).toBeNull();
    expect(create.body.amount_excl_tax).toBeNull();
  });

  it('returns 400 for invalid tax_behavior', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Bad Behavior', type: 'fee', tax_behavior: 'bad' });
    expect(res.status).toBe(400);
  });
});

// ─── benefit_category (#550) ────────────────────────────────────────────────────
// Server-computed via classifyProduct() (api/src/domain/productClassification.ts)
// — the single source of truth Promotions' Session/One-off/Periodical Benefit
// pickers group by, instead of re-deriving the type/frequency rules client-side.

describe('GET /products — benefit_category', () => {
  let gymId: string;
  let psId: number;

  beforeAll(async () => {
    gymId = await createTestGym('Benefit Category Gym');
    await createTestMembership(gymId, 'admin');
    psId = await createProfessionalService(gymId, 'Benefit Category Training');
  });

  it('classifies a Sessions-type item as session', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'BC Group Class', type: 'sessions', professional_service_ids: [psId] });
    expect(res.status).toBe(201);
    expect(res.body.benefit_category).toBe('session');
  });

  it('classifies a non-Sessions item with a recurring frequency as periodical', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'BC Locker Rental', type: 'service', billing_frequency: 'month' });
    expect(res.status).toBe(201);
    expect(res.body.benefit_category).toBe('periodical');
  });

  it('classifies a non-Sessions item with a non-recurring (or no) frequency as oneoff', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'BC Registration Fee', type: 'fee' });
    expect(res.status).toBe(201);
    expect(res.body.benefit_category).toBe('oneoff');
  });

  it('includes benefit_category on GET /products list and GET /:id', async () => {
    const created = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'BC List Item', type: 'sessions', professional_service_ids: [psId] });
    expect(created.status).toBe(201);

    const list = await request
      .get('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(list.status).toBe(200);
    const row = list.body.find((r: any) => r.id === created.body.id);
    expect(row?.benefit_category).toBe('session');

    const single = await request
      .get(`/products/${created.body.id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(single.status).toBe(200);
    expect(single.body.benefit_category).toBe('session');
  });
});

// ─── Editing tax_rate_id (#368) ─────────────────────────────────────────────────

describe('POST /products — tax_rate_id validation', () => {
  let gymId: string;
  let otherGymId: string;
  let taxRateId: number;
  let otherGymTaxRateId: number;

  beforeAll(async () => {
    gymId = await createTestGym('Tax Rate Create Gym');
    await createTestMembership(gymId, 'admin');
    taxRateId = await createTaxRate(gymId, 'VAT 21%', 21);

    otherGymId = await createTestGym('Tax Rate Other Gym');
    await createTestMembership(otherGymId, 'admin');
    otherGymTaxRateId = await createTaxRate(otherGymId, 'VAT 10%', 10);
  });

  it('creates an item with a valid tax_rate_id and computes tax fields', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Taxed Item', type: 'fee', amount: 121, tax_behavior: 'inclusive', tax_rate_id: taxRateId });
    expect(res.status).toBe(201);
    expect(res.body.tax_rate_id).toBe(taxRateId);
    expect(res.body.applied_tax_rate).toBe(21);
    expect(res.body.amount_excl_tax).toBeCloseTo(100, 2);
    expect(res.body.amount_incl_tax).toBeCloseTo(121, 2);
  });

  it('returns 400 for a tax_rate_id that does not exist', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Bad Tax Item', type: 'fee', amount: 10, tax_rate_id: 999999 });
    expect(res.status).toBe(400);
  });

  it('returns 400 for a tax_rate_id belonging to another gym (tenant isolation)', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Cross Gym Tax Item', type: 'fee', amount: 10, tax_rate_id: otherGymTaxRateId });
    expect(res.status).toBe(400);
  });
});

describe('PUT /products/:id — tax_rate_id validation', () => {
  let gymId: string;
  let otherGymId: string;
  let itemId: number;
  let taxRateId: number;
  let otherGymTaxRateId: number;

  beforeAll(async () => {
    gymId = await createTestGym('Tax Rate Edit Gym');
    await createTestMembership(gymId, 'admin');
    taxRateId = await createTaxRate(gymId, 'VAT 21%', 21);

    otherGymId = await createTestGym('Tax Rate Edit Other Gym');
    await createTestMembership(otherGymId, 'admin');
    otherGymTaxRateId = await createTaxRate(otherGymId, 'VAT 10%', 10);

    const create = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Editable Tax Item', type: 'fee', amount: 100 });
    itemId = create.body.id;
  });

  it('updates the tax_rate_id and returns the recomputed tax fields', async () => {
    // PUT overwrites amount unconditionally when the field is omitted (matches
    // real frontend usage, which always submits the full form), so it must be
    // resent here alongside the fields under test.
    const res = await request
      .put(`/products/${itemId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ amount: 100, tax_rate_id: taxRateId, tax_behavior: 'exclusive' });
    expect(res.status).toBe(200);
    expect(res.body.tax_rate_id).toBe(taxRateId);
    expect(res.body.applied_tax_rate).toBe(21);
    expect(res.body.amount_excl_tax).toBeCloseTo(100, 2);
    expect(res.body.amount_incl_tax).toBeCloseTo(121, 2);
  });

  it('returns 400 when updating to a tax_rate_id that does not exist', async () => {
    const res = await request
      .put(`/products/${itemId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ tax_rate_id: 999999 });
    expect(res.status).toBe(400);
  });

  it('returns 400 when updating to a tax_rate_id belonging to another gym', async () => {
    const res = await request
      .put(`/products/${itemId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ tax_rate_id: otherGymTaxRateId });
    expect(res.status).toBe(400);
  });
});

// ─── POST /products/:id/duplicate (#545) ───────────────────────────────

describe('POST /products/:id/duplicate', () => {
  let gymId: string;
  let gymOther: string;
  let gymAccountant: string;
  let customSourceId: number;
  let systemSourceId: number | undefined;

  beforeAll(async () => {
    gymId = await createTestGym('Charges Duplicate Gym');
    await createTestMembership(gymId, 'admin');
    await seedProducts(gymId);
    systemSourceId = await firstChargeId(gymId);

    gymOther = await createTestGym('Charges Duplicate Other Gym');
    await createTestMembership(gymOther, 'admin');
    await seedProducts(gymOther);

    gymAccountant = await createTestGym('Charges Duplicate Accountant Gym');
    await createTestMembership(gymAccountant, 'accountant');
    const psId = await createProfessionalService(gymId, 'Duplicate Gym Training');

    const create = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({
        name: 'Original Custom Item',
        type: 'sessions',
        units: 10,
        description: 'Ten-session pack',
        amount: 150,
        billing_frequency: 'once',
        status: 'active',
        enrollment_status: 'staff_only',
        notes: 'Internal notes',
        package_information: 'Valid for 90 days',
        validity_days: 90,
        professional_service_ids: [psId],
      });
    expect(create.status).toBe(201);
    customSourceId = create.body.id;
  });

  it('returns 401 without auth', async () => {
    const res = await request.post(`/products/${customSourceId}/duplicate`).set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it('returns 403 for a non-admin role', async () => {
    const chargeId = await firstChargeId(gymAccountant);
    if (!chargeId) return; // no is_product rows in this DB — skip gracefully
    const res = await request
      .post(`/products/${chargeId}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymAccountant);
    expect(res.status).toBe(403);
  });

  it('returns 404 when the source item belongs to a different gym (tenant isolation)', async () => {
    const res = await request
      .post(`/products/${customSourceId}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymOther);
    expect(res.status).toBe(404);
  });

  it('returns 404 for a non-existent source item', async () => {
    const res = await request
      .post('/products/999999/duplicate')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(404);
  });

  it('duplicates a custom item: new id, "Copy of" name, copied fields, original unchanged', async () => {
    const dup = await request
      .post(`/products/${customSourceId}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(dup.status).toBe(201);

    // New unique id, not the source's.
    expect(dup.body.id).not.toBe(customSourceId);
    // Duplicate-name convention.
    expect(dup.body.name).toBe('Copy of Original Custom Item');
    // Current gym/tenant, current user as creator.
    expect(dup.body.gym_id).toBe(gymId);
    expect(dup.body.created_by).toBe('Test User');
    // Always created as a custom item.
    expect(dup.body.is_system).toBe(0);
    // Copied configuration fields, including status/enrollment visibility.
    expect(dup.body.type).toBe('sessions');
    expect(dup.body.units).toBe(10);
    expect(dup.body.description).toBe('Ten-session pack');
    expect(parseFloat(dup.body.amount)).toBeCloseTo(150, 2);
    expect(dup.body.billing_frequency).toBe('once');
    expect(dup.body.status).toBe('active');
    expect(dup.body.enrollment_status).toBe('staff_only');
    expect(dup.body.notes).toBe('Internal notes');
    expect(dup.body.package_information).toBe('Valid for 90 days');
    expect(dup.body.validity_days).toBe(90);

    // Original item is completely unchanged.
    const original = await request
      .get(`/products/${customSourceId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(original.status).toBe(200);
    expect(original.body.name).toBe('Original Custom Item');
    expect(original.body.id).toBe(customSourceId);
  });

  it('duplicating a system item creates an independent custom item, leaving the system item untouched', async () => {
    if (!systemSourceId) return; // no is_product rows in this DB — skip gracefully

    const dup = await request
      .post(`/products/${systemSourceId}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(dup.status).toBe(201);
    expect(dup.body.id).not.toBe(systemSourceId);
    expect(dup.body.is_system).toBe(0);

    const original = await request
      .get(`/products/${systemSourceId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(original.body.is_system).toBe(1);
    expect(original.body.id).toBe(systemSourceId);
  });

  it('does not carry over historical/transactional linkage (charge_type_id, class_package_id) from the source', async () => {
    const dup = await request
      .post(`/products/${customSourceId}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(dup.status).toBe(201);
    const { rows } = await db.query<{ charge_type_id: number | null; class_package_id: number | null }>(
      'SELECT charge_type_id, class_package_id FROM products WHERE id = ?',
      [dup.body.id],
    );
    expect(rows[0].charge_type_id).toBeNull();
    expect(rows[0].class_package_id).toBeNull();
  });

  it('duplicating twice does not mutate the original and produces two independent rows', async () => {
    const first = await request
      .post(`/products/${customSourceId}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    const second = await request
      .post(`/products/${customSourceId}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(first.body.id).not.toBe(second.body.id);

    const original = await request
      .get(`/products/${customSourceId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(original.body.name).toBe('Original Custom Item');
  });
});

// ─── #546: Professional Services linkage on Session-type Products ────────

describe('Products — Professional Services linkage (#546)', () => {
  let gymId: string;
  let otherGymId: string;
  let psOne: number;
  let psTwo: number;
  let psInOtherGym: number;

  beforeAll(async () => {
    gymId = await createTestGym('Charges PS Gym');
    await createTestMembership(gymId, 'admin');
    psOne = await createProfessionalService(gymId, 'Personal Training');
    psTwo = await createProfessionalService(gymId, 'Physiotherapy Session');

    otherGymId = await createTestGym('Charges PS Other Gym');
    await createTestMembership(otherGymId, 'admin');
    psInOtherGym = await createProfessionalService(otherGymId, 'Other Gym Service');
  });

  // ── create ────────────────────────────────────────────────────────────────

  it('creates a sessions item with a single linked Professional Service', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'PT Single Session', type: 'sessions', units: 1, professional_service_ids: [psOne] });
    expect(res.status).toBe(201);
    expect(res.body.professional_services).toHaveLength(1);
    expect(res.body.professional_services.map((s: any) => s.id)).toEqual([psOne]);
  });

  it('rejects a sessions item with more than one Professional Service (#1827)', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Mixed Session Pack', type: 'sessions', units: 10, professional_service_ids: [psOne, psTwo] });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/at most one/);
  });

  // #4557 (replaces #546 requirement 14): a sessions Product needs a Professional Service.
  it('refuses a sessions item with no Professional Service selected and writes nothing', async () => {
    for (const [name, links] of [['Unassigned Session Pack', undefined], ['Empty Session Pack', []]] as const) {
      const res = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name, type: 'sessions', units: 5, professional_service_ids: links });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe('professional_service_required');
      const { rows } = await db.query('SELECT id FROM products WHERE gym_id = ? AND name = ?', [gymId, name]);
      expect(rows).toHaveLength(0);
    }
  });

  it('ignores professional_service_ids for a non-sessions type (field not applicable)', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Merch Item', type: 'merchandise', professional_service_ids: [psOne] });
    expect(res.status).toBe(201);
    expect(res.body.professional_services).toEqual([]);
  });

  it('returns 400 when a professional_service_id belongs to another gym (tenant isolation)', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Cross Tenant Attempt', type: 'sessions', professional_service_ids: [psInOtherGym] });
    expect(res.status).toBe(400);
  });

  it('returns 400 for a non-existent professional_service_id', async () => {
    const res = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Bogus PS Id', type: 'sessions', professional_service_ids: [9999999] });
    expect(res.status).toBe(400);
  });

  // ── read ──────────────────────────────────────────────────────────────────

  it('includes professional_services on GET /products list', async () => {
    const created = await request
      .post('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId)
      .send({ name: 'Listed Session Item', type: 'sessions', professional_service_ids: [psOne] });
    expect(created.status).toBe(201);

    const list = await request
      .get('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(list.status).toBe(200);
    const row = (list.body as Array<{ id: number; professional_services: Array<{ id: number }> }>)
      .find((r) => r.id === created.body.id);
    expect(row?.professional_services.map((s) => s.id)).toEqual([psOne]);
  });

  it('does not include another gym\'s Professional Service data (no cross-tenant leakage)', async () => {
    const res = await request
      .get('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', otherGymId);
    expect(res.status).toBe(200);
    const ids = (res.body as Array<{ professional_services: Array<{ id: number }> }>)
      .flatMap((r) => r.professional_services.map((s) => s.id));
    expect(ids).not.toContain(psOne);
    expect(ids).not.toContain(psTwo);
  });

  // ── edit (add/remove) ────────────────────────────────────────────────────

  describe('editing selections on an existing Session item', () => {
    let itemId: number;

    beforeAll(async () => {
      const created = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: 'Editable Session Item', type: 'sessions', professional_service_ids: [psOne] });
      itemId = created.body.id;
    });

    it('loads the currently selected Professional Services on GET /:id', async () => {
      const res = await request
        .get(`/products/${itemId}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);
      expect(res.status).toBe(200);
      expect(res.body.professional_services.map((s: any) => s.id)).toEqual([psOne]);
    });

    it('rejects adding a second Professional Service via PUT (#1827)', async () => {
      const res = await request
        .put(`/products/${itemId}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ professional_service_ids: [psOne, psTwo] });
      expect(res.status).toBe(400);
    });

    it('keeps a legacy multi-service product editable while the stored set is sent back unchanged (#1827)', async () => {
      const created = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: 'Legacy Multi Service', type: 'sessions', professional_service_ids: [psOne] });
      await db.query(
        'INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
        [gymId, created.body.id, psTwo],
      );
      const same = await request
        .put(`/products/${created.body.id}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ professional_service_ids: [psOne, psTwo] });
      expect(same.status).toBe(200);
      const narrowed = await request
        .put(`/products/${created.body.id}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ professional_service_ids: [psTwo] });
      expect(narrowed.status).toBe(200);
      expect(narrowed.body.professional_services.map((s: any) => s.id)).toEqual([psTwo]);
    });

    it('removes a Professional Service via PUT (replace-all semantics)', async () => {
      const res = await request
        .put(`/products/${itemId}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ professional_service_ids: [psTwo] });
      expect(res.status).toBe(200);
      expect(res.body.professional_services.map((s: any) => s.id)).toEqual([psTwo]);
    });

    it('leaves selections untouched when a PUT omits professional_service_ids entirely', async () => {
      const res = await request
        .put(`/products/${itemId}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ notes: 'unrelated update' });
      expect(res.status).toBe(200);
      expect(res.body.professional_services.map((s: any) => s.id)).toEqual([psTwo]);
    });

    it('returns 400 and leaves selections unchanged when PUT sends a cross-tenant professional_service_id', async () => {
      const res = await request
        .put(`/products/${itemId}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ professional_service_ids: [psInOtherGym] });
      expect(res.status).toBe(400);

      const after = await request
        .get(`/products/${itemId}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);
      expect(after.body.professional_services.map((s: any) => s.id)).toEqual([psTwo]);
    });
  });

  // ── type changes ─────────────────────────────────────────────────────────

  describe('type changes', () => {
    it('clears linked Professional Services when type changes away from sessions', async () => {
      const created = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: 'Session To Fee', type: 'sessions', professional_service_ids: [psOne] });
      expect(created.body.professional_services).toHaveLength(1);

      const res = await request
        .put(`/products/${created.body.id}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ type: 'fee' });
      expect(res.status).toBe(200);
      expect(res.body.type).toBe('fee');
      expect(res.body.professional_services).toEqual([]);

      const { rows } = await db.query(
        'SELECT COUNT(*) AS cnt FROM product_professional_services WHERE product_id = ?',
        [created.body.id],
      );
      expect(rows[0].cnt).toBe(0);
    });

    it('does not persist professional_service_ids sent alongside a non-sessions type change', async () => {
      const created = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: 'Fee Item For Type Change', type: 'fee' });

      const res = await request
        .put(`/products/${created.body.id}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ type: 'merchandise', professional_service_ids: [psOne] });
      expect(res.status).toBe(200);
      expect(res.body.professional_services).toEqual([]);
    });

    it('changes a type to sessions only with a service selected, never auto-selecting one (#4557)', async () => {
      const created = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: 'Fee To Session', type: 'fee' });
      expect(created.body.professional_services).toEqual([]);

      const toSessions = await request
        .put(`/products/${created.body.id}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ type: 'sessions' });
      expect(toSessions.status).toBe(400);
      expect(toSessions.body.code).toBe('professional_service_required');
      const { rows } = await db.query<{ type: string }>('SELECT type FROM products WHERE id = ?', [created.body.id]);
      expect(rows[0].type).toBe('fee');

      const withSelection = await request
        .put(`/products/${created.body.id}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ type: 'sessions', professional_service_ids: [psOne] });
      expect(withSelection.status).toBe(200);
      expect(withSelection.body.type).toBe('sessions');
      expect(withSelection.body.professional_services.map((s: any) => s.id)).toEqual([psOne]);
    });
  });

  // ── duplicate ─────────────────────────────────────────────────────────────

  describe('duplication', () => {
    it('copies linked Professional Services onto the duplicate of a sessions item', async () => {
      const created = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: 'Duplicate Source Session', type: 'sessions', professional_service_ids: [psOne] });

      const dup = await request
        .post(`/products/${created.body.id}/duplicate`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);
      expect(dup.status).toBe(201);
      expect(dup.body.professional_services.map((s: any) => s.id)).toEqual([psOne]);

      // Original is unaffected.
      const original = await request
        .get(`/products/${created.body.id}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);
      expect(original.body.professional_services.map((s: any) => s.id)).toEqual([psOne]);
    });

    it('does not attach any Professional Services when duplicating a non-sessions item', async () => {
      const created = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: 'Duplicate Source Fee', type: 'fee' });

      const dup = await request
        .post(`/products/${created.body.id}/duplicate`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);
      expect(dup.status).toBe(201);
      expect(dup.body.professional_services).toEqual([]);
    });
  });

  // ── system Professional Services ─────────────────────────────────────────

  describe('linking a global system Professional Service', () => {
    it('links a system Professional Service without a seeded gym_professional_services row for this gym', async () => {
      // createTestGym() bypasses the POST /gyms seeding trigger (see the
      // header comment on seedProducts above), so gymId has no
      // gym_professional_services row at all for this system service yet.
      // Linking must still succeed: professional_service_ids validation is
      // keyed off `professional_services.gym_id IS NULL`, not per-gym
      // enablement.
      const systemServiceId = await systemProfessionalServiceId('personal_training_individual');

      const res = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: 'PT With System Service', type: 'sessions', professional_service_ids: [systemServiceId] });
      expect(res.status).toBe(201);
      expect(res.body.professional_services).toHaveLength(1);
      expect(res.body.professional_services[0]).toMatchObject({ id: systemServiceId, is_system: 1 });
    });
  });

  // ── #2440: inactive services ─────────────────────────────────────────────

  describe('services deactivated for the gym (#2440)', () => {
    let inactiveId: number;
    let productId: number;

    beforeAll(async () => {
      inactiveId = await createProfessionalService(gymId, 'Deactivated Service');
      const ok = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: 'Linked Before Deactivation', type: 'sessions', professional_service_ids: [inactiveId] });
      productId = ok.body.id;
      await db.query(
        "UPDATE gym_professional_services SET status = 'inactive' WHERE gym_id = ? AND professional_service_id = ?",
        [gymId, inactiveId],
      );
    });

    it('rejects newly linking an inactive service on create', async () => {
      const res = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: 'New Link To Inactive', type: 'sessions', professional_service_ids: [inactiveId] });
      expect(res.status).toBe(400);
    });

    it('keeps an existing link to an inactive service when it is sent back unchanged', async () => {
      const res = await request
        .put(`/products/${productId}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ professional_service_ids: [inactiveId] });
      expect(res.status).toBe(200);
      expect(res.body.professional_services.map((s: any) => s.id)).toEqual([inactiveId]);
    });

    it('rejects switching a product to a different inactive service on update', async () => {
      const other = await createProfessionalService(gymId, 'Another Deactivated');
      await db.query(
        "UPDATE gym_professional_services SET status = 'inactive' WHERE gym_id = ? AND professional_service_id = ?",
        [gymId, other],
      );
      const res = await request
        .put(`/products/${productId}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ professional_service_ids: [other] });
      expect(res.status).toBe(400);
    });
  });

  // ── input validation ─────────────────────────────────────────────────────

  describe('professional_service_ids input validation', () => {
    it('returns 400 for a non-integer id in the array', async () => {
      const res = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: 'Bad Array Element', type: 'sessions', professional_service_ids: ['not-a-number'] });
      expect(res.status).toBe(400);
    });

    it('returns 400 for a negative id in the array', async () => {
      const res = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: 'Negative Array Element', type: 'sessions', professional_service_ids: [-1] });
      expect(res.status).toBe(400);
    });

    it('returns 400 when professional_service_ids is not an array', async () => {
      const res = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: 'Not An Array', type: 'sessions', professional_service_ids: psOne });
      expect(res.status).toBe(400);
    });

    it('returns 400 for a soft-deleted professional_service_id', async () => {
      const toDelete = await createProfessionalService(gymId, 'Soon Deleted Service');
      const del = await request
        .delete(`/professional-services/${toDelete}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);
      expect(del.status).toBe(204);

      const res = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: 'Deleted PS Attempt', type: 'sessions', professional_service_ids: [toDelete] });
      expect(res.status).toBe(400);
    });

    it('dedupes repeated ids in the array instead of erroring', async () => {
      const res = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: 'Duplicate Ids In Array', type: 'sessions', professional_service_ids: [psOne, psOne] });
      expect(res.status).toBe(201);
      expect(res.body.professional_services.map((s: any) => s.id)).toEqual([psOne]);
    });
  });

  // ── a linked service is later soft-deleted ───────────────────────────────

  describe('a linked Professional Service is soft-deleted afterwards', () => {
    it('drops the soft-deleted service from the response without erroring', async () => {
      const toDelete = await createProfessionalService(gymId, 'Deleted After Linking');
      const created = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: 'Item Linked Then Orphaned', type: 'sessions', professional_service_ids: [toDelete] });
      expect(created.body.professional_services).toHaveLength(1);

      const del = await request
        .delete(`/professional-services/${toDelete}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);
      expect(del.status).toBe(204);

      const res = await request
        .get(`/products/${created.body.id}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);
      expect(res.status).toBe(200);
      expect(res.body.professional_services.map((s: any) => s.id)).toEqual([]);
    });
  });

  // ── activate / deactivate response shape ─────────────────────────────────

  describe('activate / deactivate preserve the professional_services field', () => {
    it('includes professional_services in the /activate and /deactivate responses', async () => {
      const created = await request
        .post('/products')
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId)
        .send({ name: 'Toggle Status Session Item', type: 'sessions', professional_service_ids: [psOne] });
      expect(created.status).toBe(201);

      const deactivate = await request
        .post(`/products/${created.body.id}/deactivate`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);
      expect(deactivate.status).toBe(200);
      expect(deactivate.body.status).toBe('inactive');
      expect(deactivate.body.professional_services.map((s: any) => s.id)).toEqual([psOne]);

      const activate = await request
        .post(`/products/${created.body.id}/activate`)
        .set('Authorization', TEST_AUTH_HEADER)
        .set('x-gym-id', gymId);
      expect(activate.status).toBe(200);
      expect(activate.body.status).toBe('active');
      expect(activate.body.professional_services.map((s: any) => s.id)).toEqual([psOne]);
    });
  });
});

// ─── #832 Mandatory attribute ────────────────────────────────────────────────────

describe('#832 mandatory attribute', () => {
  let gymId: string;
  let systemId: number;

  beforeAll(async () => {
    gymId = await createTestGym('Charges Mandatory Gym');
    await createTestMembership(gymId, 'admin');
    await seedProducts(gymId);
    systemId = (await firstChargeId(gymId))!;
  });

  const post = (body: Record<string, unknown>) => request
    .post('/products')
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId)
    .send(body);

  const put = (id: number, body: Record<string, unknown>) => request
    .put(`/products/${id}`)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId)
    .send(body);

  const stored = async (id: number) => {
    const { rows } = await db.query<{ mandatory: number }>(
      'SELECT mandatory FROM products WHERE id = ?', [id],
    );
    return rows[0].mandatory;
  };

  it('defaults to false when the field is omitted on create', async () => {
    const res = await post({ name: 'Mandatory Omitted', type: 'service' });
    expect(res.status).toBe(201);
    expect(res.body.mandatory).toBe(0);
    expect(await stored(res.body.id)).toBe(0);
  });

  it('persists mandatory = true on create', async () => {
    const res = await post({ name: 'Mandatory On Create', type: 'service', mandatory: true });
    expect(res.status).toBe(201);
    expect(res.body.mandatory).toBe(1);
    expect(await stored(res.body.id)).toBe(1);
  });

  it('persists mandatory = false on create', async () => {
    const res = await post({ name: 'Mandatory Off Create', type: 'service', mandatory: false });
    expect(res.status).toBe(201);
    expect(res.body.mandatory).toBe(0);
  });

  it('reads the flag back on GET /:id and in the list', async () => {
    const created = await post({ name: 'Mandatory Readback', type: 'fee', mandatory: true });
    const one = await request
      .get(`/products/${created.body.id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(one.status).toBe(200);
    expect(one.body.mandatory).toBe(1);

    const list = await request
      .get('/products')
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(list.status).toBe(200);
    const row = (list.body as Array<{ id: number; mandatory: number }>).find((i) => i.id === created.body.id);
    expect(row?.mandatory).toBe(1);
  });

  // The COALESCE trap: `false` is a value the user chose, not an absent field,
  // so unchecking the box has to reach the column.
  it('toggles the flag both ways through PUT', async () => {
    const created = await post({ name: 'Mandatory Toggle', type: 'service' });
    const id = created.body.id as number;

    const on = await put(id, { name: 'Mandatory Toggle', mandatory: true });
    expect(on.status).toBe(200);
    expect(on.body.mandatory).toBe(1);
    expect(await stored(id)).toBe(1);

    const off = await put(id, { name: 'Mandatory Toggle', mandatory: false });
    expect(off.status).toBe(200);
    expect(off.body.mandatory).toBe(0);
    expect(await stored(id)).toBe(0);
  });

  it('leaves the flag untouched when PUT does not mention it', async () => {
    const created = await post({ name: 'Mandatory Untouched', type: 'service', mandatory: true });
    const id = created.body.id as number;
    const res = await put(id, { name: 'Mandatory Untouched', amount: 12.5 });
    expect(res.status).toBe(200);
    expect(res.body.mandatory).toBe(1);
    expect(await stored(id)).toBe(1);
  });

  // §2: the flag is editable on a Base (System) Product too, which is why
  // the UPDATE writes it outside the is_system guard the catalogue-shape
  // columns carry — name/type on a System row still cannot move.
  it('is editable on a System item, whose name and type still cannot be', async () => {
    const { rows: before } = await db.query<{ name: string; type: string; is_system: number }>(
      'SELECT name, type, is_system FROM products WHERE id = ?', [systemId],
    );
    expect(before[0].is_system).toBe(1);

    const res = await put(systemId, { name: 'Renamed System Item', type: 'other', mandatory: true });
    expect(res.status).toBe(200);
    expect(res.body.mandatory).toBe(1);
    expect(res.body.name).toBe(before[0].name);
    expect(res.body.type).toBe(before[0].type);

    const off = await put(systemId, { mandatory: false });
    expect(off.status).toBe(200);
    expect(off.body.mandatory).toBe(0);
  });

  it('accepts 0/1 as well as booleans, and refuses anything else', async () => {
    const one = await post({ name: 'Mandatory Numeric One', type: 'service', mandatory: 1 });
    expect(one.status).toBe(201);
    expect(one.body.mandatory).toBe(1);

    const zero = await post({ name: 'Mandatory Numeric Zero', type: 'service', mandatory: 0 });
    expect(zero.status).toBe(201);
    expect(zero.body.mandatory).toBe(0);

    // "false" is truthy in JS — coercing it would silently mark the item
    // mandatory, so the string is refused rather than interpreted.
    const bad = await post({ name: 'Mandatory Bad Value', type: 'service', mandatory: 'false' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain('mandatory');

    const created = await post({ name: 'Mandatory Bad On Put', type: 'service', mandatory: true });
    const badPut = await put(created.body.id, { mandatory: 'no' });
    expect(badPut.status).toBe(400);
    expect(await stored(created.body.id)).toBe(1);
  });

  it('treats an explicit null as "not supplied"', async () => {
    const created = await post({ name: 'Mandatory Null', type: 'service', mandatory: true });
    const id = created.body.id as number;
    const res = await put(id, { name: 'Mandatory Null', mandatory: null });
    expect(res.status).toBe(200);
    expect(res.body.mandatory).toBe(1);
  });

  it('copies the flag onto a duplicate', async () => {
    const created = await post({ name: 'Mandatory To Duplicate', type: 'service', mandatory: true });
    const res = await request
      .post(`/products/${created.body.id}/duplicate`)
      .set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(201);
    expect(res.body.mandatory).toBe(1);
  });
});

describe('#2606 one_time_purchase and sharing_type through PUT', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Product Flags Gym');
    await createTestMembership(gymId, 'admin');
  });

  const send = (method: 'post' | 'put', url: string, body: Record<string, unknown>) => request[method](url)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId)
    .send(body);

  it('toggles One-time Purchase both ways, keeps it when absent and refuses a non-boolean', async () => {
    const created = await send('post', '/products', { name: 'Flags Product', type: 'service' });
    expect(created.status).toBe(201);
    const id = created.body.id as number;
    expect(created.body.one_time_purchase).toBe(0);

    const on = await send('put', `/products/${id}`, { one_time_purchase: true, sharing_type: 'shared' });
    expect(on.status).toBe(200);
    expect(on.body.one_time_purchase).toBe(1);
    expect(on.body.sharing_type).toBe('shared');

    const untouched = await send('put', `/products/${id}`, { amount: 10 });
    expect(untouched.body.one_time_purchase).toBe(1);

    const off = await send('put', `/products/${id}`, { one_time_purchase: false });
    expect(off.body.one_time_purchase).toBe(0);

    const bad = await send('put', `/products/${id}`, { one_time_purchase: 'no' });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain('one_time_purchase');
  });
});

describe('#4092 Validity (days) only for a Once Product', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('Product Validity Gym');
    await createTestMembership(gymId, 'admin');
  });

  const send = (method: 'post' | 'put', url: string, body: Record<string, unknown>) => request[method](url)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId)
    .send(body);

  const storedValidity = async (id: number) => {
    const { rows } = await db.query<{ validity_days: number | null }>(
      'SELECT validity_days FROM products WHERE id = ? AND gym_id = ?', [id, gymId],
    );
    return rows[0].validity_days;
  };

  it('a new Once Product defaults to no expiry and stores a validity when given', async () => {
    const none = await send('post', '/products', { name: 'Once No Expiry', type: 'service', billing_frequency: 'once' });
    expect(none.status).toBe(201);
    expect(await storedValidity(none.body.id)).toBeNull();

    const set = await send('post', '/products', { name: 'Once 30 Days', type: 'service', billing_frequency: 'once', validity_days: 30 });
    expect(set.status).toBe(201);
    expect(await storedValidity(set.body.id)).toBe(30);
  });

  it('a recurring Product stores no validity, whatever is sent', async () => {
    const res = await send('post', '/products', { name: 'Monthly Locker', type: 'service', billing_frequency: 'month', validity_days: 30 });
    expect(res.status).toBe(201);
    expect(await storedValidity(res.body.id)).toBeNull();
  });

  it('moving a Once Product to a recurring frequency clears its validity', async () => {
    const created = await send('post', '/products', { name: 'Switch Freq', type: 'service', billing_frequency: 'once', validity_days: 14 });
    const id = created.body.id as number;
    expect(await storedValidity(id)).toBe(14);

    const keep = await send('put', `/products/${id}`, { billing_frequency: 'once' });
    expect(keep.status).toBe(200);
    expect(await storedValidity(id)).toBe(14);

    const moved = await send('put', `/products/${id}`, { billing_frequency: 'month', validity_days: 14 });
    expect(moved.status).toBe(200);
    expect(await storedValidity(id)).toBeNull();
  });

  it('a Once Product can clear its validity, and a bad value is refused', async () => {
    const created = await send('post', '/products', { name: 'Clear Validity', type: 'service', billing_frequency: 'once', validity_days: 7 });
    const id = created.body.id as number;
    const cleared = await send('put', `/products/${id}`, { billing_frequency: 'once', validity_days: null });
    expect(cleared.status).toBe(200);
    expect(await storedValidity(id)).toBeNull();

    const bad = await send('put', `/products/${id}`, { billing_frequency: 'once', validity_days: -2 });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain('validity_days');
  });
});
