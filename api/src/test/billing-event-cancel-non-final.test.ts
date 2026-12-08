// #4099: every Billing Event that is not in a final status can be cancelled —
// a scheduled obligation, a failed charge and an Overdue obligation, beside the
// pending one #2480 already allowed — and a final one cannot. Cancelling stops
// further collection (the billing run and Retry skip it), keeps the earlier
// attempts, and never marks the amount as paid or waived.
// Integration; the payment provider is a stub so the run can be driven.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const provider = vi.hoisted(() => ({ calls: [] as Array<{ orderId: string; amount: number }> }));
vi.mock('../payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../payments')>()),
  getPaymentProvider: () => ({
    executeRecurring: async (p: { orderId: string; amount: number }) => {
      provider.calls.push(p);
      return { success: true, providerRef: 'ref', providerStatus: 'SUCCEEDED' };
    },
  }),
}));

import { executeDueScheduledEvents } from '../api/scheduled-event-execution';
import { replaceFutureScheduledEvents } from '../api/product-set-configuration';

let gymId: string;
const TODAY = new Date().toISOString().slice(0, 10);
const offset = (days: number) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };

async function member() {
  const m = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Cancel Non Final', `bcnf-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`]);
  await db.query(
    `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', 'tok', 'seq')`,
    [gymId, m.insertId]);
  const s = await db.query(
    `INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, 'active', ?)`,
    [gymId, m.insertId, offset(-30)]);
  return { memberId: Number(m.insertId), setId: Number(s.insertId) };
}

async function obligation(opts: { date?: string; type?: string; overdue?: boolean } = {}) {
  const { memberId, setId } = await member();
  const e = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, billing_date, overdue_at)
     VALUES (?, ?, ?, 'system', '25.00', ?, ?, ?)`,
    [gymId, memberId, opts.type ?? 'charge_created', setId, opts.date ?? TODAY, opts.overdue ? new Date() : null]);
  return { memberId, setId, eventId: Number(e.insertId) };
}

async function attempt(eventId: number, memberId: number, status: string, method = 'provider', source = 'billing_run') {
  await db.query(
    `INSERT INTO payment_requests
       (gym_id, member_id, amount, currency, billing_event_id, status, provider, source, attempt, method, created_at)
     VALUES (?, ?, '25.00', 'EUR', ?, ?, 'monei', ?, 1, ?, UTC_TIMESTAMP())`,
    [gymId, memberId, eventId, status, source, method]);
}

const cancel = (id: number) => request.post(`/payments/billing-events/${id}/cancel`)
  .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send({});
const detail = async (id: number) => (await request.get(`/payments/billing-events/${id}`)
  .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)).body;

beforeAll(async () => {
  gymId = await createTestGym('BE cancel non-final');
  await createTestMembership(gymId, 'admin');
});
afterEach(() => { provider.calls = []; });
afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('a non-final Billing Event can be cancelled', () => {
  it('a due scheduled obligation is cancelled and the billing run no longer charges it', async () => {
    const { eventId, memberId } = await obligation();
    const before = await detail(eventId);
    expect(before).toMatchObject({ status: 'scheduled', can_cancel: true });

    const res = await cancel(eventId);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ previous_status: 'scheduled', new_status: 'cancelled' });

    await executeDueScheduledEvents({ today: TODAY, gymId });
    expect(provider.calls).toEqual([]);
    const after = await detail(eventId);
    expect(after).toMatchObject({ status: 'cancelled', can_cancel: false, can_retry: false });
    const row = (await request.get(`/payments/billing-events?member_id=${memberId}`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)).body.items.find((r: any) => r.id === eventId);
    expect(row).toMatchObject({ status: 'cancelled', can_cancel: false, can_pay_now: false });
    const { rows } = await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM payment_requests WHERE billing_event_id = ?', [eventId]);
    expect(Number(rows[0].n)).toBe(0);
  });

  it('an Overdue obligation is cancelled', async () => {
    const { eventId } = await obligation({ date: offset(-1), overdue: true });
    expect(await detail(eventId)).toMatchObject({ status: 'overdue', can_cancel: true });
    const res = await cancel(eventId);
    expect(res.status).toBe(200);
    expect(res.body.previous_status).toBe('overdue');
    expect((await detail(eventId)).status).toBe('cancelled');
  });

  it('a failed charge is cancelled, keeping its failed attempt and marking nothing paid', async () => {
    const { eventId, memberId } = await obligation({ date: offset(-2), type: 'failed_billing' });
    await attempt(eventId, memberId, 'failed');
    expect(await detail(eventId)).toMatchObject({ status: 'failed', can_cancel: true, can_retry: true });

    const res = await cancel(eventId);
    expect(res.status).toBe(200);
    expect(res.body.previous_status).toBe('failed');

    const { rows } = await db.query<{ status: string; method: string }>(
      'SELECT status, method FROM payment_requests WHERE billing_event_id = ?', [eventId]);
    expect(rows).toEqual([{ status: 'failed', method: 'provider' }]);
    const d = await detail(eventId);
    expect(d).toMatchObject({ status: 'cancelled', can_retry: false, can_waive: false, can_pay_cash: false, can_issue_receipt: false });
    const retry = await request.post(`/payments/billing-events/${eventId}/retry`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send({});
    expect(retry.status).toBeGreaterThanOrEqual(400);
    expect(provider.calls).toEqual([]);
  });

  it('a cancelled future obligation is kept when the version is replaced', async () => {
    const { eventId, setId } = await obligation({ date: offset(10) });
    expect((await cancel(eventId)).status).toBe(200);
    await db.transaction((tx) => replaceFutureScheduledEvents(tx, { gymId, previousProductSetId: setId, today: TODAY }));
    const { rows } = await db.query<{ status: string }>('SELECT status FROM billing_events WHERE id = ?', [eventId]);
    expect(rows[0]?.status).toBe('cancelled');
  });
});

describe('a final Billing Event cannot be cancelled', () => {
  it('a paid event is refused by the API and offers no Cancel', async () => {
    const { eventId, memberId } = await obligation({ date: offset(-3), type: 'recurring_payment' });
    await attempt(eventId, memberId, 'completed');
    expect(await detail(eventId)).toMatchObject({ status: 'paid', can_cancel: false });
    const res = await cancel(eventId);
    expect(res.status).toBe(409);
    expect((await detail(eventId)).status).toBe('paid');
  });

  it('a waived event is refused', async () => {
    const { eventId, memberId } = await obligation({ date: offset(-3), type: 'waived_billing' });
    await attempt(eventId, memberId, 'completed', 'waive', 'manual');
    expect(await detail(eventId)).toMatchObject({ status: 'waived', can_cancel: false });
    expect((await cancel(eventId)).status).toBe(409);
  });

  it('an already cancelled event is refused', async () => {
    const { eventId } = await obligation();
    expect((await cancel(eventId)).status).toBe(200);
    expect((await cancel(eventId)).status).toBe(409);
  });
});
