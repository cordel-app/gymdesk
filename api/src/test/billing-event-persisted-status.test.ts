import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym } from './helpers';

// #3816 stage 1: `billing_events.status` is persisted by the writers, and the
// billing run's transitions land on it (scheduled → pending → paid / failed /
// waived / overdue), as do a staff waiver and a cancellation.

const provider = vi.hoisted(() => ({
  next: { success: true, providerRef: 'ref', providerStatus: 'SUCCEEDED' } as any,
  throws: false,
}));
vi.mock('../payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../payments')>()),
  getPaymentProvider: () => ({
    executeRecurring: async () => {
      if (provider.throws) throw new Error('timeout');
      return provider.next;
    },
  }),
}));

import { executeDueScheduledEvents } from '../api/scheduled-event-execution';
import {
  findBillingEventStatusDrift, syncBillingEventStatuses,
} from '../api/billing-event-persisted-status';
import { waiveBillingEvent } from '../domain/billingEventPayments';
import { cancelBillingEvent } from '../api/billing-event-refunds';

let gymId: string;
const TODAY = new Date().toISOString().slice(0, 10);

async function member(defaultMethod: string | null = null): Promise<number> {
  const m = await db.query('INSERT INTO members (gym_id, name, email, default_payment_method) VALUES (?, ?, ?, ?)',
    [gymId, 'M', `bes-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`, defaultMethod]);
  return Number(m.insertId);
}

async function scheduledEvent(opts: { card?: boolean; amount?: number; setStatus?: string; defaultMethod?: string | null } = {}) {
  const memberId = await member(opts.defaultMethod ?? null);
  const s = await db.query(
    `INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, ?, ?)`,
    [gymId, memberId, opts.setStatus ?? 'active', TODAY]);
  if (opts.card !== false) {
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', 'tok', 'seq')`,
      [gymId, memberId]);
  }
  const e = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, billing_date, payment_method)
     VALUES (?, ?, 'charge_created', 'system', ?, ?, ?, ?)`,
    [gymId, memberId, opts.amount ?? 25, s.insertId, TODAY, opts.defaultMethod ?? 'automated']);
  const eventId = Number(e.insertId);
  await syncBillingEventStatuses(db, [eventId]);
  return { memberId, eventId, setId: Number(s.insertId) };
}

async function statusOf(id: number): Promise<string | null> {
  const { rows } = await db.query<{ status: string | null }>('SELECT status FROM billing_events WHERE id = ?', [id]);
  return rows[0]?.status ?? null;
}

beforeAll(async () => {
  gymId = await createTestGym('Persisted status gym');
  await db.query("INSERT IGNORE INTO charge_types (code, name, is_system) VALUES ('membership_fee','Membership Fee',1)").catch(() => {});
});
afterEach(() => { provider.next = { success: true, providerRef: 'ref', providerStatus: 'SUCCEEDED' }; provider.throws = false; });
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('the persisted rule in SQL (#3816 stage 1)', () => {
  it('stores the status of each legacy shape', async () => {
    const memberId = await member();
    const set = await db.query(
      `INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, 'pending_payment', ?)`,
      [gymId, memberId, TODAY]);
    const otherMember = await member();
    const active = Number((await db.query(
      `INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, 'active', ?)`,
      [gymId, otherMember, TODAY])).insertId);
    const ev = async (type: string, productSet: number | null = null) => Number((await db.query(
      `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id)
       VALUES (?, ?, ?, 'system', 10, ?)`, [gymId, memberId, type, productSet])).insertId);
    const attempt = (eventId: number, status: string, method = 'provider') => db.query(
      `INSERT INTO payment_requests (gym_id, member_id, amount, currency, billing_event_id, status, provider, source, method)
       VALUES (?, ?, 10, 'EUR', ?, ?, 'monei', 'billing_run', ?)`, [gymId, memberId, eventId, status, method]);

    const awaiting = await ev('payment_recorded', Number(set.insertId));
    const manual = await ev('product_purchase');
    const adjustment = await ev('adjustment', active);
    const failedNoAttempt = await ev('failed_billing', active);
    const expired = await ev('product_purchase'); await attempt(expired, 'expired');
    const waived = await ev('waived_billing', active); await attempt(waived, 'completed', 'waive');
    const inFlight = await ev('product_purchase'); await attempt(inFlight, 'pending');
    const cancelled = await ev('product_purchase'); await attempt(cancelled, 'completed');
    await db.query('UPDATE billing_events SET cancelled_at = UTC_TIMESTAMP() WHERE id = ?', [cancelled]);

    const ids = [awaiting, manual, adjustment, failedNoAttempt, expired, waived, inFlight, cancelled];
    await syncBillingEventStatuses(db, ids);
    expect(await Promise.all(ids.map(statusOf))).toEqual(
      ['pending', 'paid', null, 'failed', 'failed', 'waived', 'pending', 'cancelled']);
    expect((await findBillingEventStatusDrift(db, gymId)).filter((d) => ids.includes(d.id))).toEqual([]);
  });

  it('reports a drifted row and re-derives it', async () => {
    const { eventId } = await scheduledEvent({ setStatus: 'superseded' });
    await db.query("UPDATE billing_events SET status = 'paid' WHERE id = ?", [eventId]);
    expect(await findBillingEventStatusDrift(db, gymId)).toContainEqual({ id: eventId, stored: 'paid', expected: 'scheduled' });
    await syncBillingEventStatuses(db, [eventId]);
    expect(await statusOf(eventId)).toBe('scheduled');
  });
});

describe('the billing run persists its transitions (#3816 stage 1)', () => {
  it('scheduled → paid on a successful charge', async () => {
    const { eventId } = await scheduledEvent();
    expect(await statusOf(eventId)).toBe('scheduled');
    await executeDueScheduledEvents({ today: TODAY });
    expect(await statusOf(eventId)).toBe('paid');
  });

  it('scheduled → failed on a provider rejection', async () => {
    provider.next = { success: false, providerStatus: 'FAILED', errorCode: 'E', errorMessage: 'declined' };
    const { eventId } = await scheduledEvent();
    await executeDueScheduledEvents({ today: TODAY });
    expect(await statusOf(eventId)).toBe('failed');
  });

  it('scheduled → pending when the provider never answers', async () => {
    provider.throws = true;
    const { eventId } = await scheduledEvent();
    await executeDueScheduledEvents({ today: TODAY });
    expect(await statusOf(eventId)).toBe('pending');
  });

  it('a zero-amount obligation is waived, a non-automatic payer overdue, a missing card failed', async () => {
    const zero = await scheduledEvent({ amount: 0 });
    const manual = await scheduledEvent({ defaultMethod: 'cash' });
    const noCard = await scheduledEvent({ card: false });
    await executeDueScheduledEvents({ today: TODAY });
    expect(await statusOf(zero.eventId)).toBe('waived');
    expect(await statusOf(manual.eventId)).toBe('overdue');
    expect(await statusOf(noCard.eventId)).toBe('failed');
  });
});

describe('staff transitions are persisted (#3816 stage 1)', () => {
  it('a waiver persists waived', async () => {
    provider.next = { success: false, providerStatus: 'FAILED', errorCode: 'E', errorMessage: 'declined' };
    const { eventId } = await scheduledEvent();
    await executeDueScheduledEvents({ today: TODAY });
    expect(await statusOf(eventId)).toBe('failed');
    const out = await waiveBillingEvent(gymId, eventId, null, { reason: 'goodwill' }, 'Staff');
    expect('result' in out).toBe(true);
    expect(await statusOf(eventId)).toBe('waived');
  });

  it('a cancellation persists cancelled', async () => {
    provider.throws = true;
    const { eventId } = await scheduledEvent();
    await executeDueScheduledEvents({ today: TODAY });
    expect(await statusOf(eventId)).toBe('pending');
    const out = await cancelBillingEvent(gymId, eventId, 'Staff');
    expect('result' in out).toBe(true);
    expect(await statusOf(eventId)).toBe('cancelled');
  });
});
