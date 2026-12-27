// #4784 — document numbers and notes of Members and Staff are encrypted in the database and
// readable through the API: create, edit, search, profile completion, refund receipts, the
// audit log, a value that cannot be read, and the operator script.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const pdf = vi.hoisted(() => ({ taxId: undefined as string | null | undefined }));
vi.mock('../lib/refund-receipt-pdf', () => ({
  generateRefundReceiptPdf: async (data: any) => { pdf.taxId = data.customer.taxId; return Buffer.from('%PDF-1.4'); },
}));

import { db } from '../infra/db';
import { encryptStoredPersonalData } from '../api/personal-data-backfill';
import { anonymizePerson, erasePerson } from '../api/personal-data-retention';
import { PERSONAL_DATA_KEY_ENV } from '../domain/personalDataEncryption';
import {
  TEST_AUTH_HEADER, TEST_USER_ID, cleanupTestGyms, createTestDraftAssignment, createTestGym, createTestMembership,
  ensureTestProductSet, eventually, request,
} from './helpers';

const KEY = randomBytes(32).toString('base64');
const OTHER_KEY = randomBytes(32).toString('base64');
const savedKey = process.env[PERSONAL_DATA_KEY_ENV];
const useKey = (key: string | null) => {
  if (key === null) delete process.env[PERSONAL_DATA_KEY_ENV]; else process.env[PERSONAL_DATA_KEY_ENV] = key;
};

let gymId: string;
let otherGymId: string;
let seq = 0;
const email = () => `pde-${Date.now()}-${(seq += 1)}@test.com`;
const auth = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

const newMember = async (body: object = {}, gym = gymId) => {
  const res = await auth(request.post('/members'), gym)
    .send({ first_name: 'Nia', last_name: 'Fuentes', email: email(), location_type: 'online', ...body });
  expect(res.status).toBe(201);
  return res.body;
};
const newStaff = async (body: object = {}) => {
  const res = await auth(request.post('/staff'))
    .send({ first_name: 'Pau', last_name: 'Roca', email: email(), profile: 'Front Desk', hire_date: '2026-01-01', ...body });
  expect(res.status).toBe(201);
  return res.body;
};
const rowOf = async (table: 'members' | 'staff', id: number) =>
  (await db.query<any>(`SELECT * FROM ${table} WHERE id = ?`, [id])).rows[0];
const search = async (value: string, path = '/members') =>
  (await auth(request.get(`${path}?nif_nie_passport=${encodeURIComponent(value)}`))).body.map((r: any) => r.id);
const auditRows = (entityType: string, id: number, n: number) => eventually(
  async () => (await db.query<any>('SELECT * FROM audit_logs WHERE gym_id = ? AND entity_type = ? AND entity_id = ? ORDER BY id',
    [gymId, entityType, String(id)])).rows,
  (rows) => rows.length >= n);

beforeAll(async () => {
  gymId = await createTestGym('Personal Data Gym');
  otherGymId = await createTestGym('Personal Data Other Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
});
beforeEach(() => useKey(KEY));
afterAll(async () => {
  useKey(savedKey ?? null);
  await cleanupTestGyms();
  await db.end();
});

describe('with a key', () => {
  it('stores a Member\'s document number and notes encrypted, on create and on edit, and answers them readable', async () => {
    const m = await newMember({ nif_nie_passport: '12345678z', notes: 'v1: bad knee' });
    expect(m).toMatchObject({ nif_nie_passport: '12345678Z', notes: 'v1: bad knee' });
    expect(m).not.toHaveProperty('nif_nie_passport_hash');
    let row = await rowOf('members', m.id);
    expect(row.nif_nie_passport).toMatch(/^enc:v1:/);
    expect(row.notes).toMatch(/^enc:v1:/);
    expect(row.nif_nie_passport_hash).toMatch(/^[0-9a-f]{64}$/);

    const put = await auth(request.put(`/members/${m.id}`)).send({ nif_nie_passport: 'X1234567L', notes: 'x'.repeat(3000) });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({ nif_nie_passport: 'X1234567L', notes: 'x'.repeat(3000) });
    row = await rowOf('members', m.id);
    expect(JSON.stringify(row)).not.toMatch(/X1234567L|xxx/);
    expect((await auth(request.get(`/members/${m.id}`))).body.nif_nie_passport).toBe('X1234567L');
    expect((await auth(request.get('/members'))).body.find((r: any) => r.id === m.id).nif_nie_passport).toBe('X1234567L');

    expect((await auth(request.put(`/members/${m.id}`)).send({ notes: 'x'.repeat(3001) })).status).toBe(400);
    // Clearing the fields clears the hash with them.
    await auth(request.put(`/members/${m.id}`)).send({ nif_nie_passport: null, notes: null });
    expect(await rowOf('members', m.id)).toMatchObject({ nif_nie_passport: null, nif_nie_passport_hash: null, notes: null });
  });

  it('stores the Health notes encrypted through both of their routes, and never replaces one it cannot read (#4786)', async () => {
    const m = await newMember({ health_notes: 'Asthma', notes: 'Pays in cash' });
    expect(m.health_notes).toBe('Asthma');
    const editNotes = (health_notes: string | null) => auth(request.put(`/members/${m.id}/health-notes`)).send({ health_notes });
    const stored = async () => (await rowOf('members', m.id)).health_notes;
    expect(await stored()).toMatch(/^enc:v1:/);
    expect((await editNotes('Knee surgery')).body).toMatchObject({ health_notes: 'Knee surgery', notes: 'Pays in cash' });
    expect(await stored()).toMatch(/^enc:v1:/);
    expect((await auth(request.put(`/members/${m.id}`)).send({ health_notes: 'x'.repeat(3000) })).body.health_notes).toBe('x'.repeat(3000));
    const sealed = await stored();
    expect(sealed).toMatch(/^enc:v1:/);
    expect(JSON.stringify(await auditRows('member', m.id, 3))).not.toMatch(/Asthma|Knee|xxx/);

    useKey(OTHER_KEY);
    expect((await auth(request.get(`/members/${m.id}`))).body.health_notes).toBeNull();
    expect((await editNotes('New')).status).toBe(409);
    expect((await editNotes(null)).status).toBe(200);
    expect((await auth(request.put(`/members/${m.id}`)).send({ phone: '700', health_notes: null })).status).toBe(200);
    expect(await stored()).toBe(sealed);
  });

  it('does the same for Staff, duplicate included', async () => {
    const s = await newStaff({ national_id: 'y 7654321 g', notes: 'Prefers mornings' });
    expect(s).toMatchObject({ national_id: 'y 7654321 g', notes: 'Prefers mornings' });
    const copy = await auth(request.post(`/staff/${s.id}/duplicate`));
    expect(copy.status).toBe(201);
    expect(copy.body).toMatchObject({ national_id: 'y 7654321 g', notes: 'Prefers mornings' });
    const put = await auth(request.put(`/staff/${s.id}`)).send({ national_id: 'ZZ-99', notes: 'Prefers evenings' });
    expect(put.body).toMatchObject({ national_id: 'ZZ-99', notes: 'Prefers evenings' });
    expect((await auth(request.patch(`/staff/${s.id}/deactivate`))).body).toMatchObject({ national_id: 'ZZ-99', notes: 'Prefers evenings' });
    expect((await auth(request.get(`/staff/${s.id}`))).body).toMatchObject({ national_id: 'ZZ-99', notes: 'Prefers evenings' });
    expect((await auth(request.get('/staff'))).body.find((r: any) => r.id === copy.body.id).notes).toBe('Prefers mornings');
    for (const id of [s.id, copy.body.id]) {
      expect(await rowOf('staff', id)).toMatchObject({
        national_id: expect.stringMatching(/^enc:v1:/), notes: expect.stringMatching(/^enc:v1:/),
        national_id_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
    }
  });

  it('finds a Member by the complete number only, ignoring case and spaces, encrypted or still plain, in the gym only', async () => {
    const encrypted = await newMember({ nif_nie_passport: 'AB0012345' });
    const elsewhere = await newMember({ nif_nie_passport: 'AB0012345' }, otherGymId);
    useKey(null);
    const plain = await newMember({ nif_nie_passport: 'AB0012345' });
    useKey(KEY);
    expect((await rowOf('members', plain.id)).nif_nie_passport).toBe('AB0012345');
    for (const typed of ['AB0012345', ' ab 0012 345 ']) {
      const found = await search(typed);
      expect(found.sort()).toEqual([encrypted.id, plain.id].sort());
      expect(found).not.toContain(elsewhere.id);
    }
    expect(await search('AB0012')).toEqual([]);

    const um = await createTestDraftAssignmentFor(encrypted.id);
    expect(await search('ab0012345', '/user-memberships')).toEqual([um]);
    expect(await search('AB0012', '/user-memberships')).toEqual([]);
    const detail = await auth(request.get(`/user-memberships/${um}`));
    expect(detail.body.member_nif_nie_passport).toBe('AB0012345');
  });

  it('keeps the audit log readable for the Gym Manager and unreadable in the database', async () => {
    const m = await newMember({ nif_nie_passport: 'AUDIT12345', notes: 'Secret allergy' });
    await auditRows('member', m.id, 1);
    const s = await newStaff({ national_id: 'STAFFAUDIT1', notes: 'Secret contract' });
    await auth(request.put(`/staff/${s.id}`)).send({ national_id: 'STAFFAUDIT1', notes: 'Secret raise' });
    const stored = [...await auditRows('member', m.id, 1), ...await auditRows('staff', s.id, 2)];
    expect(JSON.stringify(stored)).not.toMatch(/Secret|AUDIT12345|STAFFAUDIT1|_hash/);
    const read = await auth(request.get(`/audit-logs?entity_type=staff&entity_id=${s.id}&action=update`));
    expect(read.body.items[0].previous_values).toMatchObject({ notes: 'Secret contract', national_id: '*******DIT1' });
    expect(read.body.items[0].new_values.notes).toBe('Secret raise');
  });

  it('prints the Member\'s number on a refund receipt', async () => {
    const m = await newMember({ nif_nie_passport: '12345678Z' });
    const eventId = await paidEvent(m.id);
    expect((await auth(request.post(`/payments/billing-events/${eventId}/refund`)).send({ kind: 'full' })).status).toBe(201);
    const { rows } = await db.query<any>('SELECT id FROM refund_receipts WHERE billing_event_id = ?', [eventId]);
    expect((await auth(request.get(`/payments/refund-receipts/${rows[0].id}`))).status).toBe(200);
    expect(pdf.taxId).toBe('12345678Z');
  });

  it('removes both, and the hash, when the record is erased and anonymized', async () => {
    const m = await newMember({ nif_nie_passport: 'RETAIN123', notes: 'Asthma' });
    await auditRows('member', m.id, 1);
    // The number written whole in a free text of another entry is found through the decrypted value.
    await db.query(`INSERT INTO audit_logs (gym_id, action, entity_type, entity_id, new_values, source)
                    VALUES (?, 'update', 'center', '1', '{"text":"asked by RETAIN123"}', 'admin')`, [gymId]);
    await db.query('UPDATE members SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [m.id]);
    expect(await erasePerson('member', m.id, gymId, null)).toBe('erased');
    expect((await rowOf('members', m.id)).notes).toBeNull();
    await anonymizePerson('member', m.id, gymId);
    expect(await rowOf('members', m.id)).toMatchObject({ nif_nie_passport: null, nif_nie_passport_hash: null });
    const { rows } = await db.query<any>("SELECT id FROM audit_logs WHERE gym_id = ? AND CAST(new_values AS CHAR) LIKE '%RETAIN123%'", [gymId]);
    expect(rows).toEqual([]);
  });
});

describe('a value that cannot be decrypted', () => {
  it.each([['another key', OTHER_KEY], ['no key', null]])('%s: reads as empty, and saving never overwrites it', async (_name, key) => {
    const m = await newMember({ nif_nie_passport: '12345678Z', notes: 'Kept' });
    const s = await newStaff({ national_id: 'KEEP-1', notes: 'Kept' });
    const before = { m: await rowOf('members', m.id), s: await rowOf('staff', s.id) };
    useKey(key);

    for (const path of ['/members', '/staff']) expect((await auth(request.get(path))).status).toBe(200);
    expect((await auth(request.get(`/members/${m.id}`))).body).toMatchObject({ nif_nie_passport: null, notes: null });
    expect((await auth(request.get(`/staff/${s.id}`))).body).toMatchObject({ national_id: null, notes: null });

    // The form shows them empty and sends them back empty.
    expect((await auth(request.put(`/members/${m.id}`)).send({ phone: '600', nif_nie_passport: null, notes: '' })).status).toBe(200);
    expect((await auth(request.put(`/staff/${s.id}`)).send({ mobile_phone: '600', national_id: null, notes: null })).status).toBe(200);
    // A new value is refused, and nothing of that save is written.
    expect((await auth(request.put(`/members/${m.id}`)).send({ phone: '700', notes: 'New' })).status).toBe(409);
    expect((await auth(request.put(`/staff/${s.id}`)).send({ mobile_phone: '700', national_id: 'NEW' })).status).toBe(409);

    const after = { m: await rowOf('members', m.id), s: await rowOf('staff', s.id) };
    expect(after.m).toMatchObject({
      phone: '600', nif_nie_passport: before.m.nif_nie_passport, nif_nie_passport_hash: before.m.nif_nie_passport_hash, notes: before.m.notes });
    expect(after.s).toMatchObject({
      mobile_phone: '600', national_id: before.s.national_id, national_id_hash: before.s.national_id_hash, notes: before.s.notes });
    useKey(KEY);
    expect((await auth(request.get(`/members/${m.id}`))).body).toMatchObject({ nif_nie_passport: '12345678Z', notes: 'Kept' });
  });
});

describe('the Member\'s own profile', () => {
  const COMPLETE = { first_name: 'Laia', last_name: 'Ferrer', phone: '600', nif_nie_passport: '12345678Z', gender: 'Woman' };

  it('completes with an encrypted number, and one that cannot be read is neither missing nor replaced', async () => {
    const gym = await createTestGym('Personal Data Member Gym');
    await createTestMembership(gym, 'member');
    const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
      [gym, 'Laia', email(), TEST_USER_ID]);
    expect((await auth(request.get('/me/profile'), gym)).body.profile_missing_fields).toContain('nif_nie_passport');
    const done = await auth(request.put('/me/profile/completion'), gym).send(COMPLETE);
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ nif_nie_passport: '12345678Z', profile_missing_fields: [] });
    const { nif_nie_passport: stored } = await rowOf('members', Number(insertId));
    expect(stored).toMatch(/^enc:v1:/);

    useKey(OTHER_KEY);
    const profile = await auth(request.get('/me/profile'), gym);
    expect(profile.body).toMatchObject({ nif_nie_passport: null, profile_missing_fields: [] });
    expect(profile.body).not.toHaveProperty('document_unreadable');
    const again = await auth(request.put('/me/profile/completion'), gym).send({ ...COMPLETE, phone: '700', nif_nie_passport: 'X1234567L' });
    expect(again.status).toBe(200);
    expect(await rowOf('members', Number(insertId))).toMatchObject({ phone: '700', nif_nie_passport: stored });
    await db.query('UPDATE members SET clerk_user_id = NULL WHERE id = ?', [insertId]);
  });
});

describe('the operator script', () => {
  const run = (execute: boolean) => encryptStoredPersonalData({ execute, batchSize: 2 });

  it('encrypts what is stored plain, audit copies included; the dry run writes nothing and a second run finds nothing', async () => {
    useKey(null);
    const m = await newMember({ nif_nie_passport: 'PLAINDOC1', notes: 'Plain note', health_notes: 'Plain health note' });
    const s = await newStaff({ national_id: 'PLAINDOC2', notes: 'Plain staff note' });
    const gone = await newMember({ nif_nie_passport: 'PLAINDOC3' });
    await db.query('UPDATE members SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [gone.id]);
    await auditRows('member', m.id, 1);
    await auditRows('staff', s.id, 1);
    // An entry from before the numbers were masked.
    await db.query(`INSERT INTO audit_logs (gym_id, action, entity_type, entity_id, new_values, source)
                    VALUES (?, 'create', 'user_membership', '1', '{"member_nif_nie_passport":"PLAINDOC1"}', 'admin')`, [gymId]);
    await expect(run(true)).rejects.toThrow(PERSONAL_DATA_KEY_ENV);
    const modified = (await rowOf('members', m.id)).modified_at;

    useKey(KEY);
    const dry = await run(false);
    expect(dry.plain).toBeGreaterThanOrEqual(6);
    expect(dry.auditEntries).toBeGreaterThanOrEqual(3);
    expect((await rowOf('members', m.id)).nif_nie_passport).toBe('PLAINDOC1');

    expect(await run(true)).toEqual(dry);
    const { rows: [left] } = await db.query<any>(
      `SELECT (SELECT COUNT(*) FROM members WHERE nif_nie_passport NOT LIKE 'enc:v1:%' OR notes NOT LIKE 'enc:v1:%' OR health_notes NOT LIKE 'enc:v1:%') AS members,
              (SELECT COUNT(*) FROM staff WHERE national_id NOT LIKE 'enc:v1:%' OR notes NOT LIKE 'enc:v1:%') AS staff,
              (SELECT COUNT(*) FROM audit_logs WHERE CONCAT_WS(' ', previous_values, new_values) REGEXP 'PLAINDOC|Plain note|Plain staff note') AS audit`);
    expect(left).toEqual({ members: 0, staff: 0, audit: 0 });
    expect((await rowOf('members', m.id)).modified_at).toEqual(modified);
    expect((await auth(request.get(`/members/${m.id}`))).body).toMatchObject({ nif_nie_passport: 'PLAINDOC1', notes: 'Plain note', health_notes: 'Plain health note' });
    expect((await auth(request.get(`/staff/${s.id}`))).body).toMatchObject({ national_id: 'PLAINDOC2', notes: 'Plain staff note' });
    expect(await search('plaindoc1')).toEqual([m.id]);
    const log = await auth(request.get(`/audit-logs?entity_type=member&entity_id=${m.id}`));
    expect(log.body.items[0].new_values.notes).toBe('Plain note');

    expect(await run(true)).toMatchObject({ plain: 0, auditEntries: 0, alreadyEncrypted: dry.plain + dry.alreadyEncrypted });
    useKey(OTHER_KEY);
    const foreign = await run(true);
    expect(foreign).toMatchObject({ plain: 0, auditEntries: 0 });
    expect(foreign.unreadable).toBe(foreign.alreadyEncrypted);
  });
});

async function createTestDraftAssignmentFor(memberId: number): Promise<number> {
  const { insertId: planId } = await db.query(
    "INSERT INTO membership_plans (gym_id, name, lifecycle_status) VALUES (?, ?, 'active')", [gymId, `PDE ${seq}`]);
  return createTestDraftAssignment(gymId, memberId, Number(planId));
}

async function paidEvent(memberId: number): Promise<number> {
  const { rows: [ct] } = await db.query<any>("SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1");
  const setId = await ensureTestProductSet(gymId, memberId);
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, product_set_id, member_id, event_type, amount, charge_type_id, source, attempt_count,
                                 receipt_number, receipt_issued_at)
     VALUES (?, ?, ?, 'payment_recorded', '40.00', ?, 'system', 1, '2026-7777', UTC_TIMESTAMP())`, [gymId, setId, memberId, ct.id]);
  await db.query(`INSERT INTO billing_event_lines (gym_id, billing_event_id, kind, item_name, quantity, amount)
                  VALUES (?, ?, 'product', 'Fee', 1, '40.00')`, [gymId, insertId]);
  await db.query(
    `INSERT INTO payment_requests (gym_id, member_id, amount, currency, charge_type_id, billing_event_id, status, provider,
                                   provider_order, source, attempt, method, payment_method_name, created_at, completed_at)
     VALUES (?, ?, '40.00', 'EUR', ?, ?, 'completed', 'manual', UUID(), 'manual', 1, 'cash', 'Cash', UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
    [gymId, memberId, ct.id, insertId]);
  return Number(insertId);
}
