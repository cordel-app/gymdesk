// #4523 — Billing Cleanup reports the six standard job metrics, each entity's five outcomes under
// names that say the entity and the action, and its action counters renamed the same way; the
// scheduled, Debug and Sandbox runs count with one definition, and the job no longer settles a
// provider refund left pending.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, ageTestCart, cleanupTestGyms, createTestGym, request } from './helpers';
import {
  BILLING_CLEANUP_ACTION_COUNTERS, BILLING_CLEANUP_ENTITIES, entityOutcomeKey,
} from '../domain/billingCleanupMetrics';
import { JOB_METRIC_OUTCOMES } from '../domain/jobRuns';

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
const runJob = (body: object) => auth(request.post('/platform/job-runs/jobs/billing_cleanup/run')).send(body);

let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

async function member(gymId: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, `Metrics ${uniq()}`, `bc-metrics-${uniq()}@test.com`]);
  return Number(insertId);
}

/** A request whose checkout link expired unopened. */
async function unopenedRequest(gymId: string, memberId: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO payment_requests (gym_id, member_id, amount, currency, status, provider,
        provider_order, page_token, page_token_expires, created_by, source)
     VALUES (?, ?, '0.00', 'EUR', 'pending', 'monei', ?, ?, DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 MINUTE), 'test', 'card_update')`,
    [gymId, memberId, `bcm-${uniq()}`, `tok-${uniq()}`]);
  return Number(insertId);
}

/** A cart holding `lines` staff one-time lines, aged past its two hours. */
async function expiredCart(gymId: string, memberId: number, lines: number): Promise<number> {
  let first = 0;
  for (let i = 0; i < lines; i += 1) {
    const { insertId: productId } = await db.query(
      `INSERT INTO products
         (gym_id, name, type, billing_frequency, status, enrollment_status, is_system, currency, amount, tax_behavior)
       VALUES (?, ?, 'fee', 'once', 'active', 'public', 0, 'EUR', '10.00', 'inclusive')`,
      [gymId, `Item ${uniq()}`]);
    const res = await auth(request.post(`/members/${memberId}/product-purchases`)).set('x-gym-id', gymId)
      .send({ product_id: productId, draft: true });
    expect(res.status).toBe(201);
    if (i === 0) first = Number(res.body.purchaseId);
  }
  await ageTestCart({ lineId: first }, 130);
  const { rows } = await db.query<{ purchase_id: number }>(
    'SELECT purchase_id FROM product_oneoff_snapshots WHERE source_id = ?', [first]);
  return Number(rows[0].purchase_id);
}

/** A collected provider payment with a refund the provider has not confirmed, aged past a day. */
async function pendingProviderRefund(gymId: string, memberId: number): Promise<number> {
  const { insertId: original } = await db.query(
    `INSERT INTO payment_requests (gym_id, member_id, amount, currency, status, provider, provider_ref, method, created_by, source)
     VALUES (?, ?, '40.00', 'EUR', 'completed', 'monei', ?, 'provider', 'test', 'admin')`,
    [gymId, memberId, `pay_${uniq()}`]);
  const { insertId: refund } = await db.query(
    `INSERT INTO payment_requests (gym_id, member_id, amount, currency, status, provider, method, transaction_type,
        refund_of_payment_request_id, created_by, source, created_at)
     VALUES (?, ?, '40.00', 'EUR', 'pending', 'monei', 'provider', 'refund', ?, 'test', 'admin', DATE_SUB(UTC_TIMESTAMP(), INTERVAL 30 HOUR))`,
    [gymId, memberId, original]);
  return Number(refund);
}

const statusOf = async (id: number) =>
  (await db.query<{ status: string }>('SELECT status FROM payment_requests WHERE id = ?', [id])).rows[0].status;

/** Every check the issue's reconciliation asks of one run's counters. */
function expectReconciled(details: Record<string, any>) {
  const m = details.metrics;
  expect(m.processed).toBe(m.created + m.updated + m.skipped + m.failed + m.deleted);
  for (const k of JOB_METRIC_OUTCOMES) {
    const sum = BILLING_CLEANUP_ENTITIES.reduce((a, e) => a + details[entityOutcomeKey(e, k)], 0);
    expect(sum).toBe(m[k]);
  }
  for (const a of BILLING_CLEANUP_ACTION_COUNTERS) expect(typeof details[a]).toBe('number');
  expect(details['Payment Requests expired'])
    .toBe(details['Payment Requests expired unopened'] + details['Payment Requests expired abandoned']);
  // The refund step is gone, and with it every refund counter and the old unprefixed names.
  for (const gone of ['refunds_completed', 'refunds_failed', 'expired', 'carts_expired', 'pending_payments_expired', 'examined']) {
    expect(details).not.toHaveProperty(gone);
  }
}

describe('Billing Cleanup metrics (#4523)', () => {
  const savedSecret = process.env.INTERNAL_JOBS_SECRET;
  const SECRET = savedSecret || 'test-internal-jobs-secret';
  let gymId: string;
  let memberId: number;

  beforeAll(async () => {
    process.env.INTERNAL_JOBS_SECRET = SECRET;
    gymId = await createTestGym('BC Metrics Gym');
    memberId = await member(gymId);
  });
  afterAll(async () => {
    if (savedSecret === undefined) delete process.env.INTERNAL_JOBS_SECRET;
    else process.env.INTERNAL_JOBS_SECRET = savedSecret;
    await db.query(`DELETE FROM job_run_log WHERE job = 'billing_cleanup' AND run_mode IS NOT NULL`);
    await cleanupTestGyms();
    await db.end();
  });

  it('counts each record once under its own entity: a request updated, a cart and each line it held deleted', async () => {
    const req = await unopenedRequest(gymId, memberId);
    await expiredCart(gymId, memberId, 2);

    const sandbox = await runJob({ mode: 'sandbox', gym_id: gymId });
    expect(sandbox.status).toBe(200);
    const debug = await runJob({ mode: 'debug', gym_id: gymId });
    expect(debug.status).toBe(200);
    expect(await statusOf(req)).toBe('expired');

    // Sandbox counts what the run would do with the same definitions, so the two agree.
    for (const run of [sandbox.body.latest_run, debug.body.latest_run]) {
      // 1 request + 1 cart + 2 one-time lines, the cart not counted again for its lines.
      expect(run.metrics).toEqual({ processed: 4, created: 0, updated: 1, skipped: 0, failed: 0, deleted: 3 });
      expect(run.details).toMatchObject({
        'Payment Requests updated': 1,
        'Carts deleted': 1,
        'Purchase Drafts deleted': 2,
        'Product Set Drafts deleted': 0,
        'Purchases updated': 0,
        'Billing Events updated': 0,
        'Payment Requests expired': 1,
        'Payment Requests expired unopened': 1,
        'Payment Requests expired abandoned': 0,
        'Carts expired': 1,
        'Purchase Drafts expired': 2,
      });
      expectReconciled(run.details);
    }

    const again = await runJob({ mode: 'debug', gym_id: gymId });
    expect(again.body.latest_run.metrics).toEqual({ processed: 0, created: 0, updated: 0, skipped: 0, failed: 0, deleted: 0 });
  });

  it('no longer touches a provider refund left pending, nor reports one', async () => {
    const refund = await pendingProviderRefund(gymId, memberId);
    const res = await runJob({ mode: 'debug', gym_id: gymId });
    expect(res.status).toBe(200);
    expect(await statusOf(refund)).toBe('pending');
    const rows = (await auth(request.get(`/platform/job-runs/runs/${encodeURIComponent(res.body.latest_run.id)}/report`))).body.rows;
    expect(rows.filter((r: any) => r.entity_name === 'Refunded payment')).toEqual([]);
    expectReconciled(res.body.latest_run.details);
  });

  it('the scheduled run answers and stores the same counters, and they reconcile', async () => {
    await unopenedRequest(gymId, memberId);
    const res = await request.post('/billing/cleanup').set('x-internal-secret', SECRET);
    expect(res.status).toBe(200);
    expectReconciled(res.body);
    expect(res.body['Payment Requests expired unopened']).toBeGreaterThanOrEqual(1);
    expect(res.body['Payment Requests updated']).toBeGreaterThanOrEqual(1);

    const { rows } = await db.query<any>(
      `SELECT details FROM job_run_log WHERE job = 'billing_cleanup' AND run_mode IS NULL ORDER BY id DESC LIMIT 1`);
    const details = typeof rows[0].details === 'string' ? JSON.parse(rows[0].details) : rows[0].details;
    expect(details).toEqual(res.body);
  });
});
