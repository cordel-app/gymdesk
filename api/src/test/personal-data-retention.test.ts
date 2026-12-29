// #4783 — the personal data of deleted Members and Staff, against the real stack: the job
// (`POST /personal-data-retention/run`) and the Recycle Bin's erase and restore. Only R2 is
// mocked. The database is shared, so a run is scoped to this file's gyms through a Debug run
// or judged on this file's own rows.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const deleteStorageObject = vi.hoisted(() => vi.fn());
vi.mock('../infra/storage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../infra/storage')>()),
  storageKeyFromObjectUrl: (url: string) => (url?.startsWith('https://r2.test/') ? url.slice('https://r2.test/'.length) : null),
  deleteStorageObject,
}));

import { db } from '../infra/db';
import { PERSON_COLUMNS, PERSON_TABLES } from '../domain/personalDataRetention';
import {
  TEST_AUTH_HEADER, activateTestAssignment, cleanupTestGyms, createTestDraftAssignment, createTestGym,
  createTestMembership, ensureTestProductSet, eventually, request,
} from './helpers';

const SECRET = 'personal-data-retention-test-secret';
const ENV = ['INTERNAL_JOBS_SECRET', 'PERSONAL_DATA_RETENTION_ENABLED'] as const;
const before = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

let gym: string;
let otherGym: string;
let seq = 0;
const uniq = () => `${Date.now()}${(seq += 1)}`;

const run = (mode?: 'debug' | 'sandbox', gymId = gym) => {
  const r = request.post('/personal-data-retention/run').set('X-Internal-Secret', SECRET);
  return mode ? r.set('x-job-run-mode', mode).set('x-job-gym-scope', gymId) : r;
};
const bin = (method: 'get' | 'post', path: string, gymId = gym) =>
  request[method](`/recycle-bin${path}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

async function deletedMember(daysAgo: number, over: Record<string, unknown> = {}, gymId = gym) {
  const n = uniq();
  const row: Record<string, unknown> = {
    gym_id: gymId, name: `Ana ${n}`, first_name: 'Ana', last_name: n, email: `ana-${n}@example.com`, phone: '600111222',
    nif_nie_passport: `X${n.slice(-8)}`, address: 'Main St 1', date_of_birth: '1990-01-02', gender: 'female',
    emergency_contact: 'Mum 600', notes: 'asthma',
    image_url: `https://r2.test/pre/members/${n}.webp`, image_thumbnail_url: `https://r2.test/pre/members/${n}-thumbnail.webp`,
    ...over,
  };
  const { insertId } = await db.query(
    `INSERT INTO members (${Object.keys(row).join(', ')}, deleted_at)
     VALUES (${Object.keys(row).map(() => '?').join(', ')}, UTC_TIMESTAMP() - INTERVAL ? DAY)`,
    [...Object.values(row), daysAgo]);
  return { id: Number(insertId), name: row.name as string, email: row.email as string };
}
async function deletedStaff(daysAgo: number) {
  const n = uniq();
  const { insertId } = await db.query(
    `INSERT INTO staff (gym_id, first_name, last_name, email, mobile_phone, national_id, date_of_birth, emergency_contact,
                        emergency_phone, notes, image_url, profile, employment_status, current_status, hire_date, deleted_at)
     VALUES (?, 'Pau', ?, ?, '600333444', ?, '1980-01-01', 'Dad', '600', 'bad knee', ?, 'Personal Trainer', 'active',
             'available', '2020-01-01', UTC_TIMESTAMP() - INTERVAL ? DAY)`,
    [gym, n, `pau-${n}@example.com`, `S${n}`, `https://r2.test/pre/staff/${n}.webp`, daysAgo]);
  return { id: Number(insertId), name: `Pau ${n}`, email: `pau-${n}@example.com` };
}
const load = async (table: 'members' | 'staff', id: number) =>
  (await db.query<any>(`SELECT * FROM ${table} WHERE id = ?`, [id])).rows[0];
const count = async (table: string, memberId: number) =>
  Number((await db.query<any>(`SELECT COUNT(*) AS n FROM ${table} WHERE member_id = ?`, [memberId])).rows[0].n);
async function audit(entityType: string, entityId: number, name: string | null, values: object, actor = 'Pedro') {
  const { insertId } = await db.query(
    `INSERT INTO audit_logs (gym_id, actor_name, action, entity_type, entity_id, entity_name, new_values, source)
     VALUES (?, ?, 'update', ?, ?, ?, ?, 'admin')`,
    [gym, actor, entityType, String(entityId), name, JSON.stringify(values)]);
  return Number(insertId);
}
async function goal(memberId: number) {
  const { insertId: goalId } = await db.query("INSERT INTO personal_goals (gym_id, name, status) VALUES (?, ?, 'active')", [gym, `Goal ${uniq()}`]);
  const { insertId } = await db.query(
    "INSERT INTO member_personal_goals (gym_id, member_id, personal_goal_id, goal_name) VALUES (?, ?, ?, 'Lose weight')", [gym, memberId, goalId]);
  return Number(insertId);
}
async function debt(memberId: number) {
  await db.query(
    `INSERT INTO billing_events (gym_id, member_id, product_set_id, event_type, status, amount, billing_date, source)
     VALUES (?, ?, ?, 'recurring_payment', 'overdue', 40, UTC_DATE(), 'system')`,
    [gym, memberId, await ensureTestProductSet(gym, memberId)]);
}

beforeAll(async () => {
  gym = await createTestGym('Personal Data Retention Gym');
  otherGym = await createTestGym('Personal Data Retention Other Gym');
  await createTestMembership(gym, 'admin');
  await createTestMembership(otherGym, 'admin');
  await db.query("UPDATE gyms SET storage_folder_prefix = 'pre' WHERE id = ?", [gym]);
});
beforeEach(() => {
  process.env.INTERNAL_JOBS_SECRET = SECRET;
  process.env.PERSONAL_DATA_RETENTION_ENABLED = 'true';
  deleteStorageObject.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  for (const k of ENV) {
    if (before[k] === undefined) delete process.env[k];
    else process.env[k] = before[k];
  }
});
afterAll(async () => {
  await db.query("DELETE FROM job_run_log WHERE job = 'personal_data_retention'");
  await cleanupTestGyms();
  await db.end();
});

describe('which columns are personal', () => {
  it('classifies every column of members and staff exactly once', async () => {
    for (const kind of ['member', 'staff'] as const) {
      const { rows } = await db.query<any>(
        'SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [PERSON_TABLES[kind]]);
      const { erase, anonymize, keep } = PERSON_COLUMNS[kind];
      expect([...erase, ...anonymize, ...keep].sort()).toEqual(rows.map((r: any) => r.c).sort());
    }
  });
});

describe('POST /personal-data-retention/run', () => {
  it('refuses a call without the secret', async () => {
    expect((await request.post('/personal-data-retention/run')).status).toBe(401);
  });

  it('removes nothing while it is off, and a Sandbox still says what it would remove', async () => {
    delete process.env.PERSONAL_DATA_RETENTION_ENABLED;
    const m = await deletedMember(91);
    for (const mode of [undefined, 'debug', 'sandbox'] as const) {
      const res = await run(mode);
      expect(res.status).toBe(200);
      expect(res.body.enabled).toBe(false);
      expect(await load('members', m.id)).toMatchObject({ notes: 'asthma', personal_data_erased_at: null });
    }
    const { rows } = await db.query<any>('SELECT * FROM job_run_report_rows WHERE gym_id = ? AND member_id = ?', [gym, String(m.id)]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ process_status: 'processed', member_name: m.name });
    expect(deleteStorageObject).not.toHaveBeenCalled();
  });

  it('erases a member after 90 days, not before, and never a live one', async () => {
    const early = await deletedMember(89);
    const due = await deletedMember(91);
    const live = await deletedMember(200);
    await db.query('UPDATE members SET deleted_at = NULL WHERE id = ?', [live.id]);
    await goal(due.id);
    await db.query("INSERT INTO member_training_plans (gym_id, member_id, name, status, start_date) VALUES (?, ?, 'Strength', 'active', '2026-01-01')", [gym, due.id]);
    const { insertId: ownExercise } = await db.query("INSERT INTO exercises (gym_id, name) VALUES (?, 'Squat')", [gym]);
    const { insertId: exerciseId } = await db.query(
      'INSERT INTO member_standalone_exercises (gym_id, member_id, exercise_id, exercise_date) VALUES (?, ?, ?, UTC_DATE())', [gym, due.id, ownExercise]);
    await db.query('INSERT INTO exercise_logs (gym_id, member_id, standalone_exercise_id, exercise_id, logged_date) VALUES (?, ?, ?, ?, UTC_DATE())', [gym, due.id, exerciseId, ownExercise]);
    expect(await count('member_personal_goals', due.id)).toBe(1);

    expect((await run('debug')).body).toMatchObject({ enabled: true, failed: 0 });

    const row = await load('members', due.id);
    for (const c of PERSON_COLUMNS.member.erase) expect(row[c], c).toBeNull();
    expect(row).toMatchObject({ name: due.name, email: due.email, phone: '600111222', personal_data_anonymized_at: null });
    expect(row.personal_data_erased_at).not.toBeNull();
    expect(await count('member_personal_goals', due.id)).toBe(0);
    for (const table of ['member_training_plans', 'member_standalone_exercises', 'exercise_logs']) {
      expect(await count(table, due.id), table).toBe(0);
    }
    expect(deleteStorageObject.mock.calls.map(([k]) => k).filter((k) => k.includes(due.name.slice(4)))).toHaveLength(2);
    expect(await load('members', early.id)).toMatchObject({ notes: 'asthma', personal_data_erased_at: null });
    expect(await load('members', live.id)).toMatchObject({ notes: 'asthma', personal_data_erased_at: null });
  });

  it('keeps the record due when its photo could not be deleted', async () => {
    const m = await deletedMember(91);
    deleteStorageObject.mockRejectedValue(new Error('R2 is down'));
    expect((await run('debug')).body.failed).toBeGreaterThan(0);
    expect(await load('members', m.id)).toMatchObject({ notes: 'asthma', personal_data_erased_at: null });
    deleteStorageObject.mockResolvedValue(undefined);
    await run('debug');
    expect((await load('members', m.id)).personal_data_erased_at).not.toBeNull();
  });

  it('skips and reports a member who owes money', async () => {
    const m = await deletedMember(6 * 366);
    await debt(m.id);
    expect((await run('debug')).body.skipped).toBe(1);
    expect(await load('members', m.id)).toMatchObject({ name: m.name, notes: 'asthma' });
    const { rows } = await db.query<any>(
      "SELECT internal_message FROM job_run_report_rows WHERE gym_id = ? AND member_id = ? AND process_status = 'skipped'", [gym, String(m.id)]);
    expect(rows[0].internal_message).toContain('unpaid');
    await db.query('DELETE FROM billing_events WHERE member_id = ?', [m.id]);
  });

  it('skips a member whose plan is still in force, in the job and on request', async () => {
    const { insertId: planId } = await db.query(
      `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status) VALUES (?, ?, 'active', 'staff_only')`, [gym, `Plan ${uniq()}`]);
    const m = await deletedMember(91);
    await db.query('UPDATE members SET deleted_at = NULL WHERE id = ?', [m.id]);
    await activateTestAssignment(gym, await createTestDraftAssignment(gym, m.id, Number(planId), { config: { base_price: 0 } }));
    await db.query('UPDATE members SET deleted_at = UTC_TIMESTAMP() - INTERVAL 91 DAY WHERE id = ?', [m.id]);
    await run('debug');
    expect((await bin('post', `/member/${m.id}/erase`)).body.error).toBe('active_plan');
    expect(await load('members', m.id)).toMatchObject({ notes: 'asthma', personal_data_erased_at: null });
  });

  it('anonymizes after five years: record, audit values and traces, keeping entries and documents', async () => {
    const m = await deletedMember(5 * 366 + 1);
    const goalId = await goal(m.id);
    const own = await audit('member', m.id, m.name, { name: m.name, email: m.email, notes: 'asthma', access_rights: 'granted' });
    const about = await audit('user_membership', 1, `${m.name} — Basic`, { member: { id: m.id, name: m.name }, price: 40 });
    const goalEntry = await audit('member_personal_goal', goalId, `${m.name} — Lose weight`, { target_value: 60 });
    const acted = await audit('booking', 1, null, { x: 1 }, m.name);
    const unrelated = await audit('center', 1, 'Main', { name: 'Main' });
    await db.query(
      `INSERT INTO member_centers (gym_id, member_id, center_id, is_default, assigned_at, created_by)
       SELECT ?, ?, id, 1, UTC_TIMESTAMP(), ? FROM centers WHERE gym_id = ? LIMIT 1`, [gym, m.id, m.name, gym]);
    const { insertId: eventId } = await db.query(
      `INSERT INTO billing_events (gym_id, member_id, product_set_id, event_type, status, amount, billing_date, source, created_by)
       VALUES (?, ?, ?, 'recurring_payment', 'paid', 40, UTC_DATE(), 'system', ?)`,
      [gym, m.id, await ensureTestProductSet(gym, m.id), m.name]);
    // #4828 stage 4: who checked a supplier's bank account and who saw its IBAN.
    await db.query("INSERT INTO gym_encryption_keys (gym_id, version, wrapped_key) VALUES (?, 1, 'x')", [gym]);
    const { insertId: supplierId } = await db.query("INSERT INTO suppliers (gym_id, supplier_type, name) VALUES (?, 'company', 'S')", [gym]);
    const { insertId: accountId } = await db.query(
      `INSERT INTO supplier_bank_accounts (gym_id, supplier_id, account_holder, iban_encrypted, iban_key_version, iban_last4,
         verification_checked_by, last_viewed_by) VALUES (?, ?, 'S', 'x', 1, '1332', ?, ?)`, [gym, supplierId, m.name, m.name]);
    const document = async () => (await db.query<any>('SELECT * FROM billing_events WHERE id = ?', [eventId])).rows[0];
    const documentBefore = await document();

    expect((await run('debug')).body).toMatchObject({ failed: 0 });

    const row = await load('members', m.id);
    expect(row).toMatchObject({ name: '[anonymized]', phone: null, nif_nie_passport: null, notes: null });
    expect(row.email).not.toContain('ana');
    expect(row.personal_data_anonymized_at).not.toBeNull();
    const entry = async (id: number) => (await db.query<any>('SELECT * FROM audit_logs WHERE id = ?', [id])).rows[0];
    expect((await entry(own)).new_values).toEqual({ name: '[anonymized]', email: '[anonymized]', notes: '[anonymized]', access_rights: 'granted' });
    expect(await entry(about)).toMatchObject({ entity_name: '[anonymized] — Basic', new_values: { member: { id: m.id, name: '[anonymized]' }, price: 40 } });
    expect((await entry(goalEntry)).new_values).toEqual({ anonymized: true });
    expect((await entry(acted)).actor_name).toBe('[anonymized]');
    expect(await entry(unrelated)).toMatchObject({ entity_name: 'Main', actor_name: 'Pedro' });
    expect(await document()).toEqual(documentBefore);
    const { rows: accounts } = await db.query<any>(
      'SELECT verification_checked_by, last_viewed_by FROM supplier_bank_accounts WHERE id = ?', [accountId]);
    expect(accounts[0]).toEqual({ verification_checked_by: '[anonymized]', last_viewed_by: '[anonymized]' });

    // Nothing the job itself wrote names them either.
    const { rows: left } = await db.query<any>(
      `SELECT (SELECT COUNT(*) FROM audit_logs WHERE gym_id = ? AND CONCAT_WS(' ', entity_name, actor_name, new_values, previous_values) LIKE ?) AS audit,
              (SELECT COUNT(*) FROM job_run_report_rows WHERE gym_id = ? AND member_name = ?) AS report,
              (SELECT COUNT(*) FROM member_centers WHERE gym_id = ? AND created_by = ?) AS authored`,
      [gym, `%${m.name}%`, gym, m.name, gym, m.name]);
    expect(left[0]).toEqual({ audit: 0, report: 0, authored: 0 });
    expect((await bin('get', `/member/${m.id}`)).status).toBe(404);
  });

  it('leaves the entries of the same person\'s new record alone', async () => {
    const old = await deletedMember(5 * 366 + 1);
    await db.query('UPDATE members SET personal_data_erased_at = UTC_TIMESTAMP() WHERE id = ?', [old.id]);
    const { insertId: newId } = await db.query(
      'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gym, old.name, old.email]);
    const values = { name: old.name, email: old.email };
    const theirs = await audit('member', Number(newId), old.name, values);
    const past = await audit('member', old.id, old.name, values);
    await run('debug');
    const entry = async (id: number) => (await db.query<any>('SELECT * FROM audit_logs WHERE id = ?', [id])).rows[0];
    expect(await entry(theirs)).toMatchObject({ entity_name: old.name, new_values: values });
    expect((await entry(past)).new_values).toEqual({ name: '[anonymized]', email: '[anonymized]' });
  });

  it('runs both steps for deleted Staff, with their own fields', async () => {
    const recent = await deletedStaff(91);
    const old = await deletedStaff(5 * 366 + 1);
    await run('debug');
    expect(await load('staff', recent.id)).toMatchObject({
      first_name: 'Pau', email: recent.email, mobile_phone: '600333444',
      notes: null, emergency_contact: null, emergency_phone: null, date_of_birth: null, image_url: null,
    });
    expect(await load('staff', old.id)).toMatchObject({ first_name: '[anonymized]', last_name: '', mobile_phone: null, national_id: null });
  });
});

describe('the Recycle Bin', () => {
  it('says until when a deleted person can be restored, only while the job is on', async () => {
    const m = await deletedMember(10);
    const item = async () => (await bin('get', `?entity_type=member&q=${m.name.slice(4)}`)).body.items[0];
    const until = new Date((await item()).restorable_until).getTime();
    expect(Math.round((until - Date.now()) / 86_400_000)).toBe(80);
    delete process.env.PERSONAL_DATA_RETENTION_ENABLED;
    expect((await item()).restorable_until).toBeNull();
  });

  it('erases one person early for the Gym Manager, with the job off, and refuses the restore after', async () => {
    delete process.env.PERSONAL_DATA_RETENTION_ENABLED;
    for (const [type, person] of [['member', await deletedMember(1)], ['staff', await deletedStaff(1)]] as const) {
      expect((await bin('post', `/${type}/${person.id}/erase`)).status).toBe(204);
      expect((await load(PERSON_TABLES[type], person.id)).notes).toBeNull();
      // Blocked, not gone: the Gym Manager still opens it.
      expect((await bin('get', `/${type}/${person.id}`)).body).toMatchObject({ name: person.name, email: person.email });
      const restore = await bin('post', `/${type}/${person.id}/recover`);
      expect(restore.status).toBe(409);
      expect(restore.body.error).toBe('personal_data_erased');
      expect((await bin('post', `/${type}/${person.id}/erase`)).body.error).toBe('already_erased');
      const entries = await eventually(
        async () => (await db.query<any>("SELECT * FROM audit_logs WHERE entity_type = ? AND entity_id = ? AND action = 'erase_personal_data'", [type, String(person.id)])).rows,
        (r) => r.length > 0);
      expect(entries).toHaveLength(1);
    }
  });

  it('restores a deleted person who was not erased', async () => {
    for (const [type, person] of [['member', await deletedMember(1)], ['staff', await deletedStaff(1)]] as const) {
      expect((await bin('post', `/${type}/${person.id}/recover`)).status).toBe(204);
      expect((await load(PERSON_TABLES[type], person.id)).deleted_at).toBeNull();
    }
  });

  it('refuses to erase a member who owes money, a live one and another kind of record', async () => {
    const owes = await deletedMember(1);
    await debt(owes.id);
    const res = await bin('post', `/member/${owes.id}/erase`);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('open_debt');
    expect((await load('members', owes.id)).notes).toBe('asthma');

    const live = await deletedMember(1);
    await db.query('UPDATE members SET deleted_at = NULL WHERE id = ?', [live.id]);
    expect((await bin('post', `/member/${live.id}/erase`)).status).toBe(404);
    expect((await bin('post', '/center/1/erase')).status).toBe(400);
  });

  it('is closed to another gym, to other roles and to nobody signed in', async () => {
    const m = await deletedMember(1);
    expect((await bin('post', `/member/${m.id}/erase`, otherGym)).status).toBe(404);
    expect((await request.post(`/recycle-bin/member/${m.id}/erase`).set('x-gym-id', gym)).status).toBe(401);
    for (const role of ['front_desk', 'trainer_performance', 'accountant', 'nutritionist'] as const) {
      const g = await createTestGym(`Personal Data Retention ${role}`);
      await createTestMembership(g, role);
      const theirs = await deletedMember(1, {}, g);
      expect((await bin('post', `/member/${theirs.id}/erase`, g)).status).toBe(403);
      expect((await bin('get', `/member/${theirs.id}`, g)).status).toBe(403);
    }
    expect((await load('members', m.id)).notes).toBe('asthma');
  });

  it('lets a person whose record was erased register again with the same email', async () => {
    const m = await deletedMember(1);
    const add = () => db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gym, 'Back again', m.email]);
    await expect(add()).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
    await bin('post', `/member/${m.id}/erase`);
    await expect(add()).resolves.toBeTruthy();
    await expect(add()).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
  });
});
