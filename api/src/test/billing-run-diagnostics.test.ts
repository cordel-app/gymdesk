// #3808 stage 9 — Cordel → Jobs: Debug and Sandbox for the Billing Run. Sandbox decides each
// due Billing Event of the scoped gym and writes nothing nor calls the provider; Debug is the real
// charging pass narrowed to the gym, reporting each event with the provider's raw status; neither
// claims the day's `billing_run_log` slot.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, request } from './helpers';

const provider = vi.hoisted(() => ({
  next: { success: true, providerRef: 'ref', providerStatus: 'SUCCEEDED' } as any,
  calls: [] as Array<{ orderId: string; amount: number }>,
}));
vi.mock('../payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../payments')>()),
  getPaymentProvider: () => ({
    executeRecurring: async (p: { orderId: string; amount: number }) => {
      provider.calls.push(p);
      return provider.next;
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
const run = (body: object) => auth(request.post('/platform/job-runs/jobs/billing_run/run')).send(body);
const report = (runId: string) => auth(request.get(`/platform/job-runs/runs/${encodeURIComponent(runId)}/report`));
const TODAY = new Date().toISOString().slice(0, 10);
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

/** A due 25 € Scheduled obligation of a new member named `name`, with or without a stored card. */
async function dueEvent(gymId: string, name: string, card = true): Promise<{ eventId: number; memberId: number; setId: number }> {
  const m = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `br-diag-${uniq()}@test.com`]);
  const s = await db.query('INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, \'active\', ?)',
    [gymId, m.insertId, TODAY]);
  if (card) {
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', 'tok', 'seq')`,
      [gymId, m.insertId]);
  }
  const e = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, billing_date, payment_method)
     VALUES (?, ?, 'charge_created', 'system', 25, ?, ?, 'automated')`,
    [gymId, m.insertId, s.insertId, TODAY]);
  return { eventId: e.insertId, memberId: m.insertId, setId: s.insertId };
}

async function eventRow(id: number) {
  const { rows } = await db.query<any>('SELECT status, event_type FROM billing_events WHERE id = ?', [id]);
  return rows[0];
}
async function attemptCount(id: number): Promise<number> {
  const { rows } = await db.query<any>('SELECT COUNT(*) AS n FROM payment_requests WHERE billing_event_id = ?', [id]);
  return Number(rows[0].n);
}
async function billingRunLogRows(): Promise<number> {
  const { rows } = await db.query<any>('SELECT COUNT(*) AS n FROM billing_run_log');
  return Number(rows[0].n);
}

describe('Billing Run diagnostics (#3808 stage 9)', () => {
  const savedSecret = process.env.INTERNAL_JOBS_SECRET;
  let gymA: string;
  let gymB: string;
  let charged: { eventId: number; memberId: number; setId: number };
  let noCard: { eventId: number };
  let otherGym: { eventId: number };

  beforeAll(async () => {
    process.env.INTERNAL_JOBS_SECRET = savedSecret || 'test-internal-jobs-secret';
    await db.query("INSERT IGNORE INTO charge_types (code, name, is_system) VALUES ('membership_fee','Membership Fee',1)").catch(() => {});
    gymA = await createTestGym('BR Diag Gym A');
    gymB = await createTestGym('BR Diag Gym B');
    charged = await dueEvent(gymA, 'Ana Billing');
    noCard = await dueEvent(gymA, 'Bea NoCard', false);
    otherGym = await dueEvent(gymB, 'Bo Other');
  });
  afterEach(() => { provider.calls = []; });
  afterAll(async () => {
    if (savedSecret === undefined) delete process.env.INTERNAL_JOBS_SECRET;
    else process.env.INTERNAL_JOBS_SECRET = savedSecret;
    await db.query(`DELETE FROM job_run_log WHERE job = 'billing_run' AND run_mode IS NOT NULL`);
    await db.query('DELETE FROM payment_requests WHERE gym_id IN (?, ?)', [gymA, gymB]);
    await db.query('DELETE FROM billing_events WHERE gym_id IN (?, ?)', [gymA, gymB]);
    await cleanupTestGyms();
    await db.end();
  });

  it('the Jobs tab offers Debug / Sandbox for the Billing Run', async () => {
    const res = await auth(request.get('/platform/job-runs/jobs'));
    expect(res.body.items.find((i: any) => i.job === 'billing_run').diagnostics).toBe(true);
  });

  it('Sandbox writes nothing, calls no provider and reports what the run would do, for the scoped gym only', async () => {
    const logBefore = await billingRunLogRows();
    const res = await run({ mode: 'sandbox', gym_id: gymA });
    expect(res.status).toBe(200);
    const latest = res.body.latest_run;
    expect(latest).toMatchObject({ mode: 'sandbox', gym_scope: { id: gymA }, report_available: true });

    expect(provider.calls).toHaveLength(0);
    expect(await attemptCount(charged.eventId)).toBe(0);
    expect(await eventRow(charged.eventId)).toMatchObject({ status: 'scheduled', event_type: 'charge_created' });
    expect(await eventRow(noCard.eventId)).toMatchObject({ event_type: 'charge_created' });
    expect(await billingRunLogRows()).toBe(logBefore);

    const rep = await report(latest.id);
    expect(rep.status).toBe(200);
    const byEntity = Object.fromEntries(rep.body.rows.map((r: any) => [String(r.entity_id), r]));
    expect(Object.keys(byEntity).sort()).toEqual([String(charged.eventId), String(noCard.eventId)].sort());
    expect(byEntity[String(charged.eventId)]).toMatchObject({
      gym_id: gymA, gym_name: 'BR Diag Gym A', member_id: String(charged.memberId), member_name: 'Ana Billing',
      related_entity_name: `Product Set #${charged.setId}`, process_status: 'processed', provider_status: null,
    });
    expect(Number(byEntity[String(charged.eventId)].amount)).toBe(25);
    expect(byEntity[String(charged.eventId)].internal_message).toMatch(/^Would charge 25\.00 €/);
    expect(byEntity[String(noCard.eventId)]).toMatchObject({ process_status: 'failed' });
    expect(byEntity[String(noCard.eventId)].internal_message).toMatch(/^Would mark Failed/);
  });

  it('Debug charges the scoped gym only, reports the provider status, claims no run-log slot, and a second run skips', async () => {
    const logBefore = await billingRunLogRows();
    const res = await run({ mode: 'debug', gym_id: gymA });
    expect(res.status).toBe(200);
    expect(provider.calls).toEqual([expect.objectContaining({ amount: 2500 })]);
    expect(await eventRow(charged.eventId)).toMatchObject({ status: 'paid', event_type: 'recurring_payment' });
    expect(await eventRow(noCard.eventId)).toMatchObject({ event_type: 'failed_billing' });
    expect(await eventRow(otherGym.eventId)).toMatchObject({ status: 'scheduled', event_type: 'charge_created' });
    expect(await attemptCount(otherGym.eventId)).toBe(0);
    expect(await billingRunLogRows()).toBe(logBefore);

    const rep = await report(res.body.latest_run.id);
    const byEntity = Object.fromEntries(rep.body.rows.map((r: any) => [String(r.entity_id), r]));
    expect(byEntity[String(charged.eventId)]).toMatchObject({ process_status: 'processed', provider_status: 'SUCCEEDED' });
    expect(byEntity[String(charged.eventId)].internal_message).toBe('Charged 25.00 € to the stored card');
    expect(byEntity[String(noCard.eventId)]).toMatchObject({ process_status: 'failed', provider_status: null });

    const again = await run({ mode: 'debug', gym_id: gymA });
    expect(provider.calls).toHaveLength(1);
    const rep2 = await report(again.body.latest_run.id);
    expect(rep2.body.rows.map((r: any) => String(r.entity_id))).toEqual([String(noCard.eventId)]);
    expect(rep2.body.rows[0]).toMatchObject({ process_status: 'skipped' });
    expect(rep2.body.rows[0].internal_message).toMatch(/no stored card/);
  });
});
