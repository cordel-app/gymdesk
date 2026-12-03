// #3816 stage 3 — the status a Billing Event is shown with is its persisted
// `billing_events.status`, on the staff Billing Events list (and its filter),
// the event's details and the Members App's ledger and Past Payments; it is no
// longer re-derived from the event type and the latest attempt.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, ensureTestProductSet, request,
} from './helpers';

const stamp = Date.now();
const STAFF = `bss-staff-${stamp}`;
const MEMBER = `bss-member-${stamp}`;
const today = new Date().toISOString().slice(0, 10);
let gymId: string;
let otherGymId: string;
let memberId: number;

const asStaff = (path: string, gym = () => gymId) => {
  vi.mocked(verifyToken).mockResolvedValue({ sub: STAFF } as any);
  return request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym());
};
const asMember = (path: string) => {
  vi.mocked(verifyToken).mockResolvedValue({ sub: MEMBER } as any);
  return request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
};

async function event(type: string, opts: { scheduled?: boolean; billingDate?: string } = {}): Promise<number> {
  const psId = await ensureTestProductSet(gymId, memberId);
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, product_set_id, member_id, event_type, amount, source, billing_date, is_scheduled)
     VALUES (?, ?, ?, ?, '20.00', 'system', ?, ?)`,
    [gymId, psId, memberId, type, opts.billingDate ?? today, opts.scheduled ? 1 : 0]);
  return Number(insertId);
}

async function attempt(eventId: number, status: string, method = 'provider') {
  await db.query(
    `INSERT INTO payment_requests (gym_id, member_id, amount, currency, billing_event_id, status, provider, source, method)
     VALUES (?, ?, '20.00', 'EUR', ?, ?, 'monei', 'billing_run', ?)`, [gymId, memberId, eventId, status, method]);
}

const listRow = async (id: number) =>
  (await asStaff(`/payments/billing-events?member_id=${memberId}`)).body.items.find((r: any) => r.id === id);

beforeAll(async () => {
  gymId = await createTestGym('Shown status gym');
  otherGymId = await createTestGym('Shown status other gym');
  await createTestMembership(gymId, 'admin', STAFF);
  await createTestMembership(otherGymId, 'admin', STAFF);
  await createTestMembership(gymId, 'member', MEMBER);
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'Shown Status', `${MEMBER}@test.com`, MEMBER]);
  memberId = Number(insertId);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('the staff Billing Events list and details', () => {
  it('show a staff waiver as waived, not paid', async () => {
    const id = await event('failed_billing');
    await attempt(id, 'failed');
    await attempt(id, 'completed', 'waive');
    expect((await listRow(id)).status).toBe('waived');
    const detail = await asStaff(`/payments/billing-events/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.status).toBe('waived');
  });

  it('show a payment in progress on a scheduled obligation as pending', async () => {
    const id = await event('charge_created', { scheduled: true });
    await attempt(id, 'pending');
    expect((await listRow(id)).status).toBe('pending');
    expect((await asStaff(`/payments/billing-events/${id}`)).body.status).toBe('pending');
  });

  it('show the stored status, whatever the latest attempt says', async () => {
    const id = await event('payment_recorded');
    await attempt(id, 'completed');
    await db.query("UPDATE billing_events SET status = 'failed' WHERE id = ?", [id]);
    expect((await listRow(id)).status).toBe('failed');
    expect((await asStaff(`/payments/billing-events/${id}`)).body.status).toBe('failed');
  });

  it('filter on the stored status', async () => {
    const id = await event('charge_created', { scheduled: true });
    await attempt(id, 'pending');
    const pending = await asStaff(`/payments/billing-events?member_id=${memberId}&status=pending`);
    expect(pending.body.items.map((r: any) => r.id)).toContain(id);
    const scheduled = await asStaff(`/payments/billing-events?member_id=${memberId}&status=scheduled`);
    expect(scheduled.body.items.map((r: any) => r.id)).not.toContain(id);
  });

  it('do not show another gym’s event', async () => {
    const id = await event('charge_created', { scheduled: true });
    expect((await asStaff(`/payments/billing-events/${id}`, () => otherGymId)).status).toBe(404);
  });
});

describe('the Members App ledger', () => {
  it('reports the stored status', async () => {
    const waived = await event('failed_billing');
    await attempt(waived, 'completed', 'waive');
    const inProgress = await event('charge_created', { scheduled: true });
    await attempt(inProgress, 'pending');
    const res = await asMember('/me/billing-events');
    expect(res.status).toBe(200);
    const rows: any[] = Array.isArray(res.body) ? res.body : res.body.items;
    expect(rows.find((r) => r.id === waived)?.status).toBe('waived');
    expect(rows.find((r) => r.id === inProgress)?.status).toBe('pending');
  });

  it('lists an event due today in Past Payments once it is no longer scheduled', async () => {
    const stillScheduled = await event('charge_created', { scheduled: true });
    const attempted = await event('charge_created', { scheduled: true });
    await attempt(attempted, 'pending');
    const res = await asMember('/me/billing-events/past?limit=50');
    expect(res.status).toBe(200);
    const ids = res.body.items.map((r: any) => r.id);
    expect(ids).toContain(attempted);
    expect(ids).not.toContain(stillScheduled);
  });
});
