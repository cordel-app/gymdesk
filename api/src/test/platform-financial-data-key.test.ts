// Tests for the platform-financial-data-key.ts router
//
// #4828 stage 5, #4858 — a gym is created with a key, a superadmin generates the missing one and rotates the key that encrypts a gym's supplier IBANs: every account
// is re-encrypted or nothing changes, and neither a key nor an IBAN leaves through it.
import { randomBytes } from 'node:crypto';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { unwrapGymKey } from '../domain/financialDataEncryption';
import { db } from '../infra/db';
import { invalidateFeatureFlagsCache } from '../infra/featureFlags';
import { GYM_REGISTRATION_FIELDS, TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

// The token says who calls, not shared state: here both users send requests at the same time.
const SUPERADMIN = vi.hoisted(() => 'key-superadmin');

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockImplementation(async (token: string) => ({ sub: token === SUPERADMIN ? SUPERADMIN : 'test-user-id' })),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockImplementation(async (userId: string) => ({
          publicMetadata: userId === SUPERADMIN ? { platform_role: 'superadmin' } : {},
          fullName: userId === SUPERADMIN ? 'Key Operator' : 'Test User',
          firstName: 'Test',
          lastName: 'User',
          emailAddresses: [],
          primaryEmailAddressId: null,
        })),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
    })),
  };
});

const FLAGS = ['finance.expenses', 'finance.expenses.suppliers'];
const KEY_ENV = 'SUPPLIER_IBAN_ENCRYPTION_KEY';
const FORMER_KEY_ENV = 'FINANCIAL_DATA_ENCRYPTION_KEY';

const originalKey = process.env[KEY_ENV];
let originalFlags: { feature_key: string; enabled: number }[] = [];
let ddl: mysql.Connection; // MySQL refuses CREATE TRIGGER as a prepared statement, which `db.query` sends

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
  const [host, port] = process.env.CORDEL_FITNESS_DB_HOST!.split(':');
  ddl = await mysql.createConnection({
    host, port: Number(port ?? 3306), user: process.env.CORDEL_FITNESS_DB_USER,
    password: process.env.CORDEL_FITNESS_DB_PASSWORD, database: process.env.CORDEL_FITNESS_DB_NAME,
  });
});

afterAll(async () => {
  setKey(originalKey);
  for (const f of originalFlags) await setFlag(f.feature_key, f.enabled);
  await ddl?.end();
  await cleanupTestGyms();
  await db.end();
});

interface Account { gym: string; path: string; id: number; iban: string }

let ibanCount = 0;
/** A valid German IBAN, different on every call. */
function newIban(last4 = '3000'): string {
  const bban = String(++ibanCount).padStart(14, '7') + last4;
  return `DE${String(98n - BigInt(`${bban}131400`) % 97n).padStart(2, '0')}${bban}`;
}

async function newGym(): Promise<string> {
  const gym = await createTestGym('Key Rotation Gym');
  await createTestMembership(gym, 'admin');
  return gym;
}

function call(method: 'get' | 'post' | 'put' | 'delete', path: string, gym: string, body?: object) {
  const r = request[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
  return body ? r.send(body) : r;
}

const keyPath = (gym: string) => `/platform/gyms/${gym}/financial-data-key`;
const asOperator = { Authorization: `Bearer ${SUPERADMIN}` };
const getKey = (gym: string) => request.get(keyPath(gym)).set(asOperator);
const generate = (gym: string) => request.post(`${keyPath(gym)}/generate`).set(asOperator);
const rotate = (gym: string, version: unknown) => request.post(`${keyPath(gym)}/rotate`).set(asOperator).send({ version });

/** The path of a new supplier's bank accounts. */
async function supplierPath(gym: string): Promise<string> {
  const { insertId } = await db.query("INSERT INTO suppliers (gym_id, supplier_type, name) VALUES (?, 'company', 'Key supplier')", [gym]);
  return `/suppliers/${insertId}/bank-accounts`;
}

async function add(gym: string, path: string, iban = newIban()): Promise<Account> {
  const res = await call('post', path, gym, { account_holder: 'Iron SL', iban });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return { gym, path, id: res.body.id, iban };
}

/** Three accounts of two suppliers, by id. */
async function addThree(gym: string): Promise<Account[]> {
  const first = await supplierPath(gym);
  return [await add(gym, first), await add(gym, await supplierPath(gym)), await add(gym, first)];
}

const reveal = (a: Account) => call('post', `${a.path}/${a.id}/reveal`, a.gym);
async function expectReadable(accounts: Account[]) {
  for (const a of accounts) expect((await reveal(a)).body.iban).toBe(a.iban);
}

const rowsOf = async (table: string, gym: string) => (await db.query<any>(`SELECT * FROM ${table} WHERE gym_id = ? ORDER BY id`, [gym])).rows;
const stored = async (gym: string) => ({ keys: await rowsOf('gym_encryption_keys', gym), accounts: await rowsOf('supplier_bank_accounts', gym) });
const keyAudit = async (gym: string) => (await db.query<any>(
  "SELECT * FROM audit_logs WHERE entity_type = 'gym_encryption_key' AND entity_id = ? ORDER BY id", [gym])).rows;
/** The rotations; how a key was generated has its own tests. */
const auditRows = async (gym: string) => (await keyAudit(gym)).filter((r) => r.action !== 'key_generated');
const generations = async (gym: string) => (await keyAudit(gym)).filter((r) => r.action === 'key_generated');
const auditActions = async (gym: string) => (await auditRows(gym)).map((r) => r.action);

/** Every account and the one key left are on `version`. */
async function expectVersion(gym: string, version: number) {
  const { keys, accounts } = await stored(gym);
  expect(keys.map((k) => k.version)).toEqual([version]);
  expect(accounts.filter((a) => a.iban_key_version !== version)).toEqual([]);
}

describe('access and input', () => {
  it('refuses everyone but a superadmin', async () => {
    const gym = await newGym();
    await add(gym, await supplierPath(gym));
    const before = await stored(gym);
    expect((await request.get(keyPath(gym))).status).toBe(401);
    expect((await request.post(`${keyPath(gym)}/rotate`).send({ version: 1 })).status).toBe(401);
    expect((await call('get', keyPath(gym), gym)).status).toBe(403);
    expect((await call('post', `${keyPath(gym)}/rotate`, gym, { version: 1 })).status).toBe(403);
    expect(await stored(gym)).toEqual(before);
    expect(await auditRows(gym)).toEqual([]);
  });

  it('answers 404 for an unknown or a deleted gym', async () => {
    const deleted = await newGym();
    await add(deleted, await supplierPath(deleted));
    await db.query('UPDATE gyms SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [deleted]);
    for (const gym of ['00000000-0000-0000-0000-000000000000', deleted]) {
      expect((await getKey(gym)).status).toBe(404);
      expect((await rotate(gym, 1)).status).toBe(404);
    }
    await expectVersion(deleted, 1);
  });

  it('refuses a version that is not a positive whole number', async () => {
    const gym = await newGym();
    await add(gym, await supplierPath(gym));
    for (const version of [undefined, null, '1', 0, -1, 1.5]) expect((await rotate(gym, version)).status, String(version)).toBe(400);
    await expectVersion(gym, 1);
  });
});

describe('reading the key', () => {
  it('answers its version and its accounts, never the key', async () => {
    const gym = await newGym();
    expect((await getKey(gym)).body).toEqual({ configured: true, key: null, accounts: 0 });
    await addThree(gym);
    const res = await getKey(gym);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ configured: true, key: { version: 1, created_at: expect.any(String), created_by: 'Test User' }, accounts: 3 });
    const rotated = await rotate(gym, 1);
    expect(rotated.body).toEqual({ configured: true, key: { version: 2, created_at: expect.any(String), created_by: 'Key Operator' }, accounts: 3 });
    for (const answer of [res.text, rotated.text]) expect(answer).not.toMatch(/wrapped|v1:/);
  });

  it('says when the deployment has no key', async () => {
    const gym = await newGym();
    await add(gym, await supplierPath(gym));
    const key = process.env[KEY_ENV];
    try {
      setKey(undefined);
      expect((await getKey(gym)).body).toMatchObject({ configured: false, key: { version: 1 }, accounts: 1 });
    } finally {
      setKey(key);
    }
  });
});

describe('a new gym', () => {
  const GYM = { ...GYM_REGISTRATION_FIELDS, name: 'Born With A Key' };
  const create = () => request.post('/platform/gyms').set(asOperator).send(GYM);
  const countGyms = async () => Number((await db.query<any>('SELECT COUNT(*) AS n FROM gyms')).rows[0].n);
  const made: string[] = [];
  const track = (res: any) => { expect(res.status, res.text).toBe(201); made.push(res.body.id); return res.body.id as string; };
  afterAll(async () => {
    for (const id of made) {
      for (const table of ['supplier_bank_accounts', 'suppliers', 'gym_memberships']) await db.query(`DELETE FROM ${table} WHERE gym_id = ?`, [id]);
      await db.query('DELETE FROM gyms WHERE id = ?', [id]);
    }
  });

  it('has a key of its own at once, stored only wrapped and audited, and a copy gets another', async () => {
    const res = await create();
    const gym = track(res);
    const copyRes = await request.post(`/platform/gyms/${gym}/duplicate`).set(asOperator);
    const copy = track(copyRes);
    const keys = [];
    for (const id of [gym, copy]) {
      expect((await getKey(id)).body).toMatchObject({ configured: true, key: { version: 1, created_by: 'Key Operator' }, accounts: 0 });
      const { keys: [key] } = await stored(id);
      expect(key.wrapped_key).toMatch(/^v1:/);
      keys.push(unwrapGymKey(Buffer.from(process.env[KEY_ENV]!, 'base64'), id, 1, key.wrapped_key).toString('hex'));
      const audited = await generations(id);
      expect(audited).toHaveLength(1);
      expect(audited[0]).toMatchObject({ gym_id: id, actor_name: 'Key Operator', new_values: { version: 1 } });
      expect(JSON.stringify(audited)).not.toContain(key.wrapped_key);
    }
    expect(new Set(keys).size).toBe(2);
    for (const answer of [res.text, copyRes.text]) expect(answer).not.toMatch(/wrapped|v1:/);
    // The first bank account uses that key instead of creating one.
    await createTestMembership(gym, 'admin');
    await expectReadable([await add(gym, await supplierPath(gym))]);
    await expectVersion(gym, 1);
    expect(await generations(gym)).toHaveLength(1);
  });

  it.each([['missing', undefined], ['not valid', 'short']])('is not created while the master key is %s', async (_what, value) => {
    const source = await newGym();
    const before = await countGyms();
    const key = process.env[KEY_ENV];
    try {
      setKey(value);
      for (const res of [await create(), await request.post(`/platform/gyms/${source}/duplicate`).set(asOperator)]) {
        expect(res.status).toBe(503);
        expect(res.body.code).toBe('encryption_key_not_configured');
      }
    } finally {
      setKey(key);
    }
    expect(await countGyms()).toBe(before);
  });

  it('is not created when its key cannot be stored', async () => {
    const before = await countGyms();
    await ddl.query(`CREATE TRIGGER test_key_creation BEFORE INSERT ON gym_encryption_keys FOR EACH ROW
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'interrupted'`);
    try {
      expect((await create()).status).toBe(500);
    } finally {
      await ddl.query('DROP TRIGGER IF EXISTS test_key_creation');
    }
    expect(await countGyms()).toBe(before);
  });
});

describe('generating the first key of an older gym', () => {
  it('is for a superadmin, and for a gym that exists', async () => {
    const gym = await newGym();
    expect((await request.post(`${keyPath(gym)}/generate`)).status).toBe(401);
    expect((await call('post', `${keyPath(gym)}/generate`, gym)).status).toBe(403);
    expect((await stored(gym)).keys).toEqual([]);
    expect((await generate('00000000-0000-0000-0000-000000000000')).status).toBe(404);
  });

  it('creates it once, also for two requests at the same time, and it can then be rotated', async () => {
    const gym = await newGym();
    const both = await Promise.all([generate(gym), generate(gym)]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    const made = both.find((r) => r.status === 201)!;
    expect(made.body).toEqual({ configured: true, key: { version: 1, created_at: expect.any(String), created_by: 'Key Operator' }, accounts: 0 });
    expect(made.text).not.toMatch(/wrapped|v1:/);
    expect(await generations(gym)).toHaveLength(1);
    const accounts = await addThree(gym);
    expect((await rotate(gym, 1)).status).toBe(200);
    // A gym whose version 1 is gone still has a key.
    expect((await generate(gym)).status).toBe(409);
    await expectVersion(gym, 2);
    await expectReadable(accounts);
  });

  it('stores nothing without a master key, and works once there is one', async () => {
    const gym = await newGym();
    const key = process.env[KEY_ENV];
    try {
      setKey(undefined);
      expect((await generate(gym)).status).toBe(503);
    } finally {
      setKey(key);
    }
    expect((await stored(gym)).keys).toEqual([]);
    expect(await keyAudit(gym)).toEqual([]);
    expect((await generate(gym)).status).toBe(201);
  });

  it('is audited too when the first bank account creates the key', async () => {
    const gym = await newGym();
    await addThree(gym);
    const rows = await generations(gym);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ gym_id: gym, actor_user_id: TEST_USER_ID, new_values: { version: 1 } });
  });
});

describe('a key stored under the former name of the master key', () => {
  it('stays readable next to a different new one, and a rotation moves it', async () => {
    const gym = await newGym();
    const accounts = await addThree(gym);
    const [key, former] = [process.env[KEY_ENV]!, process.env[FORMER_KEY_ENV]];
    try {
      process.env[FORMER_KEY_ENV] = key;
      setKey(undefined);
      // The former name alone does not replace the master key.
      expect((await getKey(gym)).body.configured).toBe(false);
      expect((await reveal(accounts[0])).status).toBe(503);
      setKey(randomBytes(32).toString('base64'));
      await expectReadable(accounts);
      expect((await rotate(gym, 1)).status).toBe(200);
      delete process.env[FORMER_KEY_ENV];
      await expectReadable(accounts);
    } finally {
      setKey(key);
      if (former === undefined) delete process.env[FORMER_KEY_ENV]; else process.env[FORMER_KEY_ENV] = former;
    }
  });
});

describe('rotating', () => {
  it("re-encrypts every account of the gym, a deleted supplier's too, and no other gym's", async () => {
    const [gym, other] = [await newGym(), await newGym()];
    const accounts = await addThree(gym);
    const otherAccounts = await addThree(other);
    const deleted = await add(gym, await supplierPath(gym));
    const supplier = deleted.path.replace('/bank-accounts', '');
    expect((await call('delete', supplier, gym)).status).toBeLessThan(300);
    // Old dates: one that is written again shows, also within the same second.
    await db.query("UPDATE supplier_bank_accounts SET modified_at = '2026-01-02 03:04:05', last_viewed_at = '2026-01-03 04:05:06' WHERE id = ?", [accounts[0].id]);
    const before = await stored(gym);
    const otherBefore = await stored(other);

    expect((await rotate(gym, 1)).status).toBe(200);

    const after = await stored(gym);
    const unchanged = (rows: any[]) => rows.map(({ iban_encrypted: _i, iban_key_version: _v, ...rest }) => rest);
    expect(unchanged(after.accounts)).toEqual(unchanged(before.accounts));
    await expectVersion(gym, 2);
    const ciphertexts = [...before.accounts, ...after.accounts].map((a) => a.iban_encrypted);
    expect(new Set(ciphertexts).size).toBe(8);
    expect(after.keys[0].wrapped_key).not.toBe(before.keys[0].wrapped_key);
    expect(await stored(other)).toEqual(otherBefore);

    await db.query('UPDATE suppliers SET deleted_at = NULL WHERE id = ?', [supplier.split('/').at(-1)]);
    await expectReadable([...accounts, deleted, ...otherAccounts]);
  });

  it('can be repeated, and a later account uses the new key', async () => {
    const gym = await newGym();
    const accounts = await addThree(gym);
    expect((await rotate(gym, 1)).status).toBe(200);
    accounts.push(await add(gym, await supplierPath(gym)));
    await expectVersion(gym, 2);
    expect((await rotate(gym, 2)).status).toBe(200);
    await expectVersion(gym, 3);
    await expectReadable(accounts);
  });

  it('works with no account left, and needs a key to replace', async () => {
    const gym = await newGym();
    expect((await rotate(gym, 1)).status).toBe(409);
    expect((await stored(gym)).keys).toEqual([]);
    const { path, id } = await add(gym, await supplierPath(gym));
    expect((await call('delete', `${path}/${id}`, gym)).status).toBe(204);
    expect((await rotate(gym, 1)).body).toMatchObject({ key: { version: 2 }, accounts: 0 });
    await expectVersion(gym, 2);
    await expectReadable([await add(gym, path)]);
  });

  it('does not rotate twice for a repeated request', async () => {
    const gym = await newGym();
    const accounts = await addThree(gym);
    expect((await rotate(gym, 1)).status).toBe(200);
    const before = await stored(gym);
    for (const version of [1, 3]) expect((await rotate(gym, version)).status).toBe(409);
    expect(await stored(gym)).toEqual(before);
    for (const version of [2, 3, 4]) {
      const both = await Promise.all([rotate(gym, version), rotate(gym, version)]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      await expectVersion(gym, version + 1);
    }
    await expectReadable(accounts);
  });
});

describe('a rotation that fails', () => {
  async function trigger(table: string, event: 'INSERT' | 'UPDATE', body: string) {
    await ddl.query(`CREATE TRIGGER test_key_rotation BEFORE ${event} ON ${table} FOR EACH ROW BEGIN ${body} END`);
    return async () => { await ddl.query('DROP TRIGGER IF EXISTS test_key_rotation'); };
  }
  function masterKey(value: string | undefined) {
    const key = process.env[KEY_ENV];
    setKey(value);
    return async () => setKey(key);
  }
  const rotated = 'NEW.iban_key_version <> OLD.iban_key_version';

  // [what goes wrong, its status, how many of the three accounts can be read meanwhile, its cause → its removal]
  it.each<[string, number, number, (accounts: Account[], gym: string) => Promise<() => Promise<void>>]>([
    ['an account that cannot be decrypted', 503, 2, async (accounts) => {
      const { id } = accounts[2];
      const { rows: [row] } = await db.query<any>('SELECT iban_encrypted FROM supplier_bank_accounts WHERE id = ?', [id]);
      const write = (value: string) => db.query('UPDATE supplier_bank_accounts SET iban_encrypted = ? WHERE id = ?', [value, id]);
      await write(`v1:${randomBytes(50).toString('base64')}`);
      return async () => { await write(row.iban_encrypted); };
    }],
    ['no master key', 503, 0, async () => masterKey(undefined)],
    ['another master key', 503, 0, async () => masterKey(randomBytes(32).toString('base64'))],
    ['an interruption at the last account', 500, 3, async (accounts) => trigger('supplier_bank_accounts', 'UPDATE',
      `IF NEW.id = ${accounts[2].id} AND ${rotated} THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'interrupted'; END IF;`)],
    ['an IBAN that is not stored as it was written', 503, 3, async (accounts) => trigger('supplier_bank_accounts', 'UPDATE',
      `IF NEW.id = ${accounts[2].id} AND ${rotated} THEN SET NEW.iban_encrypted = OLD.iban_encrypted; END IF;`)],
    // The first and the last account share supplier and last four digits, so the value decrypts, to the wrong IBAN.
    ["an account stored with another one's IBAN", 503, 3, async (accounts) => trigger('supplier_bank_accounts', 'UPDATE',
      `IF NEW.id = ${accounts[0].id} AND ${rotated} THEN SET @other_iban = NEW.iban_encrypted; END IF;
       IF NEW.id = ${accounts[2].id} AND ${rotated} THEN SET NEW.iban_encrypted = @other_iban; END IF;`)],
    ['a key that is not stored as it was written', 503, 3, async (_accounts, gym) => trigger('gym_encryption_keys', 'INSERT',
      `IF NEW.gym_id = '${gym}' THEN SET NEW.wrapped_key = CONCAT('v1:', REVERSE(SUBSTRING(NEW.wrapped_key, 4))); END IF;`)],
  ])('changes nothing: %s', async (_what, status, readable, breakIt) => {
    const gym = await newGym();
    const accounts = await addThree(gym);
    const repair = await breakIt(accounts, gym);
    try {
      const before = await stored(gym);
      const res = await rotate(gym, 1);
      expect(res.status, res.text).toBe(status);
      expect(await stored(gym)).toEqual(before);
      expect(await auditActions(gym)).toEqual(['key_rotation_started', 'key_rotation_failed']);
      await expectReadable(accounts.slice(0, readable));
    } finally {
      await repair();
    }
    await expectReadable(accounts);
    expect((await rotate(gym, 1)).status).toBe(200);
    await expectVersion(gym, 2);
    await expectReadable(accounts);
  });
});

describe('audit', () => {
  it('records who rotated the key and how it ended, never a key or an IBAN', async () => {
    const gym = await newGym();
    const accounts = await addThree(gym);
    const { keys: oldKeys } = await stored(gym);
    await rotate(gym, 1);
    expect(await auditActions(gym)).toEqual(['key_rotation_started', 'key_rotation_completed']);
    await rotate(gym, 1);
    const rows = await auditRows(gym);
    expect(rows.map((r) => r.action).slice(2)).toEqual(['key_rotation_started', 'key_rotation_failed']);
    for (const row of rows) expect(row).toMatchObject({ gym_id: gym, actor_user_id: SUPERADMIN, actor_name: 'Key Operator' });
    expect(rows[1].new_values).toEqual({ version: 2, accounts: 3 });
    const text = JSON.stringify(rows);
    const secrets = [...accounts.flatMap((a) => [a.iban, a.iban.slice(4, -4)]), ...[...oldKeys, ...(await stored(gym)).keys].map((k) => k.wrapped_key)];
    for (const secret of [...secrets, process.env[KEY_ENV]!, 'v1:']) expect(text).not.toContain(secret);
  });
});

describe('a gym at work', () => {
  it('keeps every IBAN right while accounts are added, edited and read', async () => {
    const gym = await newGym();
    const accounts = [...await addThree(gym), ...await addThree(gym)];
    for (let round = 1; round <= 8; round++) {
      const shared = accounts[0].path;
      const edited = [accounts[0], accounts[4]].map((account) => ({ account, before: account.iban, after: newIban() }));
      const newcomers = [shared, accounts[1].path, await supplierPath(gym)].map((path) => ({ path, iban: newIban() }));
      const later = (ms: number) => new Promise((done) => setTimeout(done, ms));
      const [rotation, created, edits, reveals] = await Promise.all([
        later(round * 3).then(() => rotate(gym, round)), // a different moment of the others' work each round
        Promise.all(newcomers.map(({ path, iban }) => call('post', path, gym, { account_holder: 'Iron SL', iban }))),
        Promise.all(edited.map(({ account: a, after }) => call('put', `${a.path}/${a.id}`, gym, { iban: after }))),
        Promise.all(accounts.slice(0, 6).map(async (account) => ({ account, res: await reveal(account) }))),
      ]);
      expect(rotation.status, rotation.text).toBe(200);
      for (const res of edits) expect(res.status, res.text).toBe(200);
      for (const { account, res } of reveals) {
        expect(res.status, res.text).toBe(200);
        // An account being edited shows its IBAN from before or after, nothing else.
        const edit = edited.find((e) => e.account === account);
        expect(edit ? [edit.before, edit.after] : [account.iban]).toContain(res.body.iban);
      }
      for (const { account, after } of edited) account.iban = after;
      for (const [i, res] of created.entries()) {
        expect(res.status, res.text).toBe(201);
        accounts.push({ gym, ...newcomers[i], id: res.body.id });
      }
      await expectVersion(gym, round + 1);
    }
    await expectReadable(accounts);
  });

  it('lets the primary account change meanwhile', async () => {
    const gym = await newGym();
    const path = await supplierPath(gym);
    const accounts = [await add(gym, path), await add(gym, path), await add(gym, path)];
    const primary = (a: Account) => call('put', `${a.path}/${a.id}`, gym, { is_primary: true });
    expect((await primary(accounts[0])).status).toBe(200);
    // Somebody else holds the account in the middle until both are at work: the rotation has the
    // first account and is on its way to the last, the change has the last one and needs the first.
    let both: Promise<Awaited<ReturnType<typeof rotate>>[]>;
    await db.transaction(async (tx) => {
      await tx.query('SELECT id FROM supplier_bank_accounts WHERE id = ? FOR UPDATE', [accounts[1].id]);
      const rotation = rotate(gym, 1).then((r) => r);
      await new Promise((done) => setTimeout(done, 300));
      both = Promise.all([rotation, primary(accounts[2]).then((r) => r)]);
      await new Promise((done) => setTimeout(done, 300));
    });
    const [rotation, change] = await both!;
    expect([rotation.status, change.status], `${rotation.text} ${change.text}`).toEqual([200, 200]);
    await expectVersion(gym, 2);
    await expectReadable(accounts);
  });
});
