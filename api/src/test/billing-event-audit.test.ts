import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

// #3571 stage 1: every Payment Transaction of a Billing Event and every change
// of its outcome leaves one audit entry, written in the transaction of the
// change; reprocessing the same result writes nothing.

const provider = vi.hoisted(() => ({
  next: { success: true, providerRef: 'ref', providerStatus: 'SUCCEEDED' } as any,
}));
vi.mock('../payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../payments')>()),
  getPaymentProvider: () => ({ executeRecurring: async () => provider.next }),
}));

import { executeDueScheduledEvents } from '../api/scheduled-event-execution';
import { settlePaymentRequest } from '../api/payment-settlement';
import { recordPaymentAttempt } from '../api/payment-attempt';

const log = { info: () => {}, warn: () => {}, error: () => {} } as any;
let gymId: string;
const TODAY = new Date().toISOString().slice(0, 10);
const YESTERDAY = (() => { const d = new Date(); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();

async function scheduledEvent(amount = 25) {
  const m = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Audit M', `bea-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`]);
  const s = await db.query(
    `INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, 'active', ?)`,
    [gymId, m.insertId, YESTERDAY]);
  await db.query(
    `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', 'tok-secret', 'seq-secret')`,
    [gymId, m.insertId]);
  const e = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, billing_date, is_scheduled)
     VALUES (?, ?, 'charge_created', 'system', ?, ?, ?, 1)`,
    [gymId, m.insertId, amount, s.insertId, TODAY]);
  return { memberId: Number(m.insertId), eventId: Number(e.insertId), setId: Number(s.insertId) };
}

async function auditRows(eventId: number) {
  const { rows } = await db.query<any>(
    `SELECT action, actor_name, source, previous_values, new_values FROM audit_logs
      WHERE gym_id = ? AND entity_type = 'billing_event' AND entity_id = ?
        AND action IN ('payment_attempt_created', 'payment_outcome_changed', 'refund_created', 'refund_outcome_changed')
      ORDER BY id`, [gymId, String(eventId)]);
  return rows.map((r: any) => ({
    ...r,
    previous_values: typeof r.previous_values === 'string' ? JSON.parse(r.previous_values) : r.previous_values,
    new_values: typeof r.new_values === 'string' ? JSON.parse(r.new_values) : r.new_values,
  }));
}

beforeAll(async () => {
  gymId = await createTestGym('Billing event audit gym');
  await createTestMembership(gymId, 'admin');
});
afterEach(() => { provider.next = { success: true, providerRef: 'ref', providerStatus: 'SUCCEEDED' }; });
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('nightly run (#3571)', () => {
  it('audits the attempt and its outcome as the System billing run, with the three statuses kept apart', async () => {
    const { eventId, setId, memberId } = await scheduledEvent(25);
    await executeDueScheduledEvents({ today: TODAY });
    const rows = await auditRows(eventId);
    expect(rows.map((r) => r.action)).toEqual(['payment_attempt_created', 'payment_outcome_changed']);
    const [created, outcome] = rows;
    expect(created).toMatchObject({ actor_name: 'System', source: 'system' });
    expect(created.new_values).toMatchObject({
      billing_event_id: eventId, product_set_id: setId, member_id: memberId, attempt: 1,
      amount: 25, currency: 'EUR', method: 'provider', provider: 'monei', payment_status: 'pending',
      provider_status: null, normalized_payment_status: null, system_source: 'billing_run',
    });
    expect(outcome.previous_values).toMatchObject({ payment_status: 'pending', provider_status: null, normalized_payment_status: null });
    expect(outcome.new_values).toMatchObject({
      payment_request_id: created.new_values.payment_request_id,
      payment_status: 'completed', provider_status: 'SUCCEEDED', billing_event_status: 'paid',
    });
    // Nothing sensitive is part of an entry.
    const text = JSON.stringify(rows);
    expect(text).not.toContain('tok-secret');
    expect(text).not.toContain('seq-secret');
    expect(text).not.toMatch(/provider_order/);
  });

  it('every retry is its own entry naming its own transaction and the attempt before it', async () => {
    provider.next = { success: false, providerRef: 'r1', providerStatus: 'FAILED', errorCode: 'E' };
    const { eventId } = await scheduledEvent();
    await executeDueScheduledEvents({ today: TODAY });
    await executeDueScheduledEvents({ today: TODAY }); // same day: no attempt, no entry
    await db.query('UPDATE payment_requests SET created_at = DATE_SUB(created_at, INTERVAL 1 DAY) WHERE billing_event_id = ?', [eventId]);
    await executeDueScheduledEvents({ today: TODAY });

    const created = (await auditRows(eventId)).filter((r) => r.action === 'payment_attempt_created');
    expect(created).toHaveLength(2);
    const [first, second] = created.map((r) => r.new_values);
    expect(first.payment_request_id).not.toBe(second.payment_request_id);
    expect(second).toMatchObject({ attempt: 2, prior_attempt_id: first.payment_request_id });
    const outcomes = (await auditRows(eventId)).filter((r) => r.action === 'payment_outcome_changed');
    expect(outcomes).toHaveLength(2);
    expect(outcomes[1].new_values).toMatchObject({ payment_status: 'failed', billing_event_status: 'failed' });
  });
});

describe('provider webhook (#3571)', () => {
  async function pendingAttempt() {
    const { eventId, memberId } = await scheduledEvent(30);
    const orderId = `ord-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const pr = await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, billing_event_id, amount, status, source, method, provider_order)
       VALUES (?, ?, ?, 30, 'pending', 'admin', 'provider', ?)`,
      [gymId, memberId, eventId, orderId]);
    await recordPaymentAttempt(db, Number(pr.insertId));
    return { eventId, orderId, requestId: Number(pr.insertId) };
  }
  const payload = (orderId: string, status: 'completed' | 'failed', providerStatus: string | null) => ({
    orderId, status, providerRef: 'pay_1', paymentToken: null, sequenceId: null,
    cardLast4: null, cardBrand: null, providerStatus,
  }) as any;

  it('a delivery is audited once; the same delivery again writes no second entry', async () => {
    const { eventId, orderId } = await pendingAttempt();
    await settlePaymentRequest(payload(orderId, 'failed', 'FAILED'), { via: 'webhook', log });
    await settlePaymentRequest(payload(orderId, 'failed', 'FAILED'), { via: 'webhook', log });
    const outcomes = (await auditRows(eventId)).filter((r) => r.action === 'payment_outcome_changed');
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ actor_name: 'System', source: 'system' });
    expect(outcomes[0].new_values).toMatchObject({ payment_status: 'failed', provider_status: 'FAILED', system_source: 'webhook' });
  });

  it('a payment status left null by the provider stays null in the entry', async () => {
    const { eventId, orderId } = await pendingAttempt();
    await settlePaymentRequest(payload(orderId, 'failed', null), { via: 'webhook', log });
    const [outcome] = (await auditRows(eventId)).filter((r) => r.action === 'payment_outcome_changed');
    expect(outcome.new_values.provider_status).toBeNull();
    expect(outcome.new_values.normalized_payment_status).toBeNull();
    expect(outcome.new_values.payment_status).toBe('failed');
  });

  it('a rolled-back settlement leaves no audit entry behind', async () => {
    const { eventId, requestId } = await pendingAttempt();
    const { billingAuditState, recordPaymentOutcomeAudit } = await import('../api/billing-event-audit');
    await db.transaction(async (tx) => {
      const before = await billingAuditState(tx, requestId);
      await tx.query("UPDATE payment_requests SET status = 'failed' WHERE id = ?", [requestId]);
      await recordPaymentOutcomeAudit(tx, requestId, before, 'webhook');
      throw new Error('rollback');
    }).catch(() => {});
    expect((await auditRows(eventId)).filter((r) => r.action === 'payment_outcome_changed')).toHaveLength(0);
  });
});

describe('staff action (#3571)', () => {
  it('a staff Pay now in cash is audited with the staff actor, not System', async () => {
    const { eventId } = await scheduledEvent(40);
    const res = await request.post(`/payments/billing-events/${eventId}/pay-now`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send({ method: 'cash' });
    expect(res.status).toBe(201);
    const [created] = (await auditRows(eventId)).filter((r) => r.action === 'payment_attempt_created');
    expect(created.source).toBe('admin');
    expect(created.actor_name).not.toBe('System');
    expect(created.new_values).toMatchObject({ method: 'cash', amount: 40, system_source: null, billing_event_id: eventId });
  });
});

// ── #3571 stage 2: the Billing Event's own lifecycle ─────────────────────────

async function eventRows(eventId: number) {
  const { rows } = await db.query<any>(
    `SELECT action, actor_name, source, previous_values, new_values FROM audit_logs
      WHERE gym_id = ? AND entity_type = 'billing_event' AND entity_id = ?
        AND action IN ('billing_event_created', 'billing_event_status_changed')
      ORDER BY id`, [gymId, String(eventId)]);
  return rows.map((r: any) => ({
    ...r,
    previous_values: typeof r.previous_values === 'string' ? JSON.parse(r.previous_values) : r.previous_values,
    new_values: typeof r.new_values === 'string' ? JSON.parse(r.new_values) : r.new_values,
  }));
}

describe('Billing Event lifecycle (#3571 stage 2)', () => {
  it('a staff-appended Billing Event is audited as created by the staff member, in its transaction', async () => {
    const { memberId, setId } = await scheduledEvent();
    const res = await request.post('/billing-events')
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({ member_id: memberId, event_type: 'adjustment', amount: 5, notes: 'goodwill' });
    expect(res.status).toBe(201);
    const [created] = await eventRows(Number(res.body.id));
    expect(created.action).toBe('billing_event_created');
    expect(created.source).toBe('admin');
    expect(created.actor_name).not.toBe('System');
    expect(created.previous_values).toBeNull();
    expect(created.new_values).toMatchObject({
      billing_event_id: Number(res.body.id), product_set_id: setId, member_id: memberId,
      event_type: 'adjustment', amount: 5, currency: 'EUR', system_source: null,
    });
  });

  it('the nightly run records the event leaving Scheduled when it takes an attempt', async () => {
    const { eventId } = await scheduledEvent(12);
    await executeDueScheduledEvents({ today: TODAY });
    const changes = await eventRows(eventId);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ action: 'billing_event_status_changed', actor_name: 'System', source: 'system' });
    expect(changes[0].previous_values).toMatchObject({ billing_event_status: 'scheduled', is_scheduled: true });
    expect(changes[0].new_values).toMatchObject({
      billing_event_status: 'pending', is_scheduled: false, reason: 'attempt_started', system_source: 'billing_run',
    });
  });

  it('an Overdue mark is audited once; the next run marks nothing new and writes nothing', async () => {
    const { eventId, memberId } = await scheduledEvent(18);
    await db.query("UPDATE members SET default_payment_method = 'cash' WHERE id = ?", [memberId]);
    await executeDueScheduledEvents({ today: TODAY });
    await executeDueScheduledEvents({ today: TODAY });
    const changes = await eventRows(eventId);
    expect(changes).toHaveLength(1);
    expect(changes[0].previous_values).toMatchObject({ billing_event_status: 'scheduled', overdue: false });
    expect(changes[0].new_values).toMatchObject({ billing_event_status: 'overdue', overdue: true, reason: 'overdue_marked' });
    // Marking is not an attempt: no payment entry.
    expect(await auditRows(eventId)).toHaveLength(0);
  });

  it('a staff cancellation records the status change and the attempt it expired, with the staff actor', async () => {
    const { eventId, memberId } = await scheduledEvent(22);
    await db.query('UPDATE billing_events SET is_scheduled = 0 WHERE id = ?', [eventId]);
    const pr = await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, billing_event_id, amount, status, source, method, provider_order, page_token)
       VALUES (?, ?, ?, 22, 'pending', 'admin', 'provider', ?, 'tok-page')`,
      [gymId, memberId, eventId, `ord-c-${Date.now()}`]);
    const res = await request.post(`/payments/billing-events/${eventId}/cancel`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send({});
    expect(res.status).toBe(200);
    const [change] = await eventRows(eventId);
    expect(change).toMatchObject({ action: 'billing_event_status_changed', source: 'admin' });
    expect(change.previous_values).toMatchObject({ billing_event_status: 'pending' });
    expect(change.new_values).toMatchObject({ billing_event_status: 'cancelled', reason: 'cancelled', system_source: null });
    const [outcome] = (await auditRows(eventId)).filter((r) => r.action === 'payment_outcome_changed');
    expect(outcome.new_values).toMatchObject({ payment_request_id: Number(pr.insertId), payment_status: 'expired' });
    // Cancelling again is refused and records nothing more.
    await request.post(`/payments/billing-events/${eventId}/cancel`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send({});
    expect(await eventRows(eventId)).toHaveLength(1);
  });

  it('the cleanup write-off of an unopened request is audited as the System cleanup, once', async () => {
    const SECRET = 'test-bea-cleanup';
    const prev = process.env.BILLING_INTERNAL_SECRET;
    process.env.BILLING_INTERNAL_SECRET = SECRET;
    try {
      const { eventId, memberId } = await scheduledEvent(9);
      await db.query('UPDATE billing_events SET is_scheduled = 0 WHERE id = ?', [eventId]);
      const pr = await db.query(
        `INSERT INTO payment_requests (gym_id, member_id, billing_event_id, amount, status, source, method,
                                       provider_order, page_token, page_token_expires)
         VALUES (?, ?, ?, 9, 'pending', 'admin', 'provider', ?, 'tok-old', DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 HOUR))`,
        [gymId, memberId, eventId, `ord-w-${Date.now()}`]);
      for (let i = 0; i < 2; i += 1) {
        const res = await request.post('/billing/cleanup').set('x-internal-secret', SECRET);
        expect(res.status).toBe(200);
      }
      const outcomes = (await auditRows(eventId)).filter((r) => r.action === 'payment_outcome_changed');
      expect(outcomes).toHaveLength(1);
      expect(outcomes[0]).toMatchObject({ actor_name: 'System', source: 'system' });
      expect(outcomes[0].new_values).toMatchObject({
        payment_request_id: Number(pr.insertId), payment_status: 'expired', system_source: 'cleanup',
      });
    } finally {
      if (prev === undefined) delete process.env.BILLING_INTERNAL_SECRET; else process.env.BILLING_INTERNAL_SECRET = prev;
    }
  });
});
