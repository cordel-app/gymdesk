// #3615 — exactly one default tax rate per gym, and new plans take it.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request, GYM_REGISTRATION_FIELDS } from './helpers';

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockResolvedValue({
          publicMetadata: { platform_role: 'superadmin' },
          fullName: 'Test User', firstName: 'Test', lastName: 'User',
          emailAddresses: [], primaryEmailAddressId: null,
        }),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
      invitations: {
        createInvitation: vi.fn().mockResolvedValue({ id: 'inv-test-id' }),
        revokeInvitation: vi.fn().mockResolvedValue({}),
      },
    })),
  };
});

const extraGymIds: string[] = [];

afterAll(async () => {
  if (extraGymIds.length > 0) {
    const marks = extraGymIds.map(() => '?').join(',');
    await db.query(`DELETE FROM products WHERE gym_id IN (${marks})`, extraGymIds);
    await db.query(`DELETE FROM gyms WHERE id IN (${marks})`, extraGymIds);
  }
  await cleanupTestGyms();
  await db.end();
});

async function rate(gymId: string, name: string, opts: { system?: 0 | 1; isDefault?: 0 | 1; status?: string } = {}) {
  const { insertId } = await db.query(
    `INSERT INTO tax_rates (gym_id, name, rate_percent, is_system, is_default, status)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [gymId, name, opts.system ? 21 : 10, opts.system ?? 0, opts.isDefault ?? 0, opts.status ?? 'active'],
  );
  return insertId as number;
}

async function defaults(gymId: string): Promise<number[]> {
  const { rows } = await db.query<{ id: number }>(
    'SELECT id FROM tax_rates WHERE gym_id = ? AND is_default = 1 AND deleted_at IS NULL', [gymId]);
  return rows.map((r) => Number(r.id));
}

const as = (gymId: string) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId });

describe('default tax rate', () => {
  let gymId: string;
  let standard: number;
  let reduced: number;

  beforeAll(async () => {
    gymId = await createTestGym('Taxes Default Gym');
    await createTestMembership(gymId, 'admin');
    standard = await rate(gymId, 'Standard VAT', { system: 1, isDefault: 1 });
    reduced = await rate(gymId, 'Reduced VAT');
  });

  it('lists the default first and marks it', async () => {
    const res = await request.get('/taxes').set(as(gymId));
    expect(res.status).toBe(200);
    expect(res.body[0].id).toBe(standard);
    expect(Number(res.body[0].is_default)).toBe(1);
    expect(Number(res.body.find((r: any) => r.id === reduced).is_default)).toBe(0);
  });

  it('a new plan with no rate named saves the default rate', async () => {
    const res = await request.post('/membership-plans').set(as(gymId)).send({ name: 'Default Tax Plan' });
    expect(res.status).toBe(201);
    expect(Number(res.body.tax_rate_id)).toBe(standard);
  });

  it('the default can be neither deactivated nor deleted', async () => {
    const off = await request.post(`/taxes/${standard}/deactivate`).set(as(gymId));
    expect(off.status).toBe(409);
    expect(off.body.error).toBe('default_tax_rate');
    const put = await request.put(`/taxes/${standard}`).set(as(gymId)).send({ status: 'inactive', confirmImpact: true });
    expect(put.status).toBe(409);
    const del = await request.delete(`/taxes/${standard}`).set(as(gymId));
    expect(del.status).toBe(409);
    expect(await defaults(gymId)).toEqual([standard]);
  });

  it('making another rate the default replaces the previous one, and persists', async () => {
    const res = await request.post(`/taxes/${reduced}/default`).set(as(gymId));
    expect(res.status).toBe(200);
    expect(Number(res.body.is_default)).toBe(1);
    expect(await defaults(gymId)).toEqual([reduced]);

    const list = await request.get('/taxes').set(as(gymId));
    expect(list.body[0].id).toBe(reduced);

    const plan = await request.post('/membership-plans').set(as(gymId)).send({ name: 'Reduced Tax Plan' });
    expect(Number(plan.body.tax_rate_id)).toBe(reduced);

    // The previous default is an ordinary rate again.
    const off = await request.post(`/taxes/${standard}/deactivate`).set(as(gymId));
    expect(off.status).toBe(200);
  });

  it('refuses an inactive rate as the default and leaves the current one', async () => {
    const res = await request.post(`/taxes/${standard}/default`).set(as(gymId));
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('tax_rate_inactive');
    expect(await defaults(gymId)).toEqual([reduced]);
  });

  it('is idempotent on the current default', async () => {
    const res = await request.post(`/taxes/${reduced}/default`).set(as(gymId));
    expect(res.status).toBe(200);
    expect(await defaults(gymId)).toEqual([reduced]);
  });

  it('the database refuses a second default for one gym', async () => {
    await expect(rate(gymId, 'Second Default', { isDefault: 1 })).rejects.toThrow();
  });

  it("is tenant-scoped: another gym's rate is a 404", async () => {
    const other = await createTestGym('Taxes Default Other Gym');
    const foreign = await rate(other, 'Foreign VAT');
    const res = await request.post(`/taxes/${foreign}/default`).set(as(gymId));
    expect(res.status).toBe(404);
    expect(await defaults(other)).toEqual([]);
  });

  it('requires authentication', async () => {
    const res = await request.post(`/taxes/${reduced}/default`).set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });
});

describe('new gyms', () => {
  it('a gym created through Cordel has exactly one default: its Standard VAT', async () => {
    const res = await request.post('/platform/gyms').set('Authorization', TEST_AUTH_HEADER)
      .send({ ...GYM_REGISTRATION_FIELDS, name: `Test Default Tax ${Date.now()}` });
    expect(res.status).toBe(201);
    extraGymIds.push(res.body.id);
    const { rows } = await db.query<any>(
      'SELECT name, rate_percent, is_system FROM tax_rates WHERE gym_id = ? AND is_default = 1', [res.body.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0].name).toBe('Standard VAT');
    expect(Number(rows[0].rate_percent)).toBe(21);
  });
});

describe('migration 503 backfill', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const migration = require('../infra/migrations/503_tax_rates_default.js');
  const knexLike = {
    raw: async (sql: string, bindings: unknown[] = []) => [(await db.query<any>(sql, bindings as any[])).rows],
    schema: { hasColumn: async () => true },
  };

  it('defaults an existing gym to its system rate and points a "Default" plan at it', async () => {
    const gymId = await createTestGym('Taxes Backfill Gym');
    await rate(gymId, 'Another VAT');
    const system = await rate(gymId, 'Standard VAT', { system: 1 });
    const { insertId: planId } = await db.query(
      `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, tax_rate_id)
       VALUES (?, 'Legacy Default Plan', 'draft', 'staff_only', NULL)`, [gymId]);

    await migration.up(knexLike);

    expect(await defaults(gymId)).toEqual([system]);
    const { rows } = await db.query<any>('SELECT tax_rate_id FROM membership_plans WHERE id = ?', [planId]);
    expect(Number(rows[0].tax_rate_id)).toBe(system);
  });

  it('falls back to the lowest-id active rate for a gym with no system rate, and leaves a set default alone', async () => {
    const gymA = await createTestGym('Taxes Backfill No System');
    await rate(gymA, 'Inactive VAT', { status: 'inactive' });
    const first = await rate(gymA, 'First VAT');
    await rate(gymA, 'Second VAT');
    const gymB = await createTestGym('Taxes Backfill Already Set');
    await rate(gymB, 'Standard VAT', { system: 1 });
    const chosen = await rate(gymB, 'Chosen VAT', { isDefault: 1 });

    await migration.up(knexLike);

    expect(await defaults(gymA)).toEqual([first]);
    expect(await defaults(gymB)).toEqual([chosen]);
  });
});
