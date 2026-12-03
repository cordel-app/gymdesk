// #3816 stage 5 — the readers that decide what may be done to a Billing Event read
// its persisted `billing_events.status`, never a status re-derived from the event
// type and the latest attempt: the payment actions offered on the list and the
// Details view, the guard of the staff settlement routes and the previous status
// they report, Cancel, and the Member's Payment Status.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, ensureTestProductSet, request,
} from './helpers';

const stamp = Date.now();
const STAFF = `bas-staff-${stamp}`;
const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
let gymId: string;

const asStaff = () => {
  vi.mocked(verifyToken).mockResolvedValue({ sub: STAFF } as any);
  return {
    get: (path: string) => request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId),
    post: (path: string) => request.post(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId),
  };
};

async function member(name: string): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, name, `${name}-${stamp}@test.com`]);
  return Number(insertId);
}

async function event(memberId: number, type: string, opts: { scheduled?: boolean; overdue?: boolean } = {}): Promise<number> {
  const psId = await ensureTestProductSet(gymId, memberId);
  const { insertId } = await db.query(
    `INSERT INTO billing_events
       (gym_id, product_set_id, member_id, event_type, amount, source, billing_date, is_scheduled, overdue_at)
     VALUES (?, ?, ?, ?, '20.00', 'system', ?, ?, ?)`,
    [gymId, psId, memberId, type, daysAgo(3), opts.scheduled ? 1 : 0, opts.overdue ? new Date() : null]);
  return Number(insertId);
}

async function attempt(memberId: number, eventId: number, status: string) {
  await db.query(
    `INSERT INTO payment_requests (gym_id, member_id, amount, currency, billing_event_id, status, provider, source, method)
     VALUES (?, ?, '20.00', 'EUR', ?, ?, 'monei', 'billing_run', 'provider')`, [gymId, memberId, eventId, status]);
}

/** Writes a stored status by hand: the readers must act on it whatever the latest attempt says. */
const storeStatus = (eventId: number, status: string) =>
  db.query('UPDATE billing_events SET status = ? WHERE id = ?', [status, eventId]);

let overdueId: number;
let storedWaivedId: number;
let storedWaivedMemberId: number;
let storedPendingId: number;

beforeAll(async () => {
  gymId = await createTestGym('Action status gym');
  await createTestMembership(gymId, 'admin', STAFF);

  // A due obligation the run marked Overdue: never attempted (the payer does not pay automatically).
  const olga = await member('Overdue Olga');
  overdueId = await event(olga, 'charge_created', { scheduled: true, overdue: true });

  // A rejected charge whose stored status says it was waived: nothing is owed and nothing is offered.
  storedWaivedMemberId = await member('Waived Wanda');
  storedWaivedId = await event(storedWaivedMemberId, 'failed_billing');
  await attempt(storedWaivedMemberId, storedWaivedId, 'failed');

  // A rejected charge whose stored status says an attempt is in progress: Cancel is the stored status's.
  const pia = await member('Pending Pia');
  storedPendingId = await event(pia, 'failed_billing');
  await attempt(pia, storedPendingId, 'failed');

  // Last: the test fixture re-syncs drifted rows after a later hand-written write.
  await storeStatus(storedWaivedId, 'waived');
  await storeStatus(storedPendingId, 'pending');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const rowOf = async (id: number) => {
  const res = await asStaff().get('/payments/billing-events?limit=200');
  expect(res.status).toBe(200);
  return res.body.items.find((r: any) => r.id === id);
};

describe('the payment actions offered', () => {
  it('offer a due Overdue obligation the actions of a failed one, on the list and in the Details view alike', async () => {
    const row = await rowOf(overdueId);
    expect(row.status).toBe('overdue');
    expect(row.can_pay_cash).toBe(true);
    expect(row.can_waive).toBe(true);

    const detail = await asStaff().get(`/payments/billing-events/${overdueId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.can_pay_cash).toBe(true);
    expect(detail.body.can_waive).toBe(true);
  });

  it('offer nothing on an event whose stored status is waived, whatever its latest attempt says', async () => {
    const row = await rowOf(storedWaivedId);
    expect(row.status).toBe('waived');
    expect(row.can_retry).toBe(false);
    expect(row.can_pay_cash).toBe(false);
    expect(row.can_waive).toBe(false);

    const detail = await asStaff().get(`/payments/billing-events/${storedWaivedId}`);
    expect(detail.body.can_pay_cash).toBe(false);
  });
});

describe('the staff settlement routes', () => {
  it('refuse a manual payment on an event whose stored status is not actionable', async () => {
    const res = await asStaff().post(`/payments/billing-events/${storedWaivedId}/manual-payment`).send({ method: 'cash' });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain("'waived'");
  });

  it('settle a due Overdue obligation and report its stored status as the previous one', async () => {
    const res = await asStaff().post(`/payments/billing-events/${overdueId}/manual-payment`).send({ method: 'cash' });
    expect(res.status).toBe(201);
    expect(res.body.previous_status).toBe('overdue');
    const { rows } = await db.query<{ status: string }>('SELECT status FROM billing_events WHERE id = ?', [overdueId]);
    expect(rows[0].status).toBe('paid');
  });
});

describe('Cancel', () => {
  it('is offered and allowed by the stored pending status', async () => {
    const row = await rowOf(storedPendingId);
    expect(row.can_cancel).toBe(true);
    const res = await asStaff().post(`/payments/billing-events/${storedPendingId}/cancel`).send({});
    expect(res.status).toBe(200);
  });
});

describe('the Member Payment Status', () => {
  it('does not count an event whose stored status is waived as owed', async () => {
    const res = await asStaff().get(`/members/${storedWaivedMemberId}`);
    expect(res.status).toBe(200);
    expect(res.body.payment_status).toBeNull();
  });
});
