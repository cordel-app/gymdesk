// Tests for the supplier-bank-accounts.ts router
//
// #4828 stage 4 — a supplier's bank accounts: the IBAN is stored encrypted, revealed only to an
// Admin or an Accountant, and every action leaves an audit row that never holds it.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { invalidateFeatureFlagsCache } from '../infra/featureFlags';
import { TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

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
const KEY_ENV = 'FINANCIAL_DATA_ENCRYPTION_KEY';
const IBAN = 'ES9121000418450200051332';
const OTHER_IBAN = 'DE89370400440532013000';

const originalKey = process.env[KEY_ENV];
let originalFlags: { feature_key: string; enabled: number }[] = [];
let gymId: string;
let otherGymId: string; // TEST_USER_ID is its admin too

async function setFlag(key: string, enabled: number) {
  await db.query('UPDATE feature_flags SET enabled = ? WHERE feature_key = ?', [enabled, key]);
  invalidateFeatureFlagsCache();
}

function setKey(value: string | undefined) {
  if (value === undefined) delete process.env[KEY_ENV];
  else process.env[KEY_ENV] = value;
}

beforeAll(async () => {
  setKey(randomBytes(32).toString('base64'));
  const { rows } = await db.query<{ feature_key: string; enabled: number }>(
    'SELECT feature_key, enabled FROM feature_flags WHERE feature_key IN (?, ?)', FLAGS);
  originalFlags = rows;
  for (const key of FLAGS) await setFlag(key, 1);
  gymId = await createTestGym('Bank Accounts Gym');
  otherGymId = await createTestGym('Bank Accounts Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  for (const role of ['accountant', 'front_desk', 'nutritionist'] as const) await createTestMembership(gymId, role, `bank-${role}`);
});

afterAll(async () => {
  setKey(originalKey);
  for (const f of originalFlags) await setFlag(f.feature_key, f.enabled);
  await cleanupTestGyms();
  await db.end();
});

type Method = 'get' | 'post' | 'put' | 'delete';

function call(method: Method, path: string, body?: object, gym = gymId) {
  const r = request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
  return body ? r.send(body) : r;
}

async function as(role: string, method: Method, path: string, body?: object) {
  caller.userId = `bank-${role}`;
  try {
    return await call(method, path, body);
  } finally {
    caller.userId = TEST_USER_ID;
  }
}

/** The path of a new supplier's bank accounts. */
async function supplierPath(gym = gymId): Promise<string> {
  const { insertId } = await db.query("INSERT INTO suppliers (gym_id, supplier_type, name) VALUES (?, 'company', 'Bank supplier')", [gym]);
  return `/suppliers/${insertId}/bank-accounts`;
}

const input = (overrides: object = {}) => ({ account_holder: 'Iron SL', iban: IBAN, bic: 'CAIXESBB', ...overrides });

async function add(path: string, overrides: object = {}, gym = gymId) {
  const res = await call('post', path, input(overrides), gym);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body;
}

const stored = async (id: number) => (await db.query<any>('SELECT * FROM supplier_bank_accounts WHERE id = ?', [id])).rows[0];
const auditRows = async (id: number) => (await db.query<any>(
  "SELECT * FROM audit_logs WHERE entity_type = 'supplier_bank_account' AND entity_id = ? ORDER BY id", [String(id)])).rows;

describe('access', () => {
  it('refuses a request without a session and a role without Finance', async () => {
    const path = await supplierPath();
    expect((await request.get(path).set('x-gym-id', gymId)).status).toBe(401);
    expect((await as('nutritionist', 'get', path)).status).toBe(403);
  });

  it('lets only an Admin write, and only an Admin or an Accountant see the IBAN', async () => {
    const path = await supplierPath();
    const { id } = await add(path);
    for (const role of ['accountant', 'front_desk']) {
      expect((await as(role, 'get', path)).status).toBe(200);
      expect((await as(role, 'post', path, input())).status).toBe(403);
      expect((await as(role, 'put', `${path}/${id}`, { bic: null })).status).toBe(403);
      expect((await as(role, 'post', `${path}/${id}/verify`, { iban: IBAN })).status).toBe(403);
      expect((await as(role, 'delete', `${path}/${id}`)).status).toBe(403);
    }
    expect((await as('front_desk', 'post', `${path}/${id}/reveal`)).status).toBe(403);
    expect((await stored(id)).last_viewed_at).toBeNull();
    expect((await as('accountant', 'post', `${path}/${id}/reveal`)).body.iban).toBe(IBAN);
    expect((await call('post', `${path}/${id}/reveal`)).body.iban).toBe(IBAN);
  });

  it('refuses every route while the section is off', async () => {
    const path = await supplierPath();
    const { id } = await add(path);
    await setFlag('finance.expenses.suppliers', 0);
    try {
      expect((await call('get', path)).status).toBe(403);
      expect((await call('post', `${path}/${id}/reveal`)).status).toBe(403);
    } finally {
      await setFlag('finance.expenses.suppliers', 1);
    }
  });

  it("never reaches another gym's account, another supplier's or a deleted supplier's", async () => {
    const foreign = await supplierPath(otherGymId);
    const other = await add(foreign, {}, otherGymId);
    const own = await supplierPath();
    for (const path of [foreign, own]) {
      expect((await call('post', `${path}/${other.id}/reveal`)).status).toBe(404);
      expect((await call('put', `${path}/${other.id}`, { bic: null })).status).toBe(404);
      expect((await call('post', `${path}/${other.id}/verify`, { iban: IBAN })).status).toBe(404);
      expect((await call('delete', `${path}/${other.id}`)).status).toBe(404);
    }
    expect((await call('get', foreign)).status).toBe(404);
    expect((await call('post', foreign, input())).status).toBe(404);
    const { id } = await add(own);
    await call('delete', own.replace('/bank-accounts', ''));
    expect((await call('get', own)).status).toBe(404);
    expect((await call('post', `${own}/${id}/reveal`)).status).toBe(404);
  });
});

describe('storing the IBAN', () => {
  it('encrypts it and answers only its last four digits', async () => {
    const path = await supplierPath();
    const account = await add(path, { iban: 'es91 2100 0418 4502 0005 1332', bic: 'caixesbb' });
    expect(account).toMatchObject({
      account_holder: 'Iron SL', iban_last4: '1332', bic: 'CAIXESBB', is_primary: false, verification_status: 'not_verified',
      last_viewed_at: null, last_viewed_by: null, modified_at: null,
    });
    expect(account.created_by).toBeTruthy();
    const list = await call('get', path);
    expect(list.body.items).toEqual([account]);
    for (const answer of [account, list.body]) expect(JSON.stringify(answer)).not.toMatch(/ES91|iban_encrypted|key_version/);
    expect(JSON.stringify(await stored(account.id))).not.toContain(IBAN.slice(4, -4));
  });

  it('uses one key per gym, stored only wrapped, also when two first accounts arrive at once', async () => {
    const gym = await createTestGym('Bank Accounts New Gym');
    await createTestMembership(gym, 'admin');
    const paths = await Promise.all([supplierPath(gym), supplierPath(gym), supplierPath(gym)]);
    const accounts = await Promise.all(paths.map((p) => add(p, {}, gym)));
    for (const [i, a] of accounts.entries()) {
      expect((await call('post', `${paths[i]}/${a.id}/reveal`, undefined, gym)).body.iban).toBe(IBAN);
    }
    await add(await supplierPath());
    const { rows } = await db.query<any>('SELECT gym_id, version, wrapped_key FROM gym_encryption_keys WHERE gym_id IN (?, ?)', [gym, gymId]);
    expect(rows.map((r) => r.gym_id).sort()).toEqual([gym, gymId].sort());
    expect(new Set(rows.map((r) => r.wrapped_key)).size).toBe(2);
  });

  it.each([
    ['iban', 'ES9121000418450200051333'], ['iban', ''], ['iban', null], ['bic', 'NOPE'], ['account_holder', ' '], ['is_primary', 'yes'],
  ])('refuses %s = %s without repeating it', async (field, value) => {
    const res = await call('post', await supplierPath(), input({ [field]: value }));
    expect(res.status).toBe(400);
    if (value && field === 'iban') expect(JSON.stringify(res.body)).not.toContain(value);
  });

  it('stores nothing without a master key, and cannot read with another one', async () => {
    const path = await supplierPath();
    const { id } = await add(path);
    const key = process.env[KEY_ENV];
    try {
      setKey(undefined);
      expect((await call('post', path, input())).status).toBe(503);
      expect((await call('post', `${path}/${id}/reveal`)).status).toBe(503);
      setKey(randomBytes(32).toString('base64'));
      expect((await call('post', `${path}/${id}/reveal`)).status).toBe(503);
      expect((await call('get', path)).body.items).toHaveLength(1);
      // A reveal that failed is not a view.
      expect((await stored(id)).last_viewed_at).toBeNull();
      expect((await auditRows(id)).map((r) => r.action)).toEqual(['create']);
    } finally {
      setKey(key);
    }
    expect((await call('post', `${path}/${id}/reveal`)).body.iban).toBe(IBAN);
  });
});

describe('revealing', () => {
  it('records who saw it, each time, and is never cached', async () => {
    const path = await supplierPath();
    const { id } = await add(path);
    const res = await call('post', `${path}/${id}/reveal`);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.account.last_viewed_at).not.toBeNull();
    expect(res.body.account.last_viewed_by).toBeTruthy();
    expect(res.body.account.modified_at).toBeNull();
    await as('accountant', 'post', `${path}/${id}/reveal`);
    const views = (await auditRows(id)).filter((r) => r.action === 'reveal_iban');
    expect(views.map((r) => r.actor_user_id)).toEqual([TEST_USER_ID, 'bank-accountant']);
  });
});

describe('verifying', () => {
  it('keeps the outcome of comparing the IBAN, not the click', async () => {
    const path = await supplierPath();
    const { id } = await add(path);
    expect((await call('post', `${path}/${id}/verify`, {})).status).toBe(400);
    expect((await call('post', `${path}/${id}/verify`, { iban: 'ES00' })).status).toBe(400);
    expect((await stored(id)).verification_status).toBe('not_verified');
    const failed = (await call('post', `${path}/${id}/verify`, { iban: OTHER_IBAN })).body;
    expect(failed.verification_status).toBe('failed');
    const verified = (await call('post', `${path}/${id}/verify`, { iban: 'ES91 2100 0418 4502 0005 1332' })).body;
    expect(verified.verification_status).toBe('verified');
    expect(verified.verification_checked_at).not.toBeNull();
    expect(verified.verification_checked_by).toBeTruthy();
    expect((await auditRows(id)).filter((r) => r.action === 'verify')).toHaveLength(2);
  });

  it('is lost when the holder, the IBAN or the BIC changes, and only then', async () => {
    const path = await supplierPath();
    const { id } = await add(path);
    const verify = (iban = IBAN) => call('post', `${path}/${id}/verify`, { iban });
    await verify();
    // The same values again are not a change.
    const same = (await call('put', `${path}/${id}`, { ...input(), is_primary: true })).body;
    expect(same).toMatchObject({ verification_status: 'verified', is_primary: true });
    for (const change of [{ account_holder: 'Steel SL' }, { bic: null }, { iban: OTHER_IBAN }]) {
      const res = (await call('put', `${path}/${id}`, change)).body;
      expect(res).toMatchObject({ verification_status: 'not_verified', verification_checked_at: null, verification_checked_by: null });
      expect((await verify('iban' in change ? OTHER_IBAN : IBAN)).body.verification_status).toBe('verified');
    }
    expect((await call('get', path)).body.items[0]).toMatchObject({ iban_last4: '3000', account_holder: 'Steel SL', bic: null });
    expect((await call('post', `${path}/${id}/reveal`)).body.iban).toBe(OTHER_IBAN);
  });
});

describe('notes (#4883)', () => {
  it('belong to one account, and are kept until they are changed', async () => {
    const path = await supplierPath();
    const a = await add(path, { notes: '  Rent only ' });
    const b = await add(path, { iban: OTHER_IBAN });
    expect([a.notes, b.notes]).toEqual(['Rent only', null]);
    await call('post', `${path}/${a.id}/verify`, { iban: IBAN });
    // A request without notes keeps them, and new notes do not touch the verification.
    expect((await call('put', `${path}/${a.id}`, { is_primary: true })).body.notes).toBe('Rent only');
    expect((await call('put', `${path}/${a.id}`, { notes: 'Rent and water' })).body)
      .toMatchObject({ notes: 'Rent and water', verification_status: 'verified', iban_last4: '1332' });
    const list = (await call('get', path)).body.items;
    expect(list.map((x: any) => x.notes)).toEqual(['Rent and water', null]);
    expect((await call('put', `${path}/${a.id}`, { notes: '' })).body.notes).toBeNull();
    expect((await call('put', `${path}/${b.id}`, { notes: 'x'.repeat(501) })).status).toBe(400);
  });

  it('never reach the audit log', async () => {
    const path = await supplierPath();
    const { id } = await add(path, { notes: 'Private remark' });
    await call('put', `${path}/${id}`, { notes: 'Private remark two' });
    await call('delete', `${path}/${id}`);
    const rows = await auditRows(id);
    expect(rows.map((r) => r.action)).toEqual(['create', 'update', 'delete']);
    expect(JSON.stringify(rows)).not.toContain('Private remark');
  });
});

describe('primary account', () => {
  it('is at most one per supplier', async () => {
    const path = await supplierPath();
    const a = await add(path, { is_primary: true });
    const b = await add(path, { is_primary: true, iban: OTHER_IBAN });
    const primary = async () => (await call('get', path)).body.items.filter((x: any) => x.is_primary).map((x: any) => x.id);
    expect(await primary()).toEqual([b.id]);
    await call('put', `${path}/${a.id}`, { is_primary: true });
    expect(await primary()).toEqual([a.id]);
    // Another supplier has its own.
    expect((await add(await supplierPath(), { is_primary: true })).is_primary).toBe(true);
    await call('put', `${path}/${a.id}`, { is_primary: false });
    expect(await primary()).toEqual([]);
    await Promise.all([a, b].map((x) => call('put', `${path}/${x.id}`, { is_primary: true })));
    expect(await primary()).toHaveLength(1);
  });
});

describe('deleting and audit', () => {
  it('removes the row for good and keeps its history', async () => {
    const path = await supplierPath();
    const { id } = await add(path, { is_primary: true });
    expect((await call('delete', `${path}/${id}`)).status).toBe(204);
    expect(await stored(id)).toBeUndefined();
    expect((await call('delete', `${path}/${id}`)).status).toBe(404);
    expect((await auditRows(id)).map((r) => r.action)).toEqual(['create', 'delete']);
  });

  it('never writes an IBAN in the audit log', async () => {
    const path = await supplierPath();
    const { id } = await add(path, { account_holder: 'H'.repeat(255) });
    await call('put', `${path}/${id}`, { iban: OTHER_IBAN });
    await call('post', `${path}/${id}/verify`, { iban: IBAN });
    await call('post', `${path}/${id}/reveal`);
    await call('delete', `${path}/${id}`);
    const rows = await auditRows(id);
    expect(rows.map((r) => r.action)).toEqual(['create', 'update', 'verify', 'reveal_iban', 'delete']);
    const text = JSON.stringify(rows);
    expect(text).toContain('3000');
    for (const secret of [IBAN, OTHER_IBAN, IBAN.slice(4, 20), OTHER_IBAN.slice(4, 18), 'v1:']) expect(text).not.toContain(secret);
  });
});
