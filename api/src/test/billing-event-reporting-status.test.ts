// #3816 stage 4 — the reporting readers read a Billing Event's persisted
// `billing_events.status`: the failed-payments badge (`/payments/billing-events/attention`),
// the Payments dashboard's cards, and Home's outstanding payments and pending-payment
// members. None re-derives the status from the event type and the latest attempt.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, ensureTestProductSet, request,
} from './helpers';

const stamp = Date.now();
const STAFF = `brs-staff-${stamp}`;
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
let gymId: string;
let otherGymId: string;

const asStaff = (path: string, gym = () => gymId) => {
  vi.mocked(verifyToken).mockResolvedValue({ sub: STAFF } as any);
  return request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym());
};

async function member(name: string): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, name, `${name}-${stamp}@test.com`]);
  return Number(insertId);
}

async function event(memberId: number, type: string, opts: { scheduled?: boolean; billingDate?: string; amount?: string } = {}): Promise<number> {
  const psId = await ensureTestProductSet(gymId, memberId);
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, product_set_id, member_id, event_type, amount, source, billing_date)
     VALUES (?, ?, ?, ?, ?, 'system', ?)`,
    [gymId, psId, memberId, opts.scheduled ? 'charge_created' : type, opts.amount ?? '20.00', opts.billingDate ?? today]);
  return Number(insertId);
}

async function attempt(memberId: number, eventId: number, status: string, method = 'provider', source = 'billing_run') {
  await db.query(
    `INSERT INTO payment_requests (gym_id, member_id, amount, currency, billing_event_id, status, provider, source, method)
     VALUES (?, ?, '20.00', 'EUR', ?, ?, 'monei', ?, ?)`, [gymId, memberId, eventId, status, source, method]);
}

/** Writes a stored status by hand: the readers must report it whatever the latest attempt says. */
const storeStatus = (eventId: number, status: string) =>
  db.query('UPDATE billing_events SET status = ? WHERE id = ?', [status, eventId]);

let failedId: number;
let waivedId: number;
let storedWaivedId: number;
let dueScheduledId: number;
let rejectedMemberId: number;
let dueMemberId: number;

beforeAll(async () => {
  gymId = await createTestGym('Reporting status gym');
  otherGymId = await createTestGym('Reporting status other gym');
  await createTestMembership(gymId, 'admin', STAFF);
  await createTestMembership(otherGymId, 'admin', STAFF);

  rejectedMemberId = await member('Rejected Rita');
  // A rejected run attempt: unscheduled and `failed`.
  failedId = await event(rejectedMemberId, 'failed_billing', { billingDate: daysAgo(3) });
  await attempt(rejectedMemberId, failedId, 'failed');
  // A staff waiver after a rejection: `waived`, not `paid` and no longer `failed`.
  waivedId = await event(rejectedMemberId, 'failed_billing', { billingDate: daysAgo(3) });
  await attempt(rejectedMemberId, waivedId, 'failed');
  await attempt(rejectedMemberId, waivedId, 'completed', 'waive');
  // A stored status that disagrees with the latest attempt: the stored one is what is read.
  storedWaivedId = await event(rejectedMemberId, 'failed_billing', { billingDate: daysAgo(3) });
  await attempt(rejectedMemberId, storedWaivedId, 'failed');

  dueMemberId = await member('Due Dario');
  // A still-scheduled obligation due in the past whose earlier attempt expired: `scheduled`, due.
  dueScheduledId = await event(dueMemberId, 'charge_created', { scheduled: true, billingDate: daysAgo(2) });
  // #3816 stage 6: the member's own Pay now link expired; a run attempt would take it off its schedule.
  await attempt(dueMemberId, dueScheduledId, 'expired', 'provider', 'customer');
  // Last: the test fixture re-syncs every drifted row after a later hand-written write.
  await storeStatus(storedWaivedId, 'waived');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('the failed-payments badge', () => {
  it('counts the persisted failed events only, the rows the list shows for status=failed', async () => {
    const res = await asStaff('/payments/billing-events/attention');
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(1);

    const list = await asStaff('/payments/billing-events?status=failed');
    expect(list.body.items.map((r: any) => r.id)).toEqual([failedId]);
  });

  it('is the gym’s own', async () => {
    expect((await asStaff('/payments/billing-events/attention', () => otherGymId)).body.count).toBe(0);
  });
});

describe('the Payments dashboard', () => {
  it('counts last month’s rows by their persisted status: a waiver is not a successful payment', async () => {
    const firstOfMonth = `${today.slice(0, 7)}-01`;
    const lastMonth = new Date(`${firstOfMonth}T00:00:00Z`);
    lastMonth.setUTCDate(10);
    lastMonth.setUTCMonth(lastMonth.getUTCMonth() - 1);
    const at = lastMonth.toISOString().slice(0, 19).replace('T', ' ');
    // Naming `status` keeps the hand-stored `waived` from being re-synced by the test fixture.
    await db.query('UPDATE billing_events SET created_at = ?, status = status WHERE id IN (?, ?, ?)',
      [at, failedId, waivedId, storedWaivedId]);

    const res = await asStaff('/payments/dashboard/summary');
    expect(res.status).toBe(200);
    expect(res.body.failed_last_month).toBe(1);
    expect(res.body.successful_last_month).toBe(0);
    expect(res.body.total_last_month).toBe(3);
  });
});

describe('Home', () => {
  it('reads outstanding payments and pending-payment members from the persisted status', async () => {
    const res = await asStaff('/dashboard/home');
    expect(res.status).toBe(200);
    expect(res.body.cards.outstanding_payments).toMatchObject({ count: 1, amount: 20 });

    const members = res.body.pending_payment_members.members;
    const rita = members.find((m: any) => m.member_id === rejectedMemberId);
    expect(rita.events.map((e: any) => [e.billing_event_id, e.status])).toEqual([[failedId, 'failed']]);
    const dario = members.find((m: any) => m.member_id === dueMemberId);
    expect(dario.events.map((e: any) => [e.billing_event_id, e.status])).toEqual([[dueScheduledId, 'overdue']]);
  });
});
