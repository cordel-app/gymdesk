// #3808 stage 3 — Cordel → Jobs: Debug and Sandbox for Billing Window Maintenance. Debug tops up
// each Active Product Set's window exactly as `POST /billing/maintain-window` does and reports one
// row per set; Sandbox reports the same decisions and writes no Billing Event; the gym scope
// narrows what the job selects.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, request } from './helpers';
import { createDraft } from '../api/product-sets';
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
const run = (body: object) => auth(request.post('/platform/job-runs/jobs/billing_window_maintenance/run')).send(body);
const report = (runId: string) => auth(request.get(`/platform/job-runs/runs/${encodeURIComponent(runId)}/report`));
const TODAY = new Date().toISOString().slice(0, 10);
const actor = { name: 'Test', type: 'staff' };
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

/** An Active Product Set of a 50 € monthly plan, owned by a new member named `name`. */
async function activeSet(gymId: string, name: string): Promise<{ setId: number; memberId: number }> {
  const { insertId: memberId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `bw-diag-${uniq()}@test.com`]);
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', '1')`, [gymId, `BW Plan ${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 50, '2020-01-01', 'active')`, [gymId, planId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  const setId = await db.transaction(async (tx) => {
    const d = await createDraft(tx, { gymId, ownerMemberId: memberId, membershipPlanId: planId, startsAt: TODAY, actor });
    if (d.kind !== 'created') throw new Error(`expected created, got ${d.kind}`);
    await addPlanSnapshotToProductSet(tx, { gymId, productSetId: d.productSet.id, membershipPlanId: planId, membershipFeePrice: 50, startsAt: TODAY });
    return d.productSet.id;
  });
  const act = await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: setId, today: TODAY }));
  if (act.kind !== 'ok') throw new Error(`activate: ${act.kind}`);
  return { setId, memberId };
}

/** Empties the set's window: its future untouched Scheduled events go (lines cascade). */
async function emptyWindow(setId: number): Promise<void> {
  await db.query(
    `DELETE be FROM billing_events be
      WHERE be.product_set_id = ? AND be.event_type = 'charge_created'
        AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.billing_event_id = be.id)`, [setId]);
}

async function scheduled(setId: number): Promise<{ n: number; total: number }> {
  const { rows } = await db.query<{ n: number; total: number | null }>(
    "SELECT COUNT(*) AS n, SUM(amount) AS total FROM billing_events WHERE product_set_id = ? AND event_type = 'charge_created'", [setId]);
  return { n: Number(rows[0].n), total: Number(rows[0].total ?? 0) };
}

describe('Billing Window Maintenance diagnostics (#3808 stage 3)', () => {
  const savedSecret = process.env.INTERNAL_JOBS_SECRET;
  let gymA: string;
  let gymB: string;
  let setA: number;
  let memberA: number;
  let setB: number;
  let fullWindow: { n: number; total: number };

  beforeAll(async () => {
    process.env.INTERNAL_JOBS_SECRET = savedSecret || 'test-internal-jobs-secret';
    gymA = await createTestGym('BW Diag Gym A');
    gymB = await createTestGym('BW Diag Gym B');
    ({ setId: setA, memberId: memberA } = await activeSet(gymA, 'Ana Window'));
    ({ setId: setB } = await activeSet(gymB, 'Bo Window'));
    fullWindow = await scheduled(setA);
    expect(fullWindow.n).toBeGreaterThan(0);
    await emptyWindow(setA);
    await emptyWindow(setB);
  });
  afterAll(async () => {
    if (savedSecret === undefined) delete process.env.INTERNAL_JOBS_SECRET;
    else process.env.INTERNAL_JOBS_SECRET = savedSecret;
    await db.query(`DELETE FROM job_run_log WHERE job = 'billing_window_maintenance' AND run_mode IS NOT NULL`);
    await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymA, gymB]);
    await cleanupTestGyms();
    await db.end();
  });

  it('the Jobs tab offers Debug / Sandbox for the job, with a euro Amount', async () => {
    const res = await auth(request.get('/platform/job-runs/jobs'));
    const item = res.body.items.find((i: any) => i.job === 'billing_window_maintenance');
    expect(item.diagnostics).toBe(true);
  });

  it('Sandbox writes no Billing Event and reports what the pass would create, for the scoped gym only', async () => {
    const res = await run({ mode: 'sandbox', gym_id: gymA });
    expect(res.status).toBe(200);
    const latest = res.body.latest_run;
    expect(latest).toMatchObject({ mode: 'sandbox', gym_scope: { id: gymA }, report_available: true });

    expect((await scheduled(setA)).n).toBe(0);
    expect((await scheduled(setB)).n).toBe(0);

    const rep = await report(latest.id);
    expect(rep.status).toBe(200);
    expect(rep.body.rows.map((r: any) => r.entity_id)).toEqual([String(setA)]);
    expect(rep.body.rows[0]).toMatchObject({
      gym_id: gymA, gym_name: 'BW Diag Gym A', member_id: String(memberA), member_name: 'Ana Window',
      entity_name: `Product Set #${setA}`, process_status: 'processed', provider_status: null,
    });
    expect(Number(rep.body.rows[0].amount)).toBe(fullWindow.total);
    expect(rep.body.rows[0].internal_message).toMatch(/^Would create/);
  });

  it('Debug tops up the scoped gym\'s window, reports its euros, and a second run is at target', async () => {
    const res = await run({ mode: 'debug', gym_id: gymA });
    expect(res.status).toBe(200);
    expect(await scheduled(setA)).toEqual(fullWindow);
    expect((await scheduled(setB)).n).toBe(0);

    const rep = await report(res.body.latest_run.id);
    expect(rep.body.rows).toHaveLength(1);
    expect(rep.body.rows[0].process_status).toBe('processed');
    expect(Number(rep.body.rows[0].amount)).toBe(fullWindow.total);
    expect(rep.body.rows[0].internal_message).toMatch(/^Created/);

    const again = await run({ mode: 'debug', gym_id: gymA });
    const rep2 = await report(again.body.latest_run.id);
    expect(rep2.body.rows[0]).toMatchObject({ process_status: 'skipped', amount: null });
    expect(await scheduled(setA)).toEqual(fullWindow);
  });
});
