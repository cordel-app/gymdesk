// #3808 stage 4 — Cordel → Jobs: Play with Debug and Play Sandbox for the Plan Allowance Renewals
// job. Debug writes the renewals owed (as the scheduled run does) and reports every renewing
// Session Benefit line it evaluated, with the sessions added as the Amount; Sandbox reports the
// same and writes nothing; the gym scope narrows what the job selects.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, request } from './helpers';
import { createDraft, addCoverage } from '../api/product-sets';
import { activateWithEvents, addPlanSnapshotToProductSet } from '../api/product-set-configuration';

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
const run = (body: object) => auth(request.post('/platform/job-runs/jobs/plan_allowance_renewals/run')).send(body);
const report = (runId: string) => auth(request.get(`/platform/job-runs/runs/${encodeURIComponent(runId)}/report`));

let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;
const day = (offset: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10); };
const actor = { name: 'T', type: 'staff' };

/** A member holding a running plan whose Session Benefit renews weekly; answers the line and plan. */
async function renewingLine(gymId: string, memberName: string, planName: string, itemName: string) {
  const { insertId: memberId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, memberName, `par-diag-${uniq()}@test.com`]);
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', 1)`, [gymId, planName]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 30, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  const { insertId: productId } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, availability, is_system, units)
     VALUES (?, ?, 'sessions', 0, 'EUR', 'once', 'active', 'available', 0, 1)`, [gymId, itemName]);
  await db.query(
    `INSERT INTO membership_plan_session (gym_id, membership_plan_id, product_id, quantity, frequency) VALUES (?, ?, ?, 2, 'week')`,
    [gymId, planId, productId]);

  const setId = await db.transaction(async (tx) => {
    const d = await createDraft(tx, { gymId, ownerMemberId: memberId, membershipPlanId: planId, startsAt: day(0), actor });
    if (d.kind !== 'created') throw new Error(d.kind);
    await addPlanSnapshotToProductSet(tx, { gymId, productSetId: d.productSet.id, membershipPlanId: planId, membershipFeePrice: 30, startsAt: day(0) });
    await addCoverage(tx, { gymId, productSetId: d.productSet.id, memberId, isOwner: true });
    const out = await activateWithEvents(tx, { gymId, productSetId: d.productSet.id, today: day(0) });
    if (out.kind !== 'ok') throw new Error(out.kind);
    return d.productSet.id;
  });
  const { rows } = await db.query<{ line_id: number; snap: number }>(
    `SELECT pss.id AS line_id, pss.plan_snapshot_id AS snap FROM plan_session_snapshots pss
      WHERE pss.plan_snapshot_id IN (SELECT plan_snapshot_id FROM product_set_plan_snapshots WHERE product_set_id = ?)`, [setId]);
  // The plan started ten days ago, so the first run owes the one weekly renewal of three days ago.
  await db.query('UPDATE plan_snapshots SET starts_at = ? WHERE id = ?', [day(-10), rows[0].snap]);
  return { memberId: Number(memberId), planId: Number(planId), lineId: Number(rows[0].line_id) };
}

async function renewalCount(lineId: number): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    'SELECT COUNT(*) AS n FROM plan_allowance_renewals WHERE plan_session_snapshot_id = ?', [lineId]);
  return Number(rows[0].n);
}

describe('Plan Allowance Renewals diagnostics (#3808 stage 4)', () => {
  const savedSecret = process.env.INTERNAL_JOBS_SECRET;
  let gymA: string;
  let gymB: string;
  let lineA: { memberId: number; planId: number; lineId: number };
  let lineB: { memberId: number; planId: number; lineId: number };

  beforeAll(async () => {
    process.env.INTERNAL_JOBS_SECRET = savedSecret || 'test-internal-jobs-secret';
    gymA = await createTestGym('PAR Diag Gym A');
    gymB = await createTestGym('PAR Diag Gym B');
    lineA = await renewingLine(gymA, 'Ana Renew', 'Renew Plan A', 'PT Sessions A');
    lineB = await renewingLine(gymB, 'Bo Renew', 'Renew Plan B', 'PT Sessions B');
  });
  afterAll(async () => {
    if (savedSecret === undefined) delete process.env.INTERNAL_JOBS_SECRET;
    else process.env.INTERNAL_JOBS_SECRET = savedSecret;
    await db.query(`DELETE FROM job_run_log WHERE job = 'plan_allowance_renewals' AND run_mode IS NOT NULL`);
    await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymA, gymB]);
    await cleanupTestGyms();
    await db.end();
  });

  it('the Jobs tab offers Debug / Sandbox for the job', async () => {
    const res = await auth(request.get('/platform/job-runs/jobs'));
    const byJob = Object.fromEntries(res.body.items.map((i: any) => [i.job, i.diagnostics]));
    expect(byJob.plan_allowance_renewals).toBe(true);
  });

  it('Sandbox writes no renewal and reports the gym\'s renewing line with the sessions it would add', async () => {
    const res = await run({ mode: 'sandbox', gym_id: gymA });
    expect(res.status).toBe(200);
    const latest = res.body.latest_run;
    expect(latest).toMatchObject({ mode: 'sandbox', gym_scope: { id: gymA }, report_available: true });
    expect(latest.metrics).toEqual({ processed: 1, created: 0, updated: 1, skipped: 0, failed: 0, deleted: 0 });

    expect(await renewalCount(lineA.lineId)).toBe(0);
    expect(await renewalCount(lineB.lineId)).toBe(0);

    const rep = await report(latest.id);
    expect(rep.status).toBe(200);
    expect(rep.body.rows).toHaveLength(1);
    expect(rep.body.rows[0]).toMatchObject({
      gym_id: gymA, gym_name: 'PAR Diag Gym A', member_id: String(lineA.memberId), member_name: 'Ana Renew',
      entity_name: 'PT Sessions A', entity_id: String(lineA.lineId),
      related_entity_name: 'Renew Plan A', related_entity_id: String(lineA.planId),
      process_status: 'processed', amount: 2, provider_status: null,
    });
    expect(rep.body.rows[0].internal_message).toMatch(/^Would add 2 session/);
  });

  it('Debug writes the renewal within the scope only, and a second run reports it as owed nothing', async () => {
    const res = await run({ mode: 'debug', gym_id: gymA });
    expect(res.status).toBe(200);
    expect(await renewalCount(lineA.lineId)).toBe(1);
    expect(await renewalCount(lineB.lineId)).toBe(0);

    const rep = await report(res.body.latest_run.id);
    expect(rep.body.rows).toHaveLength(1);
    expect(rep.body.rows[0]).toMatchObject({ process_status: 'processed', amount: 2 });
    expect(rep.body.rows[0].internal_message).toMatch(/^Added 2 session/);

    const again = await run({ mode: 'debug', gym_id: gymA });
    expect(again.body.latest_run.metrics).toEqual({ processed: 1, created: 0, updated: 0, skipped: 1, failed: 0, deleted: 0 });
    const rep2 = await report(again.body.latest_run.id);
    expect(rep2.body.rows[0]).toMatchObject({ process_status: 'skipped', amount: null });
    expect(rep2.body.rows[0].internal_message).toMatch(/^Nothing owed: last renewal/);
    expect(await renewalCount(lineA.lineId)).toBe(1);
  });
});
