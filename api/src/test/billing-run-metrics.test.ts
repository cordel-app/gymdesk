// #4522 — the Billing Run reports the standard job counters over the day's candidate set:
// `processed` is the number of Billing Events the day's selection returned (never every
// scheduled / failed event), each candidate lands in exactly one of created / updated /
// skipped / failed / deleted, and the billing-specific counters keep their meaning. The
// scheduled run persists the standard counters in `billing_run_log`, and the Jobs API's
// metrics agree with what the run answered.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, request } from './helpers';

const provider = vi.hoisted(() => ({
  // Charges succeed unless the order belongs to an event listed in `reject`.
  reject: new Set<number>(),
  calls: [] as Array<{ orderId: string; amount: number }>,
}));
vi.mock('../payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../payments')>()),
  getPaymentProvider: () => ({
    executeRecurring: async (p: { orderId: string; amount: number }) => {
      provider.calls.push(p);
      const rejected = [...provider.reject].some((id) => p.orderId.includes(String(id)));
      return rejected
        ? { success: false, providerRef: 'ref', providerStatus: 'FAILED', errorCode: 'E101', errorMessage: 'Card declined' }
        : { success: true, providerRef: 'ref', providerStatus: 'SUCCEEDED' };
    },
  }),
}));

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
const TODAY = new Date().toISOString().slice(0, 10);
const FUTURE = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

const OUTCOMES = ['created', 'updated', 'skipped', 'failed', 'deleted'] as const;
function expectReconciles(m: Record<string, number>) {
  expect(m.processed).toBe(OUTCOMES.reduce((a, k) => a + m[k], 0));
}

/** A member with an active Product Set, optionally with a stored card and a non-Automated payment method. */
async function member(gymId: string, opts: { card?: boolean; manual?: boolean } = {}) {
  const m = await db.query('INSERT INTO members (gym_id, name, email, default_payment_method) VALUES (?, ?, ?, ?)',
    [gymId, `BR Metrics ${uniq()}`, `br-metrics-${uniq()}@test.com`, opts.manual ? 'cash' : null]);
  const s = await db.query("INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, 'active', ?)",
    [gymId, m.insertId, TODAY]);
  if (opts.card !== false) {
    await db.query("INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', 'tok', 'seq')",
      [gymId, m.insertId]);
  }
  return { memberId: m.insertId as number, setId: s.insertId as number, method: opts.manual ? 'cash' : 'automated' };
}

/** `n` Scheduled 25 € obligations of one member's set on `date`, inserted in one statement. */
async function events(gymId: string, owner: { memberId: number; setId: number; method: string }, date: string, n: number, amount = 25): Promise<number[]> {
  if (n === 0) return [];
  const values = Array.from({ length: n }, () => "(?, ?, 'charge_created', 'system', ?, ?, ?, ?)").join(', ');
  const params = Array.from({ length: n }, () => [gymId, owner.memberId, amount, owner.setId, date, owner.method]).flat();
  const r = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, billing_date, payment_method) VALUES ${values}`, params);
  return Array.from({ length: n }, (_, i) => (r.insertId as number) + i);
}

describe('Billing Run standard job metrics (#4522)', () => {
  const savedSecret = process.env.INTERNAL_JOBS_SECRET;
  let gymLarge: string;
  let gymMixed: string;

  beforeAll(async () => {
    process.env.INTERNAL_JOBS_SECRET = savedSecret || 'test-internal-jobs-secret';
    await db.query("INSERT IGNORE INTO charge_types (code, name, is_system) VALUES ('membership_fee','Membership Fee',1)").catch(() => {});
    gymLarge = await createTestGym('BR Metrics Large');
    gymMixed = await createTestGym('BR Metrics Mixed');
  });
  afterAll(async () => {
    if (savedSecret === undefined) delete process.env.INTERNAL_JOBS_SECRET;
    else process.env.INTERNAL_JOBS_SECRET = savedSecret;
    await db.query(`DELETE FROM job_run_log WHERE job = 'billing_run' AND gym_scope_id IN (?, ?)`, [gymLarge, gymMixed]);
    await db.query('DELETE FROM payment_requests WHERE gym_id IN (?, ?)', [gymLarge, gymMixed]);
    await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymLarge, gymMixed]);
    await cleanupTestGyms();
    await db.end();
  });

  it('processed is the day\'s candidate set — 200 due of 2,000 scheduled — not every scheduled event', async () => {
    // 1,800 Scheduled events not yet due and 200 due today: the day's selection holds 200.
    const owner = await member(gymLarge);
    await events(gymLarge, owner, FUTURE, 1800);
    await events(gymLarge, owner, TODAY, 200);
    const { rows } = await db.query<any>(
      "SELECT COUNT(*) AS n FROM billing_events WHERE gym_id = ? AND status = 'scheduled'", [gymLarge]);
    expect(Number(rows[0].n)).toBe(2000);

    const res = await auth(request.post('/platform/job-runs/jobs/billing_run/run')).send({ mode: 'sandbox', gym_id: gymLarge });
    expect(res.status).toBe(200);
    const m = res.body.latest_run.metrics;
    expect(m).toEqual({ processed: 200, created: 0, updated: 200, skipped: 0, failed: 0, deleted: 0 });
    expectReconciles(m);
    expect(provider.calls).toHaveLength(0);
  }, 120_000);

  it('a Debug run counts each candidate once: paid, waived and Overdue updated, rejected and no-card failed, left-alone skipped', async () => {
    provider.calls = [];
    const paid = await events(gymMixed, await member(gymMixed), TODAY, 1);
    const waived = await events(gymMixed, await member(gymMixed), TODAY, 1, 0);
    const overdue = await events(gymMixed, await member(gymMixed, { manual: true }), TODAY, 1);
    const rejected = await events(gymMixed, await member(gymMixed), TODAY, 1);
    const noCard = await events(gymMixed, await member(gymMixed, { card: false }), TODAY, 1);
    await events(gymMixed, await member(gymMixed), FUTURE, 3); // not candidates
    provider.reject = new Set(rejected);

    const run = () => auth(request.post('/platform/job-runs/jobs/billing_run/run')).send({ mode: 'debug', gym_id: gymMixed });
    const first = await run();
    expect(first.status).toBe(200);
    expect(first.body.latest_run.metrics).toEqual({ processed: 5, created: 0, updated: 3, skipped: 0, failed: 2, deleted: 0 });
    // The billing-specific counters keep their meaning beside the standard ones.
    const { rows } = await db.query<any>('SELECT details FROM job_run_log WHERE id = ?', [String(first.body.latest_run.id).replace(/^\D+/, '')]);
    const details = typeof rows[0].details === 'string' ? JSON.parse(rows[0].details) : rows[0].details;
    expect(details).toMatchObject({ processed: 5, succeeded: 1, waived: 1, overdue: 1, failed: 2, skipped: 0 });
    // The paid one, and the rejected one with its immediate first retry (#4906).
    expect(provider.calls).toHaveLength(3);
    expect(paid).toHaveLength(1);
    expect(waived.length + overdue.length + noCard.length).toBe(3);

    // The second run of the day: the rejected one (its next retry is tomorrow's), the no-card one (already
    // Failed) and the Overdue one (already Overdue) are candidates left as they were.
    const second = await run();
    const m2 = second.body.latest_run.metrics;
    expect(m2).toEqual({ processed: 3, created: 0, updated: 0, skipped: 3, failed: 0, deleted: 0 });
    expectReconciles(m2);
  });

  it('the scheduled run persists the standard counters in its log, and the Jobs API agrees with the response', async () => {
    await events(gymMixed, await member(gymMixed), TODAY, 2);
    const res = await request.post('/billing/run').set('X-Internal-Secret', process.env.INTERNAL_JOBS_SECRET as string)
      .set('x-job-trigger', 'manual').send({});
    // A run completed earlier today by another file of this shard would answer the zeroed
    // no-op; a manual start from Cordel → Jobs runs regardless (#3566).
    expect(res.status).toBe(200);
    const m = res.body.metrics;
    expect(m).toMatchObject({ created: 0, deleted: 0 });
    expectReconciles(m);
    expect(m.processed).toBe(res.body.processed);
    expect(m.skipped).toBe(res.body.skipped);
    expect(m.failed).toBe(res.body.failed);
    expect(m.updated).toBe(res.body.succeeded + res.body.waived + res.body.overdue);
    // Billing-specific counters are still in the response.
    for (const k of ['succeeded', 'waived', 'paused', 'receipts_issued']) expect(typeof res.body[k]).toBe('number');

    const { rows } = await db.query<any>(
      'SELECT id, processed, created, updated, skipped, failed, deleted, succeeded, waived FROM billing_run_log ORDER BY id DESC LIMIT 1');
    const { id: logId, ...stored } = rows[0];
    expect(stored).toEqual({ ...m, succeeded: res.body.succeeded, waived: res.body.waived });

    const jobs = await auth(request.get('/platform/job-runs?job=billing_run&limit=100'));
    expect(jobs.status).toBe(200);
    const latest = jobs.body.items.find((r: any) => r.id === `billing_run_log:${logId}`);
    expect(latest.metrics).toEqual(m);
  });

  it('#4906: scheduled and manual runs follow the retry schedule, and every Attempts value reads it', async () => {
    const [id] = await events(gymMixed, await member(gymMixed), TODAY, 1);
    provider.reject = new Set([id]);
    const run = (trigger?: string) => {
      const r = request.post('/billing/run').set('X-Internal-Secret', process.env.INTERNAL_JOBS_SECRET as string);
      return (trigger ? r.set('x-job-trigger', trigger) : r).send({});
    };
    const read = async () => {
      const get = (path: string) => auth(request.get(path)).set('x-gym-id', gymMixed);
      const list = (await get(`/payments/billing-events?id=${id}`)).body.items.find((e: any) => e.id === id);
      const detail = (await get(`/payments/billing-events/${id}`)).body;
      const txs = (await get(`/payments/billing-events/${id}/transactions`)).body.items;
      expect([detail.retry_count, detail.max_retries]).toEqual([list.retry_count, list.max_retries]);
      return { shown: `${list.retry_count}/${list.max_retries}`, txs: txs.map((t: any) => t.retry_number).sort() };
    };
    expect(await read()).toEqual({ shown: '0/6', txs: [] });

    await db.query('DELETE FROM billing_run_log WHERE run_date = UTC_DATE()');
    expect((await run()).body.skipped_reason).toBeUndefined();
    expect(await read()).toEqual({ shown: '1/6', txs: [0, 1] });

    // A manual run the same day is not refused, and makes no further retry.
    expect((await run('manual')).status).toBe(200);
    expect(await read()).toEqual({ shown: '1/6', txs: [0, 1] });

    await db.query('UPDATE payment_requests SET created_at = DATE_SUB(created_at, INTERVAL 1 DAY) WHERE billing_event_id = ?', [id]);
    expect((await run('manual')).status).toBe(200);
    expect(await read()).toEqual({ shown: '2/6', txs: [0, 1, 2] });
  });
});
