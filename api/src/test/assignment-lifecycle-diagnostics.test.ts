// #3808 stage 2 — Cordel → Jobs: Play with Debug and Play Sandbox for the Assignment Lifecycle
// job. Debug ends the plans past their cancellation End Date (as the sweep does, audited) and
// reports every cancelling plan it evaluated; Sandbox reports the same and changes nothing;
// the gym scope narrows what the job selects.
// #4530 — the standard metrics count one due Membership Plan assignment each: `updated` when it is
// cancelled, `skipped` when another writer moved it first; a plan not yet due is in the report but
// in no counter, and the scheduled, Debug and Sandbox runs count the same way.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestDraftAssignment, createTestGym, request,
  snapshotTestAssignment,
} from './helpers';
import { TEST_ASSIGNMENTS } from './assignmentReads';
import { testAssignmentWrite } from './assignmentFixture';
import { CANCELS_AT_PERIOD_END_STATUS } from '../domain/assignmentStatus';

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockResolvedValue({
          publicMetadata: { platform_role: 'superadmin' }, fullName: 'Tester', firstName: 'Test', lastName: 'Er',
        }),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
      invitations: { createInvitation: vi.fn(), revokeInvitation: vi.fn() },
      emailAddresses: { getEmailAddress: vi.fn() },
    })),
  };
});

const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER);
const run = (body: object) => auth(request.post('/platform/job-runs/jobs/assignment_lifecycle/run')).send(body);
const report = (runId: string) => auth(request.get(`/platform/job-runs/runs/${encodeURIComponent(runId)}/report`));

let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

async function member(gymId: string, name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `al-diag-${uniq()}@test.com`]);
  return insertId as number;
}

async function plan(gymId: string, name: string): Promise<number> {
  const { insertId: centerId } = await db.query('INSERT INTO centers (gym_id, name, status) VALUES (?, ?, ?)',
    [gymId, `C ${uniq()}`, 'active']);
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit, center_access_mode)
     VALUES (?, ?, 'active', 'public', 1, 'specific_centers')`, [gymId, name]);
  await db.query('INSERT INTO membership_plan_centers (gym_id, membership_plan_id, center_id) VALUES (?, ?, ?)', [gymId, insertId, centerId]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 10, '2020-01-01', 'active')`, [gymId, insertId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  return insertId as number;
}

/** An active plan of the member. */
async function assign(gymId: string, memberId: number, planName: string): Promise<number> {
  const um = await createTestDraftAssignment(gymId, memberId, await plan(gymId, planName));
  const res = await auth(request.post(`/user-memberships/${um}/activate`)).set('x-gym-id', gymId).send({ on_conflict: 'add' });
  if (res.status >= 300) throw new Error(`activate: ${res.status} ${JSON.stringify(res.body)}`);
  return um;
}

/** Marks a plan cancelling at its period end, its End Date `endOffsetDays` from today (after every activation). */
async function markCancelling(um: number, endOffsetDays: number): Promise<void> {
  await testAssignmentWrite(
    'UPDATE user_memberships SET status = ?, ends_at = UTC_DATE() + INTERVAL ? DAY WHERE id = ?',
    [CANCELS_AT_PERIOD_END_STATUS, endOffsetDays, um]);
  await snapshotTestAssignment(um);
}

async function statusOf(um: number): Promise<string> {
  const { rows } = await db.query<{ status: string }>(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [um]);
  return rows[0].status;
}

async function auditCount(gymId: string, um: number): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM audit_logs WHERE gym_id = ? AND entity_type = 'user_membership' AND entity_id = ?
        AND action = 'status_change' AND JSON_EXTRACT(new_values, '$.status') = 'cancelled'`, [gymId, String(um)]);
  return Number(rows[0].n);
}

describe('Assignment Lifecycle diagnostics (#3808 stage 2)', () => {
  const savedSecret = process.env.INTERNAL_JOBS_SECRET;
  let gymA: string;
  let gymB: string;
  let memberA: number;
  let dueA: number;
  let runningA: number;
  let dueB: number;
  let planIdDueA: number;

  beforeAll(async () => {
    process.env.INTERNAL_JOBS_SECRET = savedSecret || 'test-internal-jobs-secret';
    gymA = await createTestGym('AL Diag Gym A');
    gymB = await createTestGym('AL Diag Gym B');
    memberA = await member(gymA, 'Ana Diag');
    dueA = await assign(gymA, memberA, 'Due Plan A');
    runningA = await assign(gymA, memberA, 'Running Plan A');
    dueB = await assign(gymB, await member(gymB, 'Bo Diag'), 'Due Plan B');
    await markCancelling(dueA, -1);
    await markCancelling(runningA, 5);
    await markCancelling(dueB, -1);
    const { rows } = await db.query<{ membership_plan_id: number }>(
      `SELECT membership_plan_id FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [dueA]);
    planIdDueA = Number(rows[0].membership_plan_id);
  });
  afterAll(async () => {
    if (savedSecret === undefined) delete process.env.INTERNAL_JOBS_SECRET;
    else process.env.INTERNAL_JOBS_SECRET = savedSecret;
    await db.query(`DELETE FROM job_run_log WHERE job = 'assignment_lifecycle' AND run_mode IS NOT NULL`);
    await cleanupTestGyms();
    await db.end();
  });

  it('the Jobs tab offers Debug / Sandbox for the job', async () => {
    const res = await auth(request.get('/platform/job-runs/jobs'));
    const byJob = Object.fromEntries(res.body.items.map((i: any) => [i.job, i.diagnostics]));
    expect(byJob.assignment_lifecycle).toBe(true);
  });

  it('Sandbox changes no assignment and reports every cancelling plan of the gym', async () => {
    const res = await run({ mode: 'sandbox', gym_id: gymA });
    expect(res.status).toBe(200);
    const latest = res.body.latest_run;
    expect(latest).toMatchObject({ mode: 'sandbox', gym_scope: { id: gymA }, report_available: true });
    // #4530: only the due plan is a processed unit; the not-yet-due one is reported but not counted.
    expect(latest.metrics).toEqual({ processed: 1, created: 0, updated: 1, skipped: 0, failed: 0, deleted: 0 });

    expect(await statusOf(dueA)).toBe(CANCELS_AT_PERIOD_END_STATUS);
    expect(await statusOf(runningA)).toBe(CANCELS_AT_PERIOD_END_STATUS);
    expect(await statusOf(dueB)).toBe(CANCELS_AT_PERIOD_END_STATUS);
    expect(await auditCount(gymA, dueA)).toBe(0);

    const rep = await report(latest.id);
    expect(rep.status).toBe(200);
    expect(rep.body.rows.map((r: any) => r.entity_id).sort()).toEqual([String(dueA), String(runningA)].sort());
    const due = rep.body.rows.find((r: any) => r.entity_id === String(dueA));
    expect(due).toMatchObject({
      gym_id: gymA, gym_name: 'AL Diag Gym A', member_id: String(memberA), member_name: 'Ana Diag',
      entity_name: 'Due Plan A', related_entity_name: 'Due Plan A', related_entity_id: String(planIdDueA),
      process_status: 'processed', amount: null, provider_status: null,
    });
    expect(due.internal_message).toMatch(/^Would cancel/);
    const running = rep.body.rows.find((r: any) => r.entity_id === String(runningA));
    expect(running.process_status).toBe('skipped');
    expect(running.internal_message).toMatch(/^Not due/);
  });

  it('Debug cancels the due plan within the scope, audits it, and reports each', async () => {
    const res = await run({ mode: 'debug', gym_id: gymA });
    expect(res.status).toBe(200);
    expect(await statusOf(dueA)).toBe('cancelled');
    expect(await statusOf(runningA)).toBe(CANCELS_AT_PERIOD_END_STATUS);
    expect(await statusOf(dueB)).toBe(CANCELS_AT_PERIOD_END_STATUS);
    expect(await auditCount(gymA, dueA)).toBe(1);

    expect(res.body.latest_run.metrics).toEqual({ processed: 1, created: 0, updated: 1, skipped: 0, failed: 0, deleted: 0 });

    const rep = await report(res.body.latest_run.id);
    const due = rep.body.rows.find((r: any) => r.entity_id === String(dueA));
    expect(due.process_status).toBe('processed');
    expect(due.internal_message).toMatch(/^Cancelled/);

    // A second Debug run no longer selects the cancelled plan, audits nothing more and processes nothing.
    const again = await run({ mode: 'debug', gym_id: gymA });
    expect(again.body.latest_run.metrics).toEqual({ processed: 0, created: 0, updated: 0, skipped: 0, failed: 0, deleted: 0 });
    const rep2 = await report(again.body.latest_run.id);
    expect(rep2.body.rows.map((r: any) => r.entity_id)).toEqual([String(runningA)]);
    expect(await auditCount(gymA, dueA)).toBe(1);
  });

  it('a due plan another writer moved first is skipped, not cancelled and not audited', async () => {
    const gym = await createTestGym('AL Diag Gym Race');
    const m = await member(gym, 'Rae Race');
    const moved = await assign(gym, m, 'Moved Plan');
    const due = await assign(gym, m, 'Due Plan Race');
    await markCancelling(moved, -2);
    await markCancelling(due, -2);
    // Another writer reactivates the assignment on its anchor before the sweep's guarded write;
    // its current snapshot still reads as cancelling, so the sweep selects it.
    await db.query(`UPDATE plan_snapshots SET assignment_status = 'active' WHERE id = ? AND anchor_plan_snapshot_id = id`, [moved]);

    const res = await run({ mode: 'debug', gym_id: gym });
    expect(res.status).toBe(200);
    expect(res.body.latest_run.metrics).toEqual({ processed: 2, created: 0, updated: 1, skipped: 1, failed: 0, deleted: 0 });
    expect(await statusOf(due)).toBe('cancelled');
    expect(await auditCount(gym, due)).toBe(1);
    expect(await auditCount(gym, moved)).toBe(0);

    const rep = await report(res.body.latest_run.id);
    const row = rep.body.rows.find((r: any) => r.entity_id === String(moved));
    expect(row.process_status).toBe('skipped');
    expect(row.internal_message).toMatch(/moved by another writer/);
  });

  it('the scheduled run persists the same reconciled metrics, with cancelled equal to updated', async () => {
    const gym = await createTestGym('AL Sched Gym');
    const m = await member(gym, 'Sol Sched');
    const due = await assign(gym, m, 'Due Plan Sched');
    const running = await assign(gym, m, 'Running Plan Sched');
    await markCancelling(due, -3);
    await markCancelling(running, 3);

    const res = await request.post('/assignment-lifecycle/run').set('X-Internal-Secret', process.env.INTERNAL_JOBS_SECRET!);
    expect(res.status).toBe(200);
    expect(await statusOf(due)).toBe('cancelled');
    expect(await statusOf(running)).toBe(CANCELS_AT_PERIOD_END_STATUS);
    expect(await auditCount(gym, due)).toBe(1);

    // The sweep is system-wide, so other gyms' due plans may be counted too: assert the shape, not totals.
    const { metrics, cancelled } = res.body;
    expect(cancelled).toBe(metrics.updated);
    expect(cancelled).toBeGreaterThanOrEqual(1);
    expect(metrics.created).toBe(0);
    expect(metrics.deleted).toBe(0);
    expect(metrics.failed).toBe(0);
    expect(metrics.processed).toBe(metrics.created + metrics.updated + metrics.skipped + metrics.failed + metrics.deleted);

    const { rows } = await db.query<{ details: any }>(
      `SELECT details FROM job_run_log WHERE job = 'assignment_lifecycle' AND run_mode IS NULL ORDER BY id DESC LIMIT 1`);
    const details = typeof rows[0].details === 'string' ? JSON.parse(rows[0].details) : rows[0].details;
    expect(details.metrics).toEqual(metrics);
    expect(details.cancelled).toBe(metrics.updated);

    // Repeated: the cancelled plan is no longer selected and gets no second audit row.
    const again = await request.post('/assignment-lifecycle/run').set('X-Internal-Secret', process.env.INTERNAL_JOBS_SECRET!);
    expect(again.status).toBe(200);
    expect(await auditCount(gym, due)).toBe(1);
  });
});
