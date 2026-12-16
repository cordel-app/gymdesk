// #3808 stage 7 — Cordel → Jobs: Play with Debug and Play Sandbox for the Billing Cleanup job.
// Debug runs the cleanup's steps as the scheduled run does and reports every record it evaluated
// (here a never-opened checkout request and an expired cart); Sandbox reports the same and changes
// nothing; the gym scope narrows what each step selects.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, ageTestCart, cleanupTestGyms, createTestGym, request } from './helpers';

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
const run = (body: object) => auth(request.post('/platform/job-runs/jobs/billing_cleanup/run')).send(body);
const report = (runId: string) => auth(request.get(`/platform/job-runs/runs/${encodeURIComponent(runId)}/report`));

let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

async function member(gymId: string, name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `bc-diag-${uniq()}@test.com`]);
  return Number(insertId);
}

/** A card-verification request whose checkout link expired unopened. */
async function unopenedRequest(gymId: string, memberId: number): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO payment_requests (gym_id, member_id, amount, currency, charge_type_id, status, provider,
        provider_order, page_token, page_token_expires, created_by, source)
     VALUES (?, ?, '0.00', 'EUR', NULL, 'pending', 'monei', ?, ?, DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 MINUTE), 'test', 'card_update')`,
    [gymId, memberId, `bc-${uniq()}`, `tok-${uniq()}`]);
  return Number(insertId);
}

/** A staff draft (one-time line) in the member's cart, aged past its two hours. */
async function expiredCart(gymId: string, memberId: number): Promise<number> {
  const { insertId: productId } = await db.query(
    `INSERT INTO products
       (gym_id, name, type, billing_frequency, status, enrollment_status, is_system, currency, amount, tax_behavior)
     VALUES (?, ?, 'fee', 'once', 'active', 'public', 0, 'EUR', '25.00', 'inclusive')`,
    [gymId, `Towel ${uniq()}`]);
  const res = await auth(request.post(`/members/${memberId}/product-purchases`)).set('x-gym-id', gymId)
    .send({ product_id: productId, draft: true });
  expect(res.status).toBe(201);
  const lineId = Number(res.body.purchaseId);
  await ageTestCart({ lineId }, 130);
  const { rows } = await db.query<{ purchase_id: number }>(
    'SELECT purchase_id FROM product_oneoff_snapshots WHERE source_id = ?', [lineId]);
  return Number(rows[0].purchase_id);
}

const requestStatus = async (id: number) =>
  (await db.query<{ status: string }>('SELECT status FROM payment_requests WHERE id = ?', [id])).rows[0].status;
const cartStatus = async (id: number) =>
  (await db.query<{ status: string }>('SELECT status FROM purchases WHERE id = ?', [id])).rows[0]?.status ?? null;

describe('Billing Cleanup diagnostics (#3808 stage 7)', () => {
  const savedSecret = process.env.INTERNAL_JOBS_SECRET;
  let gymA: string;
  let gymB: string;
  let memberA: number;
  let reqA: number;
  let reqB: number;
  let cartA: number;

  beforeAll(async () => {
    process.env.INTERNAL_JOBS_SECRET = savedSecret || 'test-internal-jobs-secret';
    gymA = await createTestGym('BC Diag Gym A');
    gymB = await createTestGym('BC Diag Gym B');
    memberA = await member(gymA, 'Ana Cleanup');
    const memberB = await member(gymB, 'Bo Cleanup');
    reqA = await unopenedRequest(gymA, memberA);
    reqB = await unopenedRequest(gymB, memberB);
    cartA = await expiredCart(gymA, memberA);
  });
  afterAll(async () => {
    if (savedSecret === undefined) delete process.env.INTERNAL_JOBS_SECRET;
    else process.env.INTERNAL_JOBS_SECRET = savedSecret;
    await db.query(`DELETE FROM job_run_log WHERE job = 'billing_cleanup' AND run_mode IS NOT NULL`);
    await cleanupTestGyms();
    await db.end();
  });

  it('the Jobs tab offers Debug / Sandbox for the job', async () => {
    const res = await auth(request.get('/platform/job-runs/jobs'));
    const byJob = Object.fromEntries(res.body.items.map((i: any) => [i.job, i.diagnostics]));
    expect(byJob.billing_cleanup).toBe(true);
  });

  it('Sandbox changes nothing and reports the gym\'s request and cart as what it would expire', async () => {
    const res = await run({ mode: 'sandbox', gym_id: gymA });
    expect(res.status).toBe(200);
    const latest = res.body.latest_run;
    expect(latest).toMatchObject({ mode: 'sandbox', gym_scope: { id: gymA }, report_available: true });
    // #4523: the request is updated; the cart and the one-time line it holds are deleted, each its own item.
    expect(latest.metrics).toEqual({ processed: 3, created: 0, updated: 1, skipped: 0, failed: 0, deleted: 2 });
    expect(latest.details).toMatchObject({
      'Payment Requests updated': 1, 'Carts deleted': 1, 'Purchase Drafts deleted': 1, 'Product Set Drafts deleted': 0,
      'Payment Requests expired': 1, 'Payment Requests expired unopened': 1, 'Carts expired': 1, 'Purchase Drafts expired': 1,
    });

    expect(await requestStatus(reqA)).toBe('pending');
    expect(await requestStatus(reqB)).toBe('pending');
    expect(await cartStatus(cartA)).toBe('in_cart');

    const rows = (await report(latest.id)).body.rows;
    expect(rows).toHaveLength(2);
    const req = rows.find((r: any) => r.entity_name === 'Payment request');
    expect(req).toMatchObject({
      gym_id: gymA, gym_name: 'BC Diag Gym A', member_id: String(memberA), member_name: 'Ana Cleanup',
      entity_id: String(reqA), process_status: 'processed', amount: 0, provider_status: null,
    });
    expect(req.internal_message).toMatch(/^Would expire: the checkout link was never opened/);
    const cart = rows.find((r: any) => r.entity_name !== 'Payment request' && r.entity_id === String(cartA));
    expect(cart).toMatchObject({ member_name: 'Ana Cleanup', process_status: 'processed', amount: null });
    expect(cart.internal_message).toBe('Would expire the cart: 0 Product Set Draft(s) and 1 one-time line(s)');
  });

  it('Debug expires within the scope only, and a second run finds nothing left', async () => {
    const res = await run({ mode: 'debug', gym_id: gymA });
    expect(res.status).toBe(200);
    expect(await requestStatus(reqA)).toBe('expired');
    expect(await requestStatus(reqB)).toBe('pending');
    expect(await cartStatus(cartA)).not.toBe('in_cart');

    const rows = (await report(res.body.latest_run.id)).body.rows;
    expect(rows).toHaveLength(2);
    expect(rows.find((r: any) => r.entity_name === 'Payment request' && r.entity_id === String(reqA)).internal_message).toMatch(/^Expired: the checkout link/);
    expect(rows.find((r: any) => r.entity_name !== 'Payment request' && r.entity_id === String(cartA)).internal_message)
      .toBe('Expired the cart: 0 Product Set Draft(s) and 1 one-time line(s)');

    const again = await run({ mode: 'debug', gym_id: gymA });
    expect(again.body.latest_run.metrics).toEqual({ processed: 0, created: 0, updated: 0, skipped: 0, failed: 0, deleted: 0 });
  });
});
