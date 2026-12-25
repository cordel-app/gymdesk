// #4761 — a failed payment of €0 is not an unresolved payment: the Member card's Payments tab
// (list, badge, chart) and Home (card, task, problem list, Access to review) leave it out, a
// failed payment with an amount is handled as before, and nothing stored changes.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, ensureTestProductSet, request } from './helpers';

let gymId: string;
let zeroMember: number;   // only €0 events
let mixedMember: number;  // a €0 failure and a €20 one
let zeroFailed: number;
let zeroVerification: number;
let zeroOverdue: number;
let zeroPending: number;
let mixedZeroFailed: number;
let mixedFailed: number;

const get = (path: string) => request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

async function member(name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `zero-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`]);
  return Number(insertId);
}

async function event(
  memberId: number, amount: string, attempt: 'failed' | 'pending' | null,
  opts: { type?: string; overdue?: boolean } = {},
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, payer_member_id, product_set_id, event_type, source, amount, billing_date, overdue_at)
     VALUES (?, ?, ?, ?, ?, 'system', ?, '2026-01-15', ${opts.overdue ? 'UTC_TIMESTAMP()' : 'NULL'})`,
    [gymId, memberId, memberId, await ensureTestProductSet(gymId, memberId), opts.type ?? 'recurring_payment', amount]);
  if (attempt) {
    await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, billing_event_id, amount, status, source)
       VALUES (?, ?, ?, ?, ?, 'billing_run')`,
      [gymId, memberId, insertId, amount, attempt]);
  }
  return Number(insertId);
}

const stored = async () => (await db.query<any>(
  'SELECT id, status, amount FROM billing_events WHERE gym_id = ? ORDER BY id', [gymId])).rows;

let before: any[];

beforeAll(async () => {
  gymId = await createTestGym('Zero amount failed payments');
  await createTestMembership(gymId, 'admin');
  zeroMember = await member('Zero Member');
  mixedMember = await member('Mixed Member');
  zeroFailed = await event(zeroMember, '0.00', 'failed');
  zeroVerification = await event(zeroMember, '0.00', 'failed', { type: 'card_verification' });
  zeroOverdue = await event(zeroMember, '0.00', null, { type: 'charge_created', overdue: true });
  zeroPending = await event(zeroMember, '0.00', 'pending', { type: 'card_verification' });
  mixedZeroFailed = await event(mixedMember, '0.00', 'failed');
  mixedFailed = await event(mixedMember, '20.00', 'failed');
  before = await stored();
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('a failed €0 payment is not unresolved (#4761)', () => {
  it('seeds the persisted statuses the rule reads', () => {
    const status = new Map(before.map((r) => [Number(r.id), r.status]));
    expect([zeroFailed, zeroVerification, mixedZeroFailed, mixedFailed].map((id) => status.get(id)))
      .toEqual(['failed', 'failed', 'failed', 'failed']);
    expect(status.get(zeroOverdue)).toBe('overdue');
    expect(status.get(zeroPending)).toBe('pending');
  });

  it('Members > Payments: the row is listed as failed but not as unresolved', async () => {
    const rowsOf = async (id: number) => {
      const res = await get(`/payments/billing-events?payer_member_id=${id}&limit=200`);
      expect(res.status).toBe(200);
      return new Map<number, any>(res.body.items.map((r: any) => [Number(r.id), r]));
    };
    const zero = await rowsOf(zeroMember);
    expect(zero.get(zeroFailed)).toMatchObject({ status: 'failed', is_unresolved: false });
    expect(zero.get(zeroVerification)).toMatchObject({ status: 'failed', is_unresolved: false });
    // Other statuses keep their behaviour at €0.
    expect(zero.get(zeroOverdue)).toMatchObject({ status: 'overdue', is_unresolved: true });
    expect(zero.get(zeroPending)).toMatchObject({ status: 'pending', is_unresolved: true });
    const mixed = await rowsOf(mixedMember);
    expect(mixed.get(mixedZeroFailed)).toMatchObject({ status: 'failed', is_unresolved: false });
    expect(mixed.get(mixedFailed)).toMatchObject({ status: 'failed', is_unresolved: true });
  });

  it("Members > Payments: the tab's badge and the chart's mark leave it out", async () => {
    expect((await get(`/members/${zeroMember}/tab-counts`)).body.payments ?? 0).toBe(0);
    expect((await get(`/members/${mixedMember}/tab-counts`)).body.payments).toBe(1);
    expect((await get('/payments/billing-events/attention')).body.count).toBe(1);
    const chart = await get(`/payments/members/${mixedMember}/timeline`);
    expect(chart.status).toBe(200);
    const alerts = new Map(chart.body.points.map((p: any) => [Number(p.billing_event_id), p.alert]));
    expect(alerts.get(mixedZeroFailed)).toBeNull();
    expect(alerts.get(mixedFailed)).toBe('failed');
  });

  it('Home: the card, the task and the problem list count only the failure with an amount', async () => {
    const { status, body } = await get('/dashboard/home');
    expect(status).toBe(200);
    expect(body.cards.outstanding_payments).toMatchObject({ count: 1, amount: 20 });
    expect(body.tasks.find((t: any) => t.key === 'payments_with_issues')?.count).toBe(1);
    expect(body.problem_billing_events.events.map((e: any) => e.billing_event_id).sort((a: number, b: number) => a - b))
      .toEqual([zeroOverdue, mixedFailed]);
    expect(body.problem_billing_events.count).toBe(2);
  });

  it('Payment Status: only the failure with an amount puts a Member in Access to review', async () => {
    const onlyZero = await member('Only Zero Failure');
    await event(onlyZero, '0.00', 'failed');
    const { body } = await get('/members');
    const paymentStatus = new Map(body.map((m: any) => [Number(m.id), m.payment_status]));
    expect(paymentStatus.get(onlyZero)).toBeNull();
    expect(paymentStatus.get(mixedMember)).toBe('failed');
    const review = (await get('/dashboard/home')).body.tasks.find((t: any) => t.key === 'access_to_review');
    const names = review.samples.map((s: any) => s.name);
    expect(names).toContain('Mixed Member');
    expect(names).not.toContain('Only Zero Failure');
  });

  it('changes no stored status or amount', async () => {
    const ids = new Set(before.map((r) => Number(r.id)));
    expect((await stored()).filter((r: any) => ids.has(Number(r.id)))).toEqual(before);
  });
});
