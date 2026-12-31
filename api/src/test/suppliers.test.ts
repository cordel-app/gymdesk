// Tests for the suppliers.ts router
//
// #4828 stage 3 — Finance → Expenses → Suppliers. The section's flag and its parent are seeded off,
// so this file switches both on and puts back what it found. Callers are plain users, since a
// superadmin bypasses flags and permissions.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { invalidateFeatureFlagsCache } from '../infra/featureFlags';
import {
  TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, eventually, request,
} from './helpers';

// Who the next requests come from. `as()` changes the user for one call.
const caller = vi.hoisted(() => ({ userId: 'test-user-id', superadmin: false }));

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockImplementation(async () => ({ sub: caller.userId })),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockImplementation(async () => ({
          publicMetadata: caller.superadmin ? { platform_role: 'superadmin' } : {},
          fullName: 'Test User',
          firstName: 'Test',
          lastName: 'User',
          emailAddresses: [],
          primaryEmailAddressId: null,
        })),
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

const FLAGS = ['finance.expenses', 'finance.expenses.suppliers'];
const READERS = ['accountant', 'front_desk'] as const;
const EXCLUDED = ['trainer_performance', 'nutritionist'] as const;

let originalFlags: { feature_key: string; enabled: number }[] = [];
let gymId: string;
let otherGymId: string; // TEST_USER_ID is its admin too

async function setFlag(key: string, enabled: number) {
  await db.query('UPDATE feature_flags SET enabled = ? WHERE feature_key = ?', [enabled, key]);
  invalidateFeatureFlagsCache();
}

beforeAll(async () => {
  const { rows } = await db.query<{ feature_key: string; enabled: number }>(
    'SELECT feature_key, enabled FROM feature_flags WHERE feature_key IN (?, ?)', FLAGS);
  originalFlags = rows;
  for (const key of FLAGS) await setFlag(key, 1);
  gymId = await createTestGym('Suppliers Gym');
  otherGymId = await createTestGym('Suppliers Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  for (const role of [...READERS, ...EXCLUDED]) await createTestMembership(gymId, role, `suppliers-${role}`);
});

afterAll(async () => {
  for (const f of originalFlags) await setFlag(f.feature_key, f.enabled);
  await cleanupTestGyms();
  await db.end();
});

type Method = 'get' | 'post' | 'put' | 'delete';

function call(method: Method, path: string, body?: object, gym = gymId) {
  const r = request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
  return body ? r.send(body) : r;
}

async function as(userId: string, method: Method, path: string, body?: object) {
  caller.userId = userId;
  try {
    return await call(method, path, body);
  } finally {
    caller.userId = TEST_USER_ID;
  }
}

let sequence = 0;
const input = (overrides: object = {}) => ({ supplier_type: 'company', name: `Supplier ${++sequence}`, ...overrides });

async function createSupplier(overrides: object = {}, gym = gymId) {
  const res = await call('post', '/suppliers', input(overrides), gym);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

async function createCategory(name: string, gym = gymId, status = 'active'): Promise<number> {
  const { insertId } = await db.query('INSERT INTO expense_categories (gym_id, name, status) VALUES (?, ?, ?)', [gym, name, status]);
  return insertId;
}

async function auditRow(action: string, id: number) {
  return eventually(async () => {
    const { rows } = await db.query<any>(
      "SELECT * FROM audit_logs WHERE gym_id = ? AND entity_type = 'supplier' AND entity_id = ? AND action = ?",
      [gymId, String(id), action]);
    return rows[0] ?? null;
  }, (row) => row !== null);
}

describe('access', () => {
  it('refuses a request without a session', async () => {
    expect((await request.get('/suppliers').set('x-gym-id', gymId)).status).toBe(401);
  });

  it.each(READERS)('lets %s read and not write', async (role) => {
    const supplier = await createSupplier();
    expect((await as(`suppliers-${role}`, 'get', '/suppliers')).status).toBe(200);
    expect((await as(`suppliers-${role}`, 'get', `/suppliers/${supplier.id}`)).status).toBe(200);
    expect((await as(`suppliers-${role}`, 'post', '/suppliers', input())).status).toBe(403);
    expect((await as(`suppliers-${role}`, 'put', `/suppliers/${supplier.id}`, { name: 'X' })).status).toBe(403);
    expect((await as(`suppliers-${role}`, 'delete', `/suppliers/${supplier.id}`)).status).toBe(403);
  });

  it.each(EXCLUDED)('refuses %s', async (role) => {
    expect((await as(`suppliers-${role}`, 'get', '/suppliers')).status).toBe(403);
  });

  it.each(FLAGS)('refuses every route while %s is off', async (flag) => {
    const supplier = await createSupplier();
    await setFlag(flag, 0);
    try {
      for (const path of ['/suppliers', '/suppliers/options', `/suppliers/${supplier.id}`]) {
        expect((await call('get', path)).status, path).toBe(403);
      }
      expect((await call('post', '/suppliers', input())).status).toBe(403);
    } finally {
      await setFlag(flag, 1);
    }
  });

  it("never reaches another gym's supplier", async () => {
    const other = await createSupplier({}, otherGymId);
    expect((await call('get', `/suppliers/${other.id}`)).status).toBe(404);
    expect((await call('put', `/suppliers/${other.id}`, { name: 'Taken' })).status).toBe(404);
    expect((await call('delete', `/suppliers/${other.id}`)).status).toBe(404);
    expect((await call('get', '/suppliers?limit=200')).body.items.map((s: any) => s.id)).not.toContain(other.id);
    expect((await call('get', `/suppliers/${other.id}`, undefined, otherGymId)).body.name).toBe(other.name);
  });
});

describe('creating and editing', () => {
  it('stores every field, with codes, tax id and website normalised', async () => {
    const category_id = await createCategory('Stored category');
    const supplier = await createSupplier({
      name: '  Iron & Co ', legal_name: 'Iron and Company SL', tax_id: 'b-1234567.8', tax_country_code: 'es',
      email: 'billing@iron.example', phone: '+34 600 000 000', website: 'iron.example/shop',
      address_line_1: 'Street 1', address_line_2: 'Floor 2', postal_code: '08001', city: 'Barcelona', region: 'Barcelona',
      country_code: 'US', category_id, default_payment_method: 'direct_debit', payment_terms_days: 30, currency_code: 'usd', notes: 'Ask for Joan', status: 'inactive',
    });
    expect(supplier).toMatchObject({
      supplier_type: 'company', name: 'Iron & Co', legal_name: 'Iron and Company SL', tax_id: 'B12345678', tax_country_code: 'ES',
      email: 'billing@iron.example', website: 'https://iron.example/shop', address_line_2: 'Floor 2', postal_code: '08001',
      country_code: 'US', category_id, category_name: 'Stored category', default_payment_method: 'direct_debit', payment_terms_days: 30, currency_code: 'USD',
      notes: 'Ask for Joan', status: 'inactive', modified_at: null,
    });
    expect(supplier.created_by).toBeTruthy();
  });

  it('needs only a type and a name, and starts active', async () => {
    expect(await createSupplier({ supplier_type: 'individual' })).toMatchObject({ status: 'active', tax_id: null, category_id: null });
    expect((await call('post', '/suppliers', { name: 'No type' })).status).toBe(400);
    expect((await call('post', '/suppliers', { supplier_type: 'company', name: '  ' })).status).toBe(400);
  });

  it.each([
    ['supplier_type', 'charity'], ['status', 'archived'], ['email', 'not-an-email'], ['tax_country_code', 'XX'],
    ['country_code', 'Spain'], ['currency_code', 'XYZ'], ['payment_terms_days', -1], ['payment_terms_days', 1.5],
    ['payment_terms_days', 366], ['default_payment_method', 'cheque'], ['website', 'javascript:alert(1)'], ['website', 'ftp://files.example'], ['name', 'x'.repeat(256)],
  ])('refuses %s = %s', async (field, value) => {
    expect((await call('post', '/suppliers', input({ [field]: value }))).status).toBe(400);
  });

  it('changes only what is sent, clears with null and records who changed it', async () => {
    const supplier = await createSupplier({ phone: '600', city: 'Girona' });
    const res = await call('put', `/suppliers/${supplier.id}`, { city: null, status: 'inactive' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: supplier.name, phone: '600', city: null, status: 'inactive' });
    expect(res.body.modified_at).not.toBeNull();
    expect(res.body.modified_by).toBeTruthy();
    expect((await call('put', `/suppliers/${supplier.id}`, { name: '' })).status).toBe(400);
  });
});

describe('category', () => {
  it("takes one of the gym's active categories and keeps one made inactive later", async () => {
    const foreign = await createCategory('Foreign', otherGymId);
    const inactive = await createCategory('Inactive', gymId, 'inactive');
    for (const category_id of [foreign, inactive]) {
      expect((await call('post', '/suppliers', input({ category_id }))).status).toBe(400);
    }
    const kept = await createCategory('Kept');
    const supplier = await createSupplier({ category_id: kept });
    await db.query("UPDATE expense_categories SET status = 'inactive' WHERE id = ?", [kept]);
    expect((await call('put', `/suppliers/${supplier.id}`, { category_id: kept, phone: '1' })).status).toBe(200);
    expect((await call('put', `/suppliers/${supplier.id}`, { category_id: foreign })).status).toBe(400);
  });

  it("offers the gym's categories with the countries and currencies", async () => {
    const own = await createCategory('Offered');
    const foreign = await createCategory('Not offered', otherGymId);
    const { body } = await call('get', '/suppliers/options');
    const ids = body.categories.map((c: any) => c.id);
    expect(ids).toContain(own);
    expect(ids).not.toContain(foreign);
    expect(body.countries).toContain('ES');
    expect(body.currencies).toContain('EUR');
  });

  it('cannot be deleted while a supplier uses it', async () => {
    const { rows } = await db.query<{ enabled: number }>("SELECT enabled FROM feature_flags WHERE feature_key = 'finance.expenses.expenses'");
    await setFlag('finance.expenses.expenses', 1);
    try {
      const id = await createCategory('Used by a supplier');
      const supplier = await createSupplier({ category_id: id });
      const refused = await call('delete', `/expense-categories/${id}`);
      expect(refused.status).toBe(409);
      expect(refused.body.code).toBe('expense_category_in_use');
      await call('delete', `/suppliers/${supplier.id}`);
      expect((await call('delete', `/expense-categories/${id}`)).status).toBe(204);
    } finally {
      await setFlag('finance.expenses.expenses', rows[0].enabled);
    }
  });
});

describe('list', () => {
  it('filters by text, status and type, sorts and pages', async () => {
    const a = await createSupplier({ name: 'Zeta listing', tax_id: 'ES-99.887', status: 'inactive' });
    const b = await createSupplier({ name: 'Alpha listing', legal_name: 'Quartz Holdings', supplier_type: 'individual' });
    const ids = async (query: string) => (await call('get', `/suppliers?${query}`)).body.items.map((s: any) => s.id);
    expect(await ids('q=listing')).toEqual([b.id, a.id]);
    expect(await ids('q=listing&sort=name&order=desc')).toEqual([a.id, b.id]);
    expect(await ids('q=quartz')).toEqual([b.id]);
    expect(await ids('q=es%2099-887')).toEqual([a.id]);
    expect(await ids('q=listing&status=inactive')).toEqual([a.id]);
    expect(await ids('q=listing&supplier_type=individual&status=')).toEqual([b.id]);
    // A wildcard is text, not a pattern.
    expect(await ids('q=%25')).toEqual([]);
    const page = (await call('get', '/suppliers?q=listing&limit=1&offset=1')).body;
    expect(page).toMatchObject({ total: 2, limit: 1, offset: 1 });
    expect(page.items.map((s: any) => s.id)).toEqual([a.id]);
    expect((await call('get', '/suppliers?status=gone')).status).toBe(400);
  });
});

describe('deleting', () => {
  it('hides the supplier and keeps its row', async () => {
    const supplier = await createSupplier();
    expect((await call('delete', `/suppliers/${supplier.id}`)).status).toBe(204);
    expect((await call('get', `/suppliers/${supplier.id}`)).status).toBe(404);
    expect((await call('put', `/suppliers/${supplier.id}`, { name: 'Back' })).status).toBe(404);
    expect((await call('delete', `/suppliers/${supplier.id}`)).status).toBe(404);
    expect((await call('get', `/suppliers?q=${encodeURIComponent(supplier.name)}`)).body.items.map((s: any) => s.id)).not.toContain(supplier.id);
    const { rows } = await db.query<any>('SELECT deleted_at, deleted_by FROM suppliers WHERE id = ?', [supplier.id]);
    expect(rows[0].deleted_at).not.toBeNull();
    expect(rows[0].deleted_by).toBeTruthy();
  });
});

describe('audit', () => {
  it("records changes without the notes or an individual's tax id", async () => {
    const supplier = await createSupplier({ supplier_type: 'individual', tax_id: '12345678Z', notes: 'Private remark' });
    await call('put', `/suppliers/${supplier.id}`, { supplier_type: 'company', tax_id: 'B87654321', phone: '611' });
    await call('delete', `/suppliers/${supplier.id}`);
    const rows = [await auditRow('create', supplier.id), await auditRow('update', supplier.id), await auditRow('delete', supplier.id)];
    const text = JSON.stringify(rows);
    expect(text).toContain('611');
    for (const secret of ['12345678Z', 'B87654321', 'Private remark']) expect(text).not.toContain(secret);
  });

  it("keeps a company's tax id", async () => {
    const supplier = await createSupplier({ tax_id: 'B11112222' });
    expect(JSON.stringify(await auditRow('create', supplier.id))).toContain('B11112222');
  });
});
