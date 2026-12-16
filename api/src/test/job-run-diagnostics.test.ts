// #3808 stage 1 — Cordel → Jobs: Play with Debug and Play Sandbox, scoped to one gym or all,
// with a per-entity report. Wired for the Promotion Lifecycle job: Debug expires what the
// sweep would and reports each Promotion it evaluated; Sandbox reports the same and changes
// nothing; the gym scope narrows what the job selects; an ordinary run is unchanged.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { SYSTEM_JOBS } from '../domain/systemJobs';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, request } from './helpers';

const role = vi.hoisted(() => ({ value: 'superadmin' as string | undefined }));

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockImplementation(async () => ({
          publicMetadata: role.value ? { platform_role: role.value } : {},
          fullName: 'Tester', firstName: 'Test', lastName: 'Er',
        })),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
      invitations: { createInvitation: vi.fn(), revokeInvitation: vi.fn() },
      emailAddresses: { getEmailAddress: vi.fn() },
    })),
  };
});

const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER);
const run = (body?: object) => auth(request.post('/platform/job-runs/jobs/promotion_lifecycle/run')).send(body ?? {});

async function insertPromotion(gymId: string, name: string, endsAt: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status)
     VALUES (?, ?, '2020-01-01 00:00:00', ?, 'active')`,
    [gymId, name, endsAt],
  );
  return insertId;
}

async function statusOf(id: number): Promise<string> {
  const { rows } = await db.query<{ lifecycle_status: string }>(
    'SELECT lifecycle_status FROM promotions WHERE id = ?', [id]);
  return rows[0].lifecycle_status;
}

async function report(runId: string) {
  return auth(request.get(`/platform/job-runs/runs/${encodeURIComponent(runId)}/report`));
}

describe('Job run diagnostics (#3808)', () => {
  const savedSecret = process.env.INTERNAL_JOBS_SECRET;
  let gymA: string;
  let gymB: string;
  let pastA: number;
  let futureA: number;
  let pastB: number;

  beforeAll(async () => {
    process.env.INTERNAL_JOBS_SECRET = savedSecret || 'test-internal-jobs-secret';
    gymA = await createTestGym('Diag Gym A');
    gymB = await createTestGym('Diag Gym B');
  });
  beforeEach(async () => {
    role.value = 'superadmin';
    await db.query('DELETE FROM promotions WHERE gym_id IN (?, ?)', [gymA, gymB]);
    pastA = await insertPromotion(gymA, 'Spring A', '2021-01-01 00:00:00');
    futureA = await insertPromotion(gymA, 'Summer A', '2199-01-01 00:00:00');
    pastB = await insertPromotion(gymB, 'Spring B', '2021-01-01 00:00:00');
  });
  afterAll(async () => {
    if (savedSecret === undefined) delete process.env.INTERNAL_JOBS_SECRET;
    else process.env.INTERNAL_JOBS_SECRET = savedSecret;
    await db.query('DELETE FROM promotions WHERE gym_id IN (?, ?)', [gymA, gymB]);
    await db.query(`DELETE FROM job_run_log WHERE run_mode IS NOT NULL`);
    await cleanupTestGyms();
    await db.end();
  });

  it('401 without a token, 403 for a non-superadmin, on the run and the report', async () => {
    expect((await request.post('/platform/job-runs/jobs/promotion_lifecycle/run').send({ mode: 'debug' })).status).toBe(401);
    expect((await request.get('/platform/job-runs/runs/job_run_log:1/report')).status).toBe(401);
    role.value = undefined;
    expect((await run({ mode: 'sandbox' })).status).toBe(403);
    expect((await report('job_run_log:1')).status).toBe(403);
    expect(await statusOf(pastA)).toBe('active');
  });

  it('lists the active gyms for the selector and which jobs offer Debug / Sandbox', async () => {
    const res = await auth(request.get('/platform/job-runs/jobs'));
    expect(res.status).toBe(200);
    const ids = res.body.gyms.map((g: any) => g.id);
    expect(ids).toEqual(expect.arrayContaining([gymA, gymB]));
    const byJob = Object.fromEntries(res.body.items.map((i: any) => [i.job, i.diagnostics]));
    expect(byJob.promotion_lifecycle).toBe(true);
    expect(byJob.billing_run).toBe(true);
  });

  it('Sandbox changes no Promotion and reports what would happen, scoped to the gym', async () => {
    const res = await run({ mode: 'sandbox', gym_id: gymA });
    expect(res.status).toBe(200);
    const latest = res.body.latest_run;
    expect(latest).toMatchObject({ mode: 'sandbox', gym_scope: { id: gymA, name: 'Diag Gym A' }, report_available: true });
    expect(latest.metrics).toEqual({ processed: 2, created: 0, updated: 1, skipped: 1, failed: 0, deleted: 0 });

    // No business data moved.
    expect(await statusOf(pastA)).toBe('active');
    expect(await statusOf(futureA)).toBe('active');
    expect(await statusOf(pastB)).toBe('active');

    const rep = await report(latest.id);
    expect(rep.status).toBe(200);
    expect(rep.body.run.id).toBe(latest.id);
    // Only gym A's Promotions were selected — the scope is applied to the job, not the report.
    expect(rep.body.rows.map((r: any) => r.entity_id).sort()).toEqual([String(pastA), String(futureA)].sort());
    const past = rep.body.rows.find((r: any) => r.entity_id === String(pastA));
    expect(past).toMatchObject({
      gym_id: gymA, gym_name: 'Diag Gym A', entity_name: 'Spring A', process_status: 'processed',
      member_id: null, amount: null, provider_status: null, related_entity_id: null,
    });
    expect(past.internal_message).toMatch(/^Would expire/);
    expect(rep.body.rows.find((r: any) => r.entity_id === String(futureA)).process_status).toBe('skipped');
  });

  it('Debug expires the Promotions past their End Date within the scope and reports each', async () => {
    const res = await run({ mode: 'debug', gym_id: gymA });
    expect(res.status).toBe(200);
    expect(res.body.latest_run).toMatchObject({ mode: 'debug', gym_scope: { id: gymA } });
    expect(await statusOf(pastA)).toBe('expired');
    expect(await statusOf(futureA)).toBe('active');
    // Outside the scope: untouched.
    expect(await statusOf(pastB)).toBe('active');

    const rep = await report(res.body.latest_run.id);
    const past = rep.body.rows.find((r: any) => r.entity_id === String(pastA));
    expect(past.process_status).toBe('processed');
    expect(past.internal_message).toMatch(/^Expired/);
  });

  it('All gyms (no gym_id) evaluates every gym', async () => {
    const res = await run({ mode: 'sandbox' });
    expect(res.status).toBe(200);
    expect(res.body.latest_run.gym_scope).toBeNull();
    const rep = await report(res.body.latest_run.id);
    const ids = rep.body.rows.map((r: any) => r.entity_id);
    expect(ids).toEqual(expect.arrayContaining([String(pastA), String(futureA), String(pastB)]));
  });

  it('an ordinary run records no mode and has no report', async () => {
    const res = await run();
    expect(res.status).toBe(200);
    expect(res.body.latest_run).toMatchObject({ mode: null, gym_scope: null, report_available: false });
    expect((await report(res.body.latest_run.id)).status).toBe(404);
    expect(await statusOf(pastA)).toBe('expired');
  });

  it('refuses a bad mode, an unknown gym, a scope without a mode and a job with no diagnostics', async () => {
    expect((await run({ mode: 'dry' })).body.error).toBe('invalid_mode');
    expect((await run({ mode: 'debug', gym_id: '00000000-0000-0000-0000-000000000000' })).body.error).toBe('invalid_gym');
    expect((await run({ gym_id: gymA })).status).toBe(400);
    // #3808 stage 9: a job with no diagnostics, while one is left.
    const plain = SYSTEM_JOBS.find((j) => !j.diagnostics);
    if (plain) {
      const refused = await auth(request.post(`/platform/job-runs/jobs/${plain.job}/run`)).send({ mode: 'sandbox' });
      expect(refused.status).toBe(409);
      expect(refused.body.error).toBe('diagnostics_not_supported');
    }
    expect(await statusOf(pastA)).toBe('active');
  });

  it('the report of a run of another store is a 404', async () => {
    expect((await report('billing_run_log:1')).status).toBe(404);
    expect((await report('nonsense')).status).toBe(404);
  });

  it('a Debug run that fails records the failure, its mode and scope, and writes nothing', async () => {
    const spy = vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('lock wait timeout'));
    const res = await run({ mode: 'debug', gym_id: gymA });
    spy.mockRestore();
    expect(res.status).toBe(502);
    expect(res.body.latest_run).toMatchObject({ status: 'failed', mode: 'debug', gym_scope: { id: gymA } });
    expect(res.body.latest_run.error_summary).toBe('lock wait timeout');
    expect(await statusOf(pastA)).toBe('active');
    const rep = await report(res.body.latest_run.id);
    expect(rep.status).toBe(200);
    expect(rep.body.rows).toEqual([]);
  });

  it('a failing diagnostic run keeps the rows it had written', async () => {
    const { insertId } = await db.query(
      `INSERT INTO job_run_log (job, status, run_mode, started_at, finished_at, http_status, error_summary)
       VALUES ('promotion_lifecycle', 'failed', 'debug', UTC_TIMESTAMP(), UTC_TIMESTAMP(), 500, 'boom')`);
    await db.query(
      `INSERT INTO job_run_report_rows (job_run_log_id, entity_name, entity_id, process_status, internal_message)
       VALUES (?, 'Spring A', ?, 'failed', 'boom')`, [insertId, String(pastA)]);
    const rep = await report(`job_run_log:${insertId}`);
    expect(rep.status).toBe(200);
    expect(rep.body.run.status).toBe('failed');
    expect(rep.body.rows).toHaveLength(1);
    expect(rep.body.rows[0].process_status).toBe('failed');
  });
});
