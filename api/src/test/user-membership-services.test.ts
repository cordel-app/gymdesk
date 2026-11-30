// Tests for user-membership-services.ts router
//
// #631 — Additional Periodic Services on an Assigned Plan. Mounted in app.ts at
// /user-memberships/:id/services behind requireAuth + tenantContext +
// requireModuleAccess('PAYMENTS') + requireFeatureEnabled('payments.transactions').
//
// Every date in this file is computed relative to today (`dayOffset`), never
// hard-coded: the router stamps removals with the server's current date
// (`todayISO()`), and `active` is derived by comparing `ends_at` to it.

import { TEST_ASSIGNMENTS } from './assignmentReads';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request, legacyAssignmentQuery, legacyChildQuery } from './helpers';
import { TEST_RECURRING_LINES } from './productSnapshotReads';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

// ─── Date helpers ─────────────────────────────────────────────────────────────

/** YYYY-MM-DD, `days` from today in UTC — matches the router's todayISO(). */
function dayOffset(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const today = () => dayOffset(0);

// ─── Fixture helpers (direct inserts — the HTTP API is only used for the
// action under test) ──────────────────────────────────────────────────────────

let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

async function createPlan(gymId: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status)
     VALUES (?, ?, 'active', 'staff_only')`,
    [gymId, `UMS-Plan-${uniq()}`],
  );
  return insertId;
}

async function createMember(gymId: string, name = 'UMS Member'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)`,
    [gymId, name, `ums-${uniq()}@test.com`],
  );
  return insertId;
}

/**
 * An Assigned Plan (`user_memberships`) starting 30 days ago by default, so a
 * service can be attached before, on, or after its start date.
 */
async function createAssignedPlan(
  gymId: string,
  opts: {
    status?: 'active' | 'paused' | 'cancelled' | 'expired';
    startsAt?: string;
    endsAt?: string | null;
  } = {},
): Promise<number> {
  const { status = 'active', startsAt = dayOffset(-30), endsAt = null } = opts;
  const memberId = await createMember(gymId);
  const planId = await createPlan(gymId);
  const { insertId } = await legacyAssignmentQuery(
    `INSERT INTO user_memberships
       (gym_id, member_id, membership_plan_id, status, starts_at, ends_at, base_price)
     VALUES (?, ?, ?, ?, ?, ?, 40)`,
    [gymId, memberId, planId, status, startsAt, endsAt],
  );
  return insertId;
}

/**
 * A Product (`products`). Defaults to the recurring service shape that
 * #631 allows: type 'service', billing_frequency 'month', status 'active'.
 * `charge_type_id` stays NULL — these are custom items, not system charges.
 */
async function createProduct(
  gymId: string,
  opts: {
    name?: string;
    type?: string;
    billingFrequency?: string | null;
    amount?: number;
    status?: 'active' | 'inactive';
    units?: number | null;
  } = {},
): Promise<number> {
  const {
    name = `UMS-Item-${uniq()}`,
    type = 'service',
    billingFrequency = 'month',
    amount = 25,
    status = 'active',
    units = null,
  } = opts;
  const { insertId } = await db.query(
    `INSERT INTO products
       (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system)
     VALUES (?, ?, ?, ?, ?, 'EUR', ?, ?, 'available', 0)`,
    [gymId, name, type, units, amount, billingFrequency, status],
  );
  return insertId;
}

async function softDeleteItem(itemId: number): Promise<void> {
  await db.query('UPDATE products SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [itemId]);
}

// ─── Route helpers ────────────────────────────────────────────────────────────

const listServices = (gymId: string, umId: number | string) =>
  request
    .get(`/user-memberships/${umId}/services`)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId);

const addService = (gymId: string, umId: number | string, body: Record<string, unknown>) =>
  request
    .post(`/user-memberships/${umId}/services`)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId)
    .send(body);

const removeService = (gymId: string, umId: number | string, serviceId: number | string) =>
  request
    .delete(`/user-memberships/${umId}/services/${serviceId}`)
    .set('Authorization', TEST_AUTH_HEADER)
    .set('x-gym-id', gymId);

// ─── Auth ─────────────────────────────────────────────────────────────────────

describe('/user-memberships/:id/services — auth', () => {
  let gymId: string;
  let umId: number;
  let itemId: number;

  beforeAll(async () => {
    gymId = await createTestGym('UMS Auth Gym');
    await createTestMembership(gymId, 'admin');
    umId = await createAssignedPlan(gymId);
    itemId = await createProduct(gymId);
  });

  it('returns 401 on GET without an Authorization header', async () => {
    const res = await request.get(`/user-memberships/${umId}/services`).set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it('returns 401 on POST without an Authorization header', async () => {
    const res = await request
      .post(`/user-memberships/${umId}/services`)
      .set('x-gym-id', gymId)
      .send({ product_id: itemId });
    expect(res.status).toBe(401);
  });

  it('returns 401 on DELETE without an Authorization header', async () => {
    const res = await request
      .delete(`/user-memberships/${umId}/services/1`)
      .set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });
});

// ─── Module permissions (PAYMENTS: admin RW, accountant R, trainer NONE) ──────

describe('/user-memberships/:id/services — PAYMENTS module permissions', () => {
  // A role is granted per gym, and a user has at most one membership per gym,
  // so each role under test gets its own gym with its own Assigned Plan.
  let accountantGymId: string;
  let accountantUmId: number;
  let accountantItemId: number;
  let accountantServiceId: number;

  let noAccessGymId: string;
  let noAccessUmId: number;
  let noAccessItemId: number;

  beforeAll(async () => {
    accountantGymId = await createTestGym('UMS Accountant Gym');
    await createTestMembership(accountantGymId, 'accountant');
    accountantUmId = await createAssignedPlan(accountantGymId);
    accountantItemId = await createProduct(accountantGymId);
    // Seeded directly: an accountant cannot create one through the API.
    const { insertId } = await legacyChildQuery(
      `INSERT INTO member_products_recurrent_snapshot (gym_id, user_membership_id, product_id, quantity, starts_at)
       VALUES (?, ?, ?, 1, ?)`,
      [accountantGymId, accountantUmId, accountantItemId, dayOffset(-5)],
    );
    accountantServiceId = insertId;

    noAccessGymId = await createTestGym('UMS No Access Gym');
    await createTestMembership(noAccessGymId, 'trainer_performance');
    noAccessUmId = await createAssignedPlan(noAccessGymId);
    noAccessItemId = await createProduct(noAccessGymId);
  });

  it('lets a read-only role (accountant) list the services', async () => {
    const res = await listServices(accountantGymId, accountantUmId);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
    expect(res.body.map((r: any) => r.id)).toContain(accountantServiceId);
  });

  it('returns 403 when a read-only role (accountant) attaches a service', async () => {
    const res = await addService(accountantGymId, accountantUmId, { product_id: accountantItemId });
    expect(res.status).toBe(403);
  });

  it('returns 403 when a read-only role (accountant) removes a service', async () => {
    const res = await removeService(accountantGymId, accountantUmId, accountantServiceId);
    expect(res.status).toBe(403);
    // Nothing was written.
    const { rows } = await db.query(
      `SELECT ends_at FROM ${TEST_RECURRING_LINES} AS legacy WHERE id = ?`,
      [accountantServiceId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].ends_at).toBeNull();
  });

  it('returns 403 on GET for a role with NONE access to PAYMENTS', async () => {
    const res = await listServices(noAccessGymId, noAccessUmId);
    expect(res.status).toBe(403);
  });

  it('returns 403 on POST for a role with NONE access to PAYMENTS', async () => {
    const res = await addService(noAccessGymId, noAccessUmId, { product_id: noAccessItemId });
    expect(res.status).toBe(403);
  });
});

// ─── Tenant isolation ─────────────────────────────────────────────────────────

describe('/user-memberships/:id/services — tenant isolation', () => {
  let gymA: string;
  let gymB: string;
  let umA: number;
  let itemA: number;
  let serviceA: number;
  let otherUmA: number;

  beforeAll(async () => {
    gymA = await createTestGym('UMS Tenant Gym A');
    await createTestMembership(gymA, 'admin');
    gymB = await createTestGym('UMS Tenant Gym B');
    await createTestMembership(gymB, 'admin');

    umA = await createAssignedPlan(gymA);
    otherUmA = await createAssignedPlan(gymA);
    itemA = await createProduct(gymA);

    const created = await addService(gymA, umA, { product_id: itemA, starts_at: dayOffset(-5) });
    expect(created.status).toBe(201);
    serviceA = created.body.id;
  });

  it('returns 404 listing gym A\'s Assigned Plan with gym B\'s x-gym-id', async () => {
    const res = await listServices(gymB, umA);
    expect(res.status).toBe(404);
  });

  it('returns 404 attaching to gym A\'s Assigned Plan with gym B\'s x-gym-id', async () => {
    const res = await addService(gymB, umA, { product_id: itemA });
    expect(res.status).toBe(404);
    // And gym A still sees exactly the one service it had.
    const list = await listServices(gymA, umA);
    expect(list.body).toHaveLength(1);
  });

  it('returns 404 removing gym A\'s service with gym B\'s x-gym-id', async () => {
    const res = await removeService(gymB, umA, serviceA);
    expect(res.status).toBe(404);
    const { rows } = await db.query(`SELECT ends_at FROM ${TEST_RECURRING_LINES} AS legacy WHERE id = ?`, [serviceA]);
    expect(rows[0].ends_at).toBeNull();
  });

  it('returns 404 removing a service that belongs to a different Assigned Plan in the same gym', async () => {
    const res = await removeService(gymA, otherUmA, serviceA);
    expect(res.status).toBe(404);
    const { rows } = await db.query(`SELECT ends_at FROM ${TEST_RECURRING_LINES} AS legacy WHERE id = ?`, [serviceA]);
    expect(rows[0].ends_at).toBeNull();
  });

  it('returns 404 for a Product belonging to another gym', async () => {
    const itemB = await createProduct(gymB);
    const res = await addService(gymA, umA, { product_id: itemB });
    expect(res.status).toBe(404);
  });

  it('returns 404 for an unknown Assigned Plan id', async () => {
    const res = await listServices(gymA, 99999999);
    expect(res.status).toBe(404);
  });

  it('returns 404 for a non-numeric Assigned Plan id', async () => {
    const res = await listServices(gymA, 'not-a-number');
    expect(res.status).toBe(404);
  });
});

// ─── Happy path: attach + list ────────────────────────────────────────────────

describe('POST/GET /user-memberships/:id/services — happy path', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('UMS Happy Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('attaches a recurring Product and lists it with the item\'s live name, price and frequency', async () => {
    const umId = await createAssignedPlan(gymId);
    const itemId = await createProduct(gymId, { name: 'Locker Rental', amount: 12.5 });

    const created = await addService(gymId, umId, { product_id: itemId, quantity: 2, starts_at: today() });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      user_membership_id: umId,
      product_id: itemId,
      quantity: 2,
      starts_at: today(),
      ends_at: null,
      product_name: 'Locker Rental',
      billing_frequency: 'month',
      currency: 'EUR',
      active: true,
    });
    expect(Number(created.body.unit_price)).toBe(12.5);
    expect(typeof created.body.id).toBe('number');

    const list = await listServices(gymId, umId);
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body)).toBe(true);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({
      id: created.body.id,
      product_id: itemId,
      quantity: 2,
      product_name: 'Locker Rental',
      billing_frequency: 'month',
      active: true,
    });
  });

  // #3634 — an existing line displays what it was attached with: editing the Product later
  // (name, type, frequency, price) moves nothing on the line, on either read.
  it('keeps displaying the line\'s frozen name, type, frequency, price and currency after the Product is edited (#3634)', async () => {
    const umId = await createAssignedPlan(gymId);
    const itemId = await createProduct(gymId, { name: 'Towel Service', amount: 10, type: 'service', billingFrequency: 'month' });
    const created = await addService(gymId, umId, { product_id: itemId, quantity: 3 });
    expect(created.status).toBe(201);

    await db.query(
      'UPDATE products SET name = ?, amount = ?, type = ?, billing_frequency = ? WHERE id = ?',
      ['Towel Service Plus', 18, 'fee', 'year', itemId],
    );

    const frozen = { product_name: 'Towel Service', product_type: 'service', billing_frequency: 'month', currency: 'EUR', quantity: 3 };
    const list = await listServices(gymId, umId);
    expect(list.body[0]).toMatchObject(frozen);
    expect(Number(list.body[0].unit_price)).toBe(10);

    const { rows: owner } = await db.query<any>(`SELECT member_id FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [umId]);
    const config = await request
      .get(`/user-memberships/member/${owner[0].member_id}/configuration`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(config.status).toBe(200);
    const line = config.body.services.find((r: any) => r.id === created.body.id);
    expect(line).toMatchObject(frozen);
    expect(Number(line.unit_price)).toBe(10);
  });

  it('reads a legacy line with no frozen price from the live Product (#3634)', async () => {
    const umId = await createAssignedPlan(gymId);
    const itemId = await createProduct(gymId, { name: 'Legacy Towel', amount: 10 });
    const created = await addService(gymId, umId, { product_id: itemId });
    expect(created.status).toBe(201);
    // A line attached before its price was frozen (migration 174) has no snapshot to read.
    await db.query('UPDATE product_periodical_snapshots SET unit_price = NULL WHERE source_id = ?', [created.body.id]);
    await db.query('UPDATE products SET name = ?, amount = ? WHERE id = ?', ['Legacy Towel Plus', 18, itemId]);

    const list = await listServices(gymId, umId);
    expect(list.body[0].product_name).toBe('Legacy Towel Plus');
    expect(Number(list.body[0].unit_price)).toBe(18);
    expect(list.body[0].snapshot).toBeNull();
  });

  it('defaults quantity to 1 and starts_at to today for a plan that already started', async () => {
    const umId = await createAssignedPlan(gymId, { startsAt: dayOffset(-30) });
    const itemId = await createProduct(gymId);
    const res = await addService(gymId, umId, { product_id: itemId });
    expect(res.status).toBe(201);
    expect(res.body.quantity).toBe(1);
    expect(res.body.starts_at).toBe(today());
  });

  it('defaults starts_at to today even when the plan has not started yet (#3167)', async () => {
    const futureStart = dayOffset(10);
    const umId = await createAssignedPlan(gymId, { startsAt: futureStart });
    const itemId = await createProduct(gymId);
    const res = await addService(gymId, umId, { product_id: itemId });
    expect(res.status).toBe(201);
    // An ad-hoc Product is its own line: it starts when it is added, never on the plan's later date.
    expect(res.body.starts_at).toBe(today());
    expect(res.body.active).toBe(true);
  });

  it('returns an empty array for an Assigned Plan with no services', async () => {
    const umId = await createAssignedPlan(gymId);
    const res = await listServices(gymId, umId);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([]);
  });

  it('lists several services oldest window first', async () => {
    const umId = await createAssignedPlan(gymId);
    const first = await createProduct(gymId, { name: 'Older Service' });
    const second = await createProduct(gymId, { name: 'Newer Service' });
    // Posted newest-first on purpose — ordering must come from starts_at, not insert order.
    expect((await addService(gymId, umId, { product_id: second, starts_at: dayOffset(5) })).status).toBe(201);
    expect((await addService(gymId, umId, { product_id: first, starts_at: dayOffset(-10) })).status).toBe(201);

    const list = await listServices(gymId, umId);
    expect(list.body.map((r: any) => r.product_name)).toEqual(['Older Service', 'Newer Service']);
  });
});

// ─── Invariants on attaching (#631 §2) ────────────────────────────────────────

describe('POST /user-memberships/:id/services — attach invariants', () => {
  let gymId: string;
  let umId: number;

  beforeAll(async () => {
    gymId = await createTestGym('UMS Invariants Gym');
    await createTestMembership(gymId, 'admin');
    umId = await createAssignedPlan(gymId, { startsAt: dayOffset(-30) });
  });

  it('rejects a non-recurring Product (billing_frequency \'once\') with 400', async () => {
    const itemId = await createProduct(gymId, { billingFrequency: 'once' });
    const res = await addService(gymId, umId, { product_id: itemId });
    expect(res.status).toBe(400);
  });

  it('rejects a Product with no billing frequency with 400', async () => {
    const itemId = await createProduct(gymId, { billingFrequency: null });
    const res = await addService(gymId, umId, { product_id: itemId });
    expect(res.status).toBe(400);
  });

  it('rejects a sessions-type Product with 400 even when its frequency is recurring', async () => {
    const itemId = await createProduct(gymId, { type: 'sessions', billingFrequency: 'month', units: 10 });
    const res = await addService(gymId, umId, { product_id: itemId });
    expect(res.status).toBe(400);
  });

  it('accepts every other recurring frequency (week, four_weeks, year)', async () => {
    // 'four_weeks' is a valid products.billing_frequency since migration 123.
    for (const frequency of ['week', 'four_weeks', 'year']) {
      const target = await createAssignedPlan(gymId);
      const itemId = await createProduct(gymId, { billingFrequency: frequency });
      const res = await addService(gymId, target, { product_id: itemId });
      expect(res.status).toBe(201);
      expect(res.body.billing_frequency).toBe(frequency);
    }
  });

  it('rejects an inactive Product with 400', async () => {
    const itemId = await createProduct(gymId, { status: 'inactive' });
    const res = await addService(gymId, umId, { product_id: itemId });
    expect(res.status).toBe(400);
  });

  it('rejects a soft-deleted Product with 404', async () => {
    const itemId = await createProduct(gymId);
    await softDeleteItem(itemId);
    const res = await addService(gymId, umId, { product_id: itemId });
    expect(res.status).toBe(404);
  });

  it('rejects a missing or non-numeric product_id with 400', async () => {
    for (const product_id of [undefined, null, 'abc', 0, -3]) {
      const res = await addService(gymId, umId, { product_id });
      expect(res.status).toBe(400);
    }
  });

  it('rejects a non-positive or fractional quantity with 400', async () => {
    const itemId = await createProduct(gymId);
    for (const quantity of [0, -1, 1.5, 'two']) {
      const res = await addService(gymId, umId, { product_id: itemId, quantity });
      expect(res.status).toBe(400);
    }
  });

  it('rejects starts_at earlier than the Assigned Plan start date with 400', async () => {
    const planStart = dayOffset(-10);
    const target = await createAssignedPlan(gymId, { startsAt: planStart });
    const itemId = await createProduct(gymId);
    const res = await addService(gymId, target, { product_id: itemId, starts_at: dayOffset(-11) });
    expect(res.status).toBe(400);

    // The plan's own start date is accepted.
    const ok = await addService(gymId, target, { product_id: itemId, starts_at: planStart });
    expect(ok.status).toBe(201);
    expect(ok.body.starts_at).toBe(planStart);
  });

  it('rejects starts_at later than the Assigned Plan end date with 400', async () => {
    const target = await createAssignedPlan(gymId, { startsAt: dayOffset(-10), endsAt: dayOffset(10) });
    const itemId = await createProduct(gymId);
    const res = await addService(gymId, target, { product_id: itemId, starts_at: dayOffset(11) });
    expect(res.status).toBe(400);
  });

  it('rejects a malformed starts_at with 400', async () => {
    const itemId = await createProduct(gymId);
    const res = await addService(gymId, umId, { product_id: itemId, starts_at: '15-02-2026' });
    expect(res.status).toBe(400);
  });

  it('returns 409 attaching the same Product while the first attachment is still open', async () => {
    const target = await createAssignedPlan(gymId);
    const itemId = await createProduct(gymId);
    const first = await addService(gymId, target, { product_id: itemId, starts_at: today() });
    expect(first.status).toBe(201);

    const duplicate = await addService(gymId, target, { product_id: itemId, starts_at: today() });
    expect(duplicate.status).toBe(409);

    // Also for a later start date, while the open attachment has no end.
    const later = await addService(gymId, target, { product_id: itemId, starts_at: dayOffset(30) });
    expect(later.status).toBe(409);

    const list = await listServices(gymId, target);
    expect(list.body).toHaveLength(1);
  });

  it('allows a different Product on the same Assigned Plan', async () => {
    const target = await createAssignedPlan(gymId);
    const itemA = await createProduct(gymId);
    const itemB = await createProduct(gymId);
    expect((await addService(gymId, target, { product_id: itemA })).status).toBe(201);
    expect((await addService(gymId, target, { product_id: itemB })).status).toBe(201);
    const list = await listServices(gymId, target);
    expect(list.body).toHaveLength(2);
  });

  it('allows the same Product on a different Assigned Plan', async () => {
    const itemId = await createProduct(gymId);
    const planOne = await createAssignedPlan(gymId);
    const planTwo = await createAssignedPlan(gymId);
    expect((await addService(gymId, planOne, { product_id: itemId })).status).toBe(201);
    expect((await addService(gymId, planTwo, { product_id: itemId })).status).toBe(201);
  });

  it('returns 409 for a cancelled or expired Assigned Plan', async () => {
    for (const status of ['cancelled', 'expired'] as const) {
      const target = await createAssignedPlan(gymId, { status });
      const itemId = await createProduct(gymId);
      const res = await addService(gymId, target, { product_id: itemId });
      expect(res.status).toBe(409);
    }
  });

  it('allows attaching to an active or paused Assigned Plan', async () => {
    for (const status of ['active', 'paused'] as const) {
      const target = await createAssignedPlan(gymId, { status });
      const itemId = await createProduct(gymId);
      const res = await addService(gymId, target, { product_id: itemId });
      expect(res.status).toBe(201);
    }
  });
});

// ─── Future-only removal (#631 §3) ────────────────────────────────────────────

describe('DELETE /user-memberships/:id/services/:serviceId — future-only removal', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('UMS Removal Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('deletes a service outright when its billing has not started yet', async () => {
    const umId = await createAssignedPlan(gymId);
    const itemId = await createProduct(gymId);
    const created = await addService(gymId, umId, { product_id: itemId, starts_at: dayOffset(7) });
    expect(created.status).toBe(201);

    const res = await removeService(gymId, umId, created.body.id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: created.body.id, deleted: true, ends_at: null });

    const list = await listServices(gymId, umId);
    expect(list.body).toEqual([]);
    // Nothing is left on the version the assignment now reads.
    const { rows } = await legacyChildQuery(
      `SELECT id FROM ${TEST_RECURRING_LINES} AS legacy WHERE user_membership_id = ?`, [umId]);
    expect(rows).toHaveLength(0);
  });

  // #1914 — a removed line keeps what was paid for.
  async function paidPeriod(umId: number, lineId: number, outcome: 'completed' | 'failed' | 'pending' | 'waive', start: number, end: number) {
    const { rows } = await db.query(
      `SELECT product_set_id, schedule_id FROM ${TEST_RECURRING_LINES} AS legacy WHERE id = ?`, [lineId]);
    const line = rows[0];
    expect(line.schedule_id).not.toBeNull();
    // The schedule bills on the 1st: a fixture period starting on a 1st would collide with the line's own
    // scheduled billing event (billing_events_schedule_period_key), so step off it (date-dependent flake).
    // Any day the schedule already bills on collides, not only the 1st (the anchor is the line's start day).
    for (;;) {
      const clash = await db.query(
        'SELECT 1 FROM billing_events WHERE schedule_id = ? AND period_start = ?', [line.schedule_id, dayOffset(start)]);
      if (clash.rows.length === 0 && !dayOffset(start).endsWith('-01')) break;
      start += 1;
    }
    const m = await db.query(`SELECT member_id FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [umId]);
    const memberId = m.rows[0].member_id;
    const ev = await db.query(
      `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, schedule_id, period_start, period_end, billing_date, is_scheduled)
       VALUES (?, ?, 'recurring_payment', 'system', 25, ?, ?, ?, ?, ?, 1)`,
      [gymId, memberId, line.product_set_id, line.schedule_id, dayOffset(start), dayOffset(end), dayOffset(start)]);
    await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, amount, status, source, billing_event_id, attempt, method, provider_status)
       VALUES (?, ?, ?, ?, 'billing_run', ?, 1, ?, ?)`,
      [gymId, memberId, outcome === 'waive' ? 0 : 25, outcome === 'waive' ? 'completed' : outcome, ev.insertId,
        outcome === 'waive' ? 'waive' : 'provider',
        outcome === 'completed' ? 'SUCCEEDED' : outcome === 'failed' ? 'FAILED' : null]);
  }

  it('ends a removed line on the last day of its last paid period when that is still ahead', async () => {
    const umId = await createAssignedPlan(gymId);
    const itemId = await createProduct(gymId);
    const created = await addService(gymId, umId, { product_id: itemId, starts_at: dayOffset(-5) });
    await paidPeriod(umId, created.body.id, 'completed', -5, 24);

    const res = await removeService(gymId, umId, created.body.id);
    expect(res.body, JSON.stringify(res.body)).toMatchObject({ ends_at: dayOffset(24) });
    const list = await listServices(gymId, umId);
    expect(list.body[0].ends_at).toBe(dayOffset(24));
    expect(list.body[0].active).toBe(true);
  });

  it('does not count failed or waived attempts as paid', async () => {
    const umId = await createAssignedPlan(gymId);
    const itemId = await createProduct(gymId);
    const created = await addService(gymId, umId, { product_id: itemId, starts_at: dayOffset(-5) });
    await paidPeriod(umId, created.body.id, 'failed', 25, 54);
    await paidPeriod(umId, created.body.id, 'waive', 55, 84);

    const res = await removeService(gymId, umId, created.body.id);
    expect(res.body.ends_at).toBe(today());
  });

  it('ends today when the last paid period is already over, and a repeat removal is refused', async () => {
    const umId = await createAssignedPlan(gymId);
    const itemId = await createProduct(gymId);
    const created = await addService(gymId, umId, { product_id: itemId, starts_at: dayOffset(-29) });
    await paidPeriod(umId, created.body.id, 'completed', -29, -10);

    const res = await removeService(gymId, umId, created.body.id);
    expect(res.body.ends_at).toBe(today());
    expect((await removeService(gymId, umId, created.body.id)).status).toBe(409);
  });

  it('stamps ends_at = today for a service that is already being billed, keeping the row', async () => {
    const umId = await createAssignedPlan(gymId);
    const itemId = await createProduct(gymId);
    const created = await addService(gymId, umId, { product_id: itemId, starts_at: dayOffset(-5) });
    expect(created.status).toBe(201);

    const res = await removeService(gymId, umId, created.body.id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: created.body.id, deleted: false, ends_at: today() });

    // The row survives for the billing history it already produced.
    const list = await listServices(gymId, umId);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].ends_at).toBe(today());
    // Still billable through today, so it is active on the removal date itself.
    expect(list.body[0].active).toBe(true);
  });

  it('lists a service whose window has already closed as active: false', async () => {
    const umId = await createAssignedPlan(gymId);
    const itemId = await createProduct(gymId);
    const created = await addService(gymId, umId, { product_id: itemId, starts_at: dayOffset(-10) });
    expect(created.status).toBe(201);
    expect((await removeService(gymId, umId, created.body.id)).status).toBe(200);

    // Move the stamped removal date into the past, as it would be the day after (#2126 stage 5d-5:
    // the line is its Product snapshot).
    await db.query(
      'UPDATE product_periodical_snapshots SET ends_at = ? WHERE gym_id = ? AND product_id = ? AND ends_at IS NOT NULL',
      [dayOffset(-1), gymId, itemId]);

    const list = await listServices(gymId, umId);
    expect(list.body).toHaveLength(1);
    expect(list.body[0].ends_at).toBe(dayOffset(-1));
    expect(list.body[0].active).toBe(false);
  });

  it('allows re-attaching the same Product once the earlier window has closed', async () => {
    const umId = await createAssignedPlan(gymId);
    const itemId = await createProduct(gymId);
    const first = await addService(gymId, umId, { product_id: itemId, starts_at: dayOffset(-20) });
    expect(first.status).toBe(201);
    expect((await removeService(gymId, umId, first.body.id)).body.ends_at).toBe(today());

    // Still overlapping today (ends_at = today) → 409.
    expect((await addService(gymId, umId, { product_id: itemId, starts_at: today() })).status).toBe(409);

    // After that end date → allowed, and both windows are listed.
    const second = await addService(gymId, umId, { product_id: itemId, starts_at: dayOffset(1) });
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);

    const list = await listServices(gymId, umId);
    expect(list.body).toHaveLength(2);
    expect(list.body[0].ends_at).toBe(today());
    expect(list.body[1].ends_at).toBeNull();
  });

  it('returns 409 removing the same service twice', async () => {
    const umId = await createAssignedPlan(gymId);
    const itemId = await createProduct(gymId);
    const created = await addService(gymId, umId, { product_id: itemId, starts_at: dayOffset(-3) });
    expect(created.status).toBe(201);

    expect((await removeService(gymId, umId, created.body.id)).status).toBe(200);
    const second = await removeService(gymId, umId, created.body.id);
    expect(second.status).toBe(409);

    // The original end date was not moved by the second attempt.
    const { rows } = await db.query(`SELECT ends_at FROM ${TEST_RECURRING_LINES} AS legacy WHERE id = ?`, [created.body.id]);
    expect(rows).toHaveLength(1);
  });

  it('returns 404 removing a service that was already deleted outright', async () => {
    const umId = await createAssignedPlan(gymId);
    const itemId = await createProduct(gymId);
    const created = await addService(gymId, umId, { product_id: itemId, starts_at: dayOffset(7) });
    expect((await removeService(gymId, umId, created.body.id)).body.deleted).toBe(true);

    const second = await removeService(gymId, umId, created.body.id);
    expect(second.status).toBe(404);
  });

  it('returns 404 for an unknown service id and 400 for a non-numeric one', async () => {
    const umId = await createAssignedPlan(gymId);
    expect((await removeService(gymId, umId, 99999999)).status).toBe(404);
    expect((await removeService(gymId, umId, 'abc')).status).toBe(400);
  });

  it('removes a service whose Product was soft-deleted after it was attached', async () => {
    const umId = await createAssignedPlan(gymId);
    const itemId = await createProduct(gymId);
    const created = await addService(gymId, umId, { product_id: itemId, starts_at: dayOffset(-2) });
    expect(created.status).toBe(201);
    await softDeleteItem(itemId);

    // The attachment must survive its item being retired (no cascade by design).
    const list = await listServices(gymId, umId);
    expect(list.body).toHaveLength(1);

    const res = await removeService(gymId, umId, created.body.id);
    expect(res.status).toBe(200);
    expect(res.body.ends_at).toBe(today());
  });
});

// #2126 stage 3n — the line the staff screen shows is looked up in the Product
// snapshot tables (`product_periodical_snapshots.source_id`), not in
// `member_products_recurrent_snapshot`.
describe('DELETE /user-memberships/:id/services/:serviceId — reads the Product snapshot (#2126 stage 3n)', () => {
  let gymId: string;

  beforeAll(async () => {
    gymId = await createTestGym('UMS Snapshot Lookup Gym');
    await createTestMembership(gymId, 'admin');
  });

  it('removes the line by the id the Services list reported', async () => {
    const umId = await createAssignedPlan(gymId);
    const itemId = await createProduct(gymId);
    const created = await addService(gymId, umId, { product_id: itemId, starts_at: dayOffset(-2) });
    expect(created.status).toBe(201);
    const list = await listServices(gymId, umId);
    expect(list.body).toHaveLength(1);

    const res = await removeService(gymId, umId, list.body[0].id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ id: list.body[0].id, deleted: false, ends_at: today() });
  });

  it('answers 404 for a line with no Product snapshot', async () => {
    const umId = await createAssignedPlan(gymId);
    const itemId = await createProduct(gymId);
    const created = await addService(gymId, umId, { product_id: itemId, starts_at: dayOffset(-2) });
    expect(created.status).toBe(201);
    await db.query('DELETE FROM product_periodical_snapshots WHERE gym_id = ? AND source_id = ?', [gymId, created.body.id]);

    expect((await removeService(gymId, umId, created.body.id)).status).toBe(404);
  });
});
