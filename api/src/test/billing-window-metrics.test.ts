// #4531 — Billing Window Maintenance's standard metrics count Billing Events, never Product Sets:
// `created` the events inserted (or that a Sandbox would insert), `skipped` the existing events that
// already hold a planned obligation (once each, however many consolidated obligations they hold),
// `failed` an identified event whose insert failed; `processed` is their sum. The Product Set
// counters stay alongside as supplementary diagnostics, and the scheduled run, Debug and Sandbox
// share the definitions.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, request } from './helpers';
import { createDraft } from '../api/product-sets';
import {
  activateWithEvents, addPlanSnapshotToProductSet, addProductSetService, ensureSchedule,
} from '../api/product-set-configuration';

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
const TODAY = new Date().toISOString().slice(0, 10);
const actor = { name: 'Test', type: 'staff' };
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

/** The specific counters #4531 keeps beside the standard metrics, in a run's stored details. */
const SPECIFIC_COUNTERS = [
  'target_events', 'events_created', 'already_covered', 'lines_consolidated', 'zero_value_skipped',
  'obligations_examined', 'product_sets_updated', 'product_sets_examined', 'product_sets_at_target',
  'product_sets_shortfall', 'product_sets_incomplete', 'product_sets_below_target',
];

async function member(gymId: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Window Metrics', `bw-metrics-${uniq()}@test.com`]);
  return insertId;
}

/** An Active Product Set of a monthly plan at `price` €, its window filled by activation. */
async function planSet(gymId: string, price: number): Promise<number> {
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', '1')`, [gymId, `BWM Plan ${uniq()}`]);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, ?, '2020-01-01', 'active')`, [gymId, planId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, planId]);
  const ownerMemberId = await member(gymId);
  const setId = await db.transaction(async (tx) => {
    const d = await createDraft(tx, { gymId, ownerMemberId, membershipPlanId: planId, startsAt: TODAY, actor });
    if (d.kind !== 'created') throw new Error(`expected created, got ${d.kind}`);
    await addPlanSnapshotToProductSet(tx, { gymId, productSetId: d.productSet.id, membershipPlanId: planId, membershipFeePrice: price, startsAt: TODAY });
    return d.productSet.id;
  });
  const act = await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: setId, today: TODAY }));
  if (act.kind !== 'ok') throw new Error(`activate: ${act.kind}`);
  return setId;
}

/** An Active plan-less set with two monthly lines on two schedules: every date holds ONE event of two lines. */
async function consolidatedSet(gymId: string): Promise<number> {
  const productIds: number[] = [];
  for (const [name, amount] of [['Towel', 9], ['Parking', 15]] as const) {
    const { insertId } = await db.query(
      `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, availability, is_system)
       VALUES (?, ?, 'fee', ?, 'EUR', 'month', 'active', 'available', 0)`, [gymId, `${name}-${uniq()}`, amount]);
    productIds.push(insertId);
  }
  const ownerMemberId = await member(gymId);
  const setId = await db.transaction(async (tx) => {
    const d = await createDraft(tx, { gymId, ownerMemberId, membershipPlanId: null, startsAt: TODAY, actor });
    if (d.kind !== 'created') throw new Error('expected created');
    for (const [i, productId] of productIds.entries()) {
      const scheduleId = await ensureSchedule(tx, {
        gymId, productSetId: d.productSet.id, key: `line-${i}`, anchorDate: TODAY, cadenceInterval: 1, cadenceUnit: 'month',
      });
      await addProductSetService(tx, { gymId, productSetId: d.productSet.id, productId, quantity: 1, startsAt: TODAY, scheduleId });
    }
    return d.productSet.id;
  });
  await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: setId, today: TODAY }));
  return setId;
}

/** Empties the set's window: its untouched Scheduled events go (lines cascade). */
async function emptyWindow(setId: number): Promise<void> {
  await db.query(
    `DELETE be FROM billing_events be
      WHERE be.product_set_id = ? AND be.event_type = 'charge_created'
        AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.billing_event_id = be.id)`, [setId]);
}

async function events(setId: number): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    "SELECT COUNT(*) AS n FROM billing_events WHERE product_set_id = ? AND event_type = 'charge_created'", [setId]);
  return Number(rows[0].n);
}

async function obligationLines(setId: number): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM billing_event_lines bl JOIN billing_events be ON be.id = bl.billing_event_id
      WHERE be.product_set_id = ? AND be.event_type = 'charge_created'`, [setId]);
  return Number(rows[0].n);
}

const expectEquation = (m: any) =>
  expect(m.processed).toBe(m.created + m.updated + m.skipped + m.failed + m.deleted);

describe('Billing Window Maintenance metrics count Billing Events (#4531)', () => {
  const savedSecret = process.env.INTERNAL_JOBS_SECRET;
  let gymId: string;
  let failGymId: string;
  let fullSet: number;
  let emptySet: number;
  let consolidated: number;
  let toCreate: number;
  let failSet: number;

  beforeAll(async () => {
    process.env.INTERNAL_JOBS_SECRET = savedSecret || 'test-internal-jobs-secret';
    gymId = await createTestGym('BW Metrics Gym');
    failGymId = await createTestGym('BW Metrics Failing Gym');
    fullSet = await planSet(gymId, 50);
    emptySet = await planSet(gymId, 40);
    toCreate = await events(emptySet);
    expect(toCreate).toBeGreaterThan(0);
    await emptyWindow(emptySet);
    consolidated = await consolidatedSet(gymId);
    // Consolidation: fewer events than the obligations they hold.
    expect(await obligationLines(consolidated)).toBeGreaterThan(await events(consolidated));
    // A free plan owes nothing: an Active set with no future event to materialise.
    const freeSet = await planSet(gymId, 0);
    expect(await events(freeSet)).toBe(0);

    failSet = await planSet(failGymId, 30);
    await emptyWindow(failSet);
  });
  afterAll(async () => {
    if (savedSecret === undefined) delete process.env.INTERNAL_JOBS_SECRET;
    else process.env.INTERNAL_JOBS_SECRET = savedSecret;
    await db.query(`DELETE FROM job_run_log WHERE job = 'billing_window_maintenance' AND gym_scope_id IN (?, ?)`, [gymId, failGymId]);
    await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymId, failGymId]);
    await cleanupTestGyms();
    await db.end();
  });

  it('Sandbox counts the events it would create and the existing ones it skips, each event once', async () => {
    const skipped = (await events(fullSet)) + (await events(consolidated));
    const res = await run({ mode: 'sandbox', gym_id: gymId });
    expect(res.status).toBe(200);
    const latest = res.body.latest_run;
    expect(latest.metrics).toEqual({
      processed: toCreate + skipped, created: toCreate, updated: 0, skipped, failed: 0, deleted: 0,
    });
    // The Product Set counters are kept, with their own units, beside the standard metrics.
    for (const k of SPECIFIC_COUNTERS) expect(latest.details).toHaveProperty(k);
    expect(latest.details).toMatchObject({
      product_sets_examined: 4, product_sets_updated: 1, events_created: toCreate, failures: 0,
    });
    // Consolidated obligations are counted per obligation there, never per event here.
    expect(latest.details.already_covered).toBeGreaterThan(skipped);
    expect(await events(emptySet)).toBe(0);
  });

  it('Debug uses the same definitions: created then skipped on the next run, no Product Set counted', async () => {
    const before = (await events(fullSet)) + (await events(consolidated));
    const first = await run({ mode: 'debug', gym_id: gymId });
    expect(first.status).toBe(200);
    expect(await events(emptySet)).toBe(toCreate);
    expect(first.body.latest_run.metrics).toEqual({
      processed: toCreate + before, created: toCreate, updated: 0, skipped: before, failed: 0, deleted: 0,
    });

    const second = await run({ mode: 'debug', gym_id: gymId });
    const m = second.body.latest_run.metrics;
    expect(m).toEqual({
      processed: toCreate + before, created: 0, updated: 0, skipped: toCreate + before, failed: 0, deleted: 0,
    });
    expect(second.body.latest_run.details).toMatchObject({ product_sets_examined: 4, product_sets_updated: 0, events_created: 0 });
  });

  it('an event whose insert fails is failed, and nothing of its rolled-back set counts as created', async () => {
    // A write failure cannot be produced on demand against the real database: the failing set's
    // Billing Event insert is refused at the transaction boundary, everything else runs for real.
    const original = db.transaction.bind(db);
    const spy = vi.spyOn(db, 'transaction').mockImplementation((fn: any) => original((tx) => fn({
      query: (sql: string, params?: any[]) => (/^\s*INSERT INTO billing_events\b/.test(sql) && params?.includes(failSet)
        ? Promise.reject(new Error('bw metrics test: insert refused'))
        : tx.query(sql, params)),
    })));
    try {
      const res = await run({ mode: 'debug', gym_id: failGymId });
      const latest = res.body.latest_run;
      expect(latest.status).toBe('failed');
      expect(latest.metrics).toEqual({ processed: 1, created: 0, updated: 0, skipped: 0, failed: 1, deleted: 0 });
      // The Product Set count of the failure stays its own counter.
      expect(latest.details).toMatchObject({ failures: 1, events_created: 0, product_sets_examined: 1 });
      expect(await events(failSet)).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('the scheduled run stores the same metrics: Billing Events, the equation holding', async () => {
    const res = await request.post('/billing/maintain-window').set('x-internal-secret', process.env.INTERNAL_JOBS_SECRET!);
    expect(res.status).toBe(200);
    expectEquation(res.body.metrics);
    expect(res.body.metrics.created).toBe(res.body.events_created);
    expect(res.body.metrics.updated).toBe(0);
    expect(res.body.metrics.deleted).toBe(0);
    // The failing set's window is filled now that its insert is allowed again.
    expect(await events(failSet)).toBeGreaterThan(0);
    const { rows } = await db.query<{ details: any }>(
      `SELECT details FROM job_run_log WHERE job = 'billing_window_maintenance' AND run_mode IS NULL ORDER BY id DESC LIMIT 1`);
    const details = typeof rows[0].details === 'string' ? JSON.parse(rows[0].details) : rows[0].details;
    expect(details.metrics).toEqual(res.body.metrics);
    for (const k of SPECIFIC_COUNTERS) expect(details).toHaveProperty(k);
  });
});
