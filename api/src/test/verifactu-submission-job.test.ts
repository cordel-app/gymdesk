// #4528 — the dedicated nightly VERI*FACTU submission job, POST /verifactu-submission/run.
// It reuses the submission pass (`verifactu-submission.test.ts` covers the pass itself: chain
// order, AEAT answers, back-off, the `sending` claim); this file covers the job: its auth and
// registration, its standard metrics with the VERI*FACTU record as the unit, the domain
// diagnostics, the back-off a nightly run must not bypass, Debug and Sandbox, and that the
// 15-minute booking reminder run no longer submits anything. AEAT and the private bucket are
// mocked; the database and the routes are real.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.COMPLIANCE_CREDENTIALS_ENCRYPTION_KEY = randomBytes(32).toString('base64');

const stored = new Map<string, Buffer>();
vi.mock('../infra/private-storage', () => ({
  isPrivateStorageConfigured: () => true,
  putPrivateDocument: async (key: string, body: Buffer) => { stored.set(key, body); return key; },
  getPrivateDocument: async (key: string) => {
    const body = stored.get(key);
    if (!body) throw new Error('missing');
    return { body, contentType: 'application/octet-stream' };
  },
  privateObjectExists: async (key: string) => stored.has(key),
}));

const postToAeat = vi.fn();
vi.mock('../api/verifactu-aeat-client', async (orig) => ({
  ...(await orig<typeof import('../api/verifactu-aeat-client')>()),
  postToAeat: (...args: unknown[]) => postToAeat(...args),
}));

import { db } from '../infra/db';
import { credentialEncryptionKey, encryptCredentialMaterial } from '../domain/credentialEncryption';
import { JOB_RUN_JOBS, JOB_RUN_SOURCES } from '../domain/jobRuns';
import { SYSTEM_JOBS } from '../domain/systemJobs';
import { JOB_GYM_SCOPE_HEADER, JOB_RUN_MODE_HEADER } from '../domain/jobDiagnostics';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, ensureTestProductSet,
  legacyAssignmentQuery, request,
} from './helpers';

const SECRET = 'verifactu-submission-job-secret';
const SOFTWARE_ENV = {
  VERIFACTU_SOFTWARE_PRODUCER_NAME: 'Cordel Tech SL',
  VERIFACTU_SOFTWARE_PRODUCER_NIF: 'B12345678',
  VERIFACTU_SOFTWARE_NAME: 'Cordel Fitness',
  VERIFACTU_SOFTWARE_ID: 'CF',
  VERIFACTU_SOFTWARE_VERSION: '1.0',
};
const auth = (g: string) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': g });

function run(mode?: 'debug' | 'sandbox', gymId?: string) {
  const r = request.post('/verifactu-submission/run').set('x-internal-secret', SECRET);
  if (mode) r.set(JOB_RUN_MODE_HEADER, mode);
  if (gymId) r.set(JOB_GYM_SCOPE_HEADER, gymId);
  return r;
}

async function makeEvent(gymId: string, amount: string): Promise<number> {
  const { insertId: memberId } = await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'VF Job', ?)`,
    [gymId, `vfj-${Date.now()}-${Math.random()}@test.com`]);
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status) VALUES (?, ?, 'active', 'staff_only')`,
    [gymId, `VFJ-${Date.now()}-${Math.random()}`]);
  const { insertId: umId } = await legacyAssignmentQuery(
    `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, status, starts_at, base_price)
     VALUES (?, ?, ?, 'active', '2020-01-01', ?)`, [gymId, memberId, planId, amount]);
  const { rows: ct } = await db.query<{ id: number }>("SELECT id FROM charge_types WHERE code = 'membership_fee'");
  const r = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, product_set_id, event_type, charge_type_id, source, actor_user_id, amount)
     VALUES (?, ?, ?, 'payment_recorded', ?, 'system', NULL, ?)`,
    [gymId, memberId, await ensureTestProductSet(gymId, memberId, umId), ct[0].id, amount]);
  return r.insertId;
}

async function issue(gymId: string, amount: string) {
  const ev = await makeEvent(gymId, amount);
  const r = await request.post(`/payments/billing-events/${ev}/invoices`).set(auth(gymId)).send({ invoice_type: 'simplified' });
  expect(r.status).toBe(201);
}

async function setupGym(label: string, cif: string): Promise<string> {
  const gymId = await createTestGym(label);
  await createTestMembership(gymId, 'admin');
  await db.query("UPDATE gyms SET cif = ?, country_code = 'ES', legal_name = ? WHERE id = ?", [cif, `${label} SL`, gymId]);
  const { insertId: integrationId } = await db.query(
    `INSERT INTO compliance_integrations (gym_id, country_code, provider, integration_type, enabled, authorization_status)
     VALUES (?, 'ES', 'verifactu', 'invoice_reporting', 1, 'authorized')`, [gymId]);
  const key = `${gymId}/compliance/credentials/test.bin`;
  stored.set(key, encryptCredentialMaterial(credentialEncryptionKey()!, gymId, key, { pfx: Buffer.from('pfx'), passphrase: 'secret-pass' }));
  await db.query(
    `INSERT INTO compliance_credentials (gym_id, integration_id, credential_type, status, storage_reference, valid_from, expires_at)
     VALUES (?, ?, 'certificate', 'active', ?, UTC_TIMESTAMP() - INTERVAL 1 DAY, UTC_TIMESTAMP() + INTERVAL 1 YEAR)`,
    [gymId, integrationId, key]);
  return gymId;
}

const records = async (gymId: string) =>
  (await db.query<any>('SELECT * FROM verifactu_records WHERE gym_id = ? ORDER BY chain_seq', [gymId])).rows;

function requestedNumbers(xml: string): string[] {
  return [...xml.matchAll(/<sum1:RegistroAlta>.*?<sum1:NumSerieFactura>([^<]+)<\/sum1:NumSerieFactura>/g)].map((m) => m[1]);
}

/** AEAT's answer: one line per record unless `omit`, `Correcto` unless `states` says otherwise. */
function aeatAnswer(xml: string, states: Record<string, string> = {}, omit: string[] = []): string {
  const lines = requestedNumbers(xml).filter((n) => !omit.includes(n)).map((n) => `<tikR:RespuestaLinea><tikR:IDFactura><tik:NumSerieFactura>${n}</tik:NumSerieFactura></tikR:IDFactura>${states[n] ?? '<tikR:EstadoRegistro>Correcto</tikR:EstadoRegistro>'}</tikR:RespuestaLinea>`).join('');
  return `<env:Envelope xmlns:env="e"><env:Body><tikR:RespuestaRegFactuSistemaFacturacion xmlns:tikR="r" xmlns:tik="i"><tikR:CSV>CSV-9</tikR:CSV><tikR:TiempoEsperaEnvio>90</tikR:TiempoEsperaEnvio><tikR:EstadoEnvio>ParcialmenteCorrecto</tikR:EstadoEnvio>${lines}</tikR:RespuestaRegFactuSistemaFacturacion></env:Body></env:Envelope>`;
}
const REJECTED = '<tikR:EstadoRegistro>Incorrecto</tikR:EstadoRegistro><tikR:CodigoErrorRegistro>1100</tikR:CodigoErrorRegistro><tikR:DescripcionErrorRegistro>Valor incorrecto</tikR:DescripcionErrorRegistro>';

const latestRun = async (mode: string | null = null) => (await db.query<any>(
  `SELECT * FROM job_run_log WHERE job = 'verifactu_submission' AND run_mode <=> ? ORDER BY id DESC LIMIT 1`, [mode])).rows[0];
const details = (row: any) => (typeof row.details === 'string' ? JSON.parse(row.details) : row.details);
const reportRows = async (runId: number) => (await db.query<any>(
  'SELECT * FROM job_run_report_rows WHERE job_run_log_id = ? ORDER BY id', [runId])).rows;

const savedEnv: Record<string, string | undefined> = {};
beforeAll(() => {
  savedEnv.INTERNAL_JOBS_SECRET = process.env.INTERNAL_JOBS_SECRET;
  process.env.INTERNAL_JOBS_SECRET = SECRET;
  for (const [k, v] of Object.entries(SOFTWARE_ENV)) { savedEnv[k] = process.env[k]; process.env[k] = v; }
});
afterAll(async () => {
  for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  await cleanupTestGyms();
  await db.end();
});
beforeEach(() => { postToAeat.mockReset(); });

describe('POST /verifactu-submission/run — auth and registration', () => {
  it('answers 401 without the internal secret, or with a wrong one', async () => {
    expect((await request.post('/verifactu-submission/run')).status).toBe(401);
    expect((await request.post('/verifactu-submission/run').set('x-internal-secret', 'nope')).status).toBe(401);
    expect(postToAeat).not.toHaveBeenCalled();
  });

  it('is a registered nightly system job with Debug / Sandbox, its history in job_run_log', () => {
    expect(JOB_RUN_JOBS).toContain('verifactu_submission');
    expect(JOB_RUN_SOURCES.verifactu_submission).toBe('job_run_log');
    const job = SYSTEM_JOBS.find((j) => j.job === 'verifactu_submission');
    expect(job).toMatchObject({ path: '/verifactu-submission/run', manual: true, diagnostics: { amount: null } });
    // Once a night, never the booking reminders' 15-minute cadence.
    expect(job!.schedule).toHaveLength(1);
    expect(job!.schedule[0]).toMatch(/^\d+ \d+ \* \* \*$/);
  });
});

describe('POST /verifactu-submission/run — the nightly pass', () => {
  let ready = ''; let blocked = '';
  beforeAll(async () => {
    ready = await setupGym('VFJ Ready', '12345678Z');
    blocked = await setupGym('VFJ Blocked', '87654321X');
    await db.query("UPDATE compliance_integrations SET authorization_status = 'pending' WHERE gym_id = ?", [blocked]);
    await issue(ready, '30.00');
    await issue(ready, '31.00');
    await issue(blocked, '32.00');
  });

  it('submits each ready gym\'s batch, keeps a blocked gym\'s records pending, and stores reconciling metrics', async () => {
    postToAeat.mockImplementation(async (_e: string, xml: string) => {
      const [, second] = requestedNumbers(xml);
      return { status: 200, body: aeatAnswer(xml, second ? { [second]: REJECTED } : {}) };
    });
    const r = await run();
    expect(r.status).toBe(200);

    const readyRows = await records(ready);
    expect(readyRows.map((x) => x.submission_status)).toEqual(['accepted', 'rejected']);
    expect((await records(blocked)).map((x) => x.submission_status)).toEqual(['pending']);
    expect(postToAeat.mock.calls.some((c) => (c[1] as string).includes('87654321X'))).toBe(false);

    // Domain diagnostics stay available beside the standard counters.
    expect(r.body.blocked).toContainEqual({ gym_id: blocked, reason: 'not_authorized' });
    expect(r.body.accepted).toBeGreaterThanOrEqual(1);
    expect(r.body.rejected).toBeGreaterThanOrEqual(1);
    expect(r.body.wait_seconds).toBe(90);
    expect(r.body.remaining).toBeGreaterThanOrEqual(1); // the blocked gym's record
    const m = r.body.metrics;
    expect(m.updated).toBeGreaterThanOrEqual(1);
    expect(m.failed).toBeGreaterThanOrEqual(1);
    expect(m.skipped).toBeGreaterThanOrEqual(1);
    expect(m.created + m.deleted).toBe(0);
    expect(m.processed).toBe(m.created + m.updated + m.skipped + m.failed + m.deleted);
    expect(r.body.processed).toBe(m.processed);
    // Gyms are a diagnostic, never the unit.
    expect(m.processed).toBeGreaterThanOrEqual(3);

    const row = await latestRun();
    expect(row.status).toBe('completed');
    expect(details(row).metrics).toEqual(m);
  });

  it('does not send a gym\'s next batch before AEAT\'s wait has elapsed', async () => {
    await issue(ready, '33.00');
    const r = await run();
    expect(r.status).toBe(200);
    expect(r.body.blocked).toContainEqual({ gym_id: ready, reason: 'waiting' });
    expect(postToAeat).not.toHaveBeenCalled();
    expect((await records(ready)).at(-1).submission_status).toBe('pending');
  });
});

describe('POST /verifactu-submission/run — Debug (exact metrics, gym scope, back-off)', () => {
  let gym = '';
  beforeAll(async () => {
    gym = await setupGym('VFJ Debug', '11111111H');
    await issue(gym, '40.00');
    await issue(gym, '41.00');
  });

  it('counts an accepted record as updated and an undelivered one as failed, with a report row each', async () => {
    postToAeat.mockImplementation(async (_e: string, xml: string) => {
      const [, second] = requestedNumbers(xml);
      return { status: 200, body: aeatAnswer(xml, {}, [second]) };
    });
    const r = await run('debug', gym);
    expect(r.status).toBe(200);
    expect(postToAeat).toHaveBeenCalledTimes(1);
    expect(r.body.metrics).toEqual({ processed: 2, created: 0, updated: 1, skipped: 0, failed: 1, deleted: 0 });
    expect(r.body).toMatchObject({ accepted: 1, retry_pending: 1, records_sent: 2, gyms: 1, batches: 1, remaining: 0 });
    expect((await records(gym)).map((x) => x.submission_status)).toEqual(['accepted', 'retry_pending']);

    const runRow = await latestRun('debug');
    expect(runRow.gym_scope_id).toBe(gym);
    const rows = await reportRows(runRow.id);
    expect(rows.map((x) => [x.process_status, x.provider_status])).toEqual([
      ['processed', 'accepted'], ['failed', 'retry_pending'],
    ]);
  });

  it('leaves a record whose retry is not yet due for a later run, and holds the chain behind it', async () => {
    await db.query('UPDATE verifactu_submissions SET finished_at = UTC_TIMESTAMP() - INTERVAL 1 HOUR WHERE gym_id = ?', [gym]);
    await issue(gym, '42.00');
    const r = await run('debug', gym);
    expect(r.status).toBe(200);
    expect(postToAeat).not.toHaveBeenCalled();
    // The retry_pending record is not due, so not evaluated; the new one is due but held.
    expect(r.body.metrics).toEqual({ processed: 1, created: 0, updated: 0, skipped: 1, failed: 0, deleted: 0 });
    expect(r.body.remaining).toBe(1);
    expect((await records(gym)).map((x) => x.submission_status)).toEqual(['accepted', 'retry_pending', 'pending']);
  });
});

describe('POST /verifactu-submission/run — Sandbox', () => {
  let gym = '';
  beforeAll(async () => {
    gym = await setupGym('VFJ Sandbox', '22222222J');
    await issue(gym, '50.00');
  });

  it('reports what would be sent without contacting the AEAT or writing a VERI*FACTU row', async () => {
    const r = await run('sandbox', gym);
    expect(r.status).toBe(200);
    expect(postToAeat).not.toHaveBeenCalled();
    expect(r.body.metrics).toEqual({ processed: 1, created: 0, updated: 1, skipped: 0, failed: 0, deleted: 0 });
    expect((await records(gym)).map((x) => [x.submission_status, x.submission_attempts])).toEqual([['pending', 0]]);
    const { rows: subs } = await db.query<any>('SELECT id FROM verifactu_submissions WHERE gym_id = ?', [gym]);
    expect(subs).toHaveLength(0);
    const runRow = await latestRun('sandbox');
    expect((await reportRows(runRow.id)).map((x) => x.process_status)).toEqual(['processed']);
  });

  it('reports a blocked gym\'s records as skipped', async () => {
    await db.query("UPDATE compliance_integrations SET enabled = 0 WHERE gym_id = ?", [gym]);
    const r = await run('sandbox', gym);
    expect(r.body.metrics).toEqual({ processed: 1, created: 0, updated: 0, skipped: 1, failed: 0, deleted: 0 });
    expect(r.body.blocked).toEqual([{ gym_id: gym, reason: 'integration_disabled' }]);
    await db.query("UPDATE compliance_integrations SET enabled = 1 WHERE gym_id = ?", [gym]);
  });
});

describe('the booking reminder run no longer submits VERI*FACTU records', () => {
  it('leaves pending records untouched and reports no verifactu block', async () => {
    const gym = await setupGym('VFJ Reminders', '33333333P');
    await issue(gym, '60.00');
    postToAeat.mockImplementation(async (_e: string, xml: string) => ({ status: 200, body: aeatAnswer(xml) }));
    const r = await request.post('/booking-reminders/run').set('x-internal-secret', SECRET);
    expect(r.status).toBe(200);
    expect(r.body.verifactu).toBeUndefined();
    expect(postToAeat).not.toHaveBeenCalled();
    expect((await records(gym)).map((x) => x.submission_status)).toEqual(['pending']);
  });
});
