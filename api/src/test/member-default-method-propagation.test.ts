// #4897: a confirmed change of a Member's Default Payment Method reaches the Billing Events they pay
// that are unresolved, whatever their date: all of them or none, each with its audit entry.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// The one thing a real request cannot produce: an audit entry that fails after some events moved.
const failAuditOf = vi.hoisted(() => ({ eventId: null as number | null }));
vi.mock('../infra/audit', async (importOriginal) => {
  const real = await importOriginal<typeof import('../infra/audit')>();
  return {
    ...real,
    recordAuditIn: (...args: Parameters<typeof real.recordAuditIn>) =>
      (failAuditOf.eventId != null && args[2].entityType === 'billing_event' && Number(args[2].entityId) === failAuditOf.eventId
        ? Promise.reject(new Error('audit unavailable'))
        : real.recordAuditIn(...args)),
  };
});

const provider = vi.hoisted(() => ({ orders: [] as string[] }));
vi.mock('../payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../payments')>()),
  getPaymentProvider: () => ({
    executeRecurring: async (p: { orderId: string }) => {
      provider.orders.push(p.orderId);
      return { success: true, providerRef: 'ref', providerStatus: 'SUCCEEDED' };
    },
  }),
}));

import { executeDueScheduledEvents } from '../api/scheduled-event-execution';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestFamily, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let trainerGymId: string;
const isoDay = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

beforeAll(async () => {
  gymId = await createTestGym('Default Method Propagation Gym');
  trainerGymId = await createTestGym('Default Method Propagation Trainer');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(trainerGymId, 'trainer_performance');
});
afterAll(async () => { await cleanupTestGyms(); await db.end(); });

async function createMember(gym = gymId): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gym, 'Propagation Member', `dmp-${uniq()}@test.com`]);
  return Number(insertId);
}

/** A member holds one Active Product Set: their events share it. */
async function setOf(memberId: number, gym: string): Promise<number> {
  const { rows } = await db.query<{ id: number }>("SELECT id FROM product_sets WHERE owner_member_id = ? AND status = 'active'", [memberId]);
  if (rows[0]) return Number(rows[0].id);
  return Number((await db.query(
    `INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, 'active', ?)`, [gym, memberId, isoDay(-40)])).insertId);
}

async function createEvent(memberId: number, opts: { day?: number | null; type?: string; method?: string; gym?: string } = {}): Promise<number> {
  const gym = opts.gym ?? gymId;
  const setId = await setOf(memberId, gym);
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, event_type, name, source, amount, product_set_id, billing_date, payment_method)
     VALUES (?, ?, ?, 'Gym · Gold', 'system', '45.00', ?, ?, ?)`,
    [gym, memberId, opts.type ?? 'charge_created', setId, opts.day === null ? null : isoDay(opts.day ?? 12), opts.method ?? null]);
  return Number(insertId);
}

const attempt = (eventId: number, status: string) => db.query(
  `INSERT INTO payment_requests (gym_id, member_id, amount, currency, billing_event_id, status, provider, provider_order, source, method, created_at)
   SELECT gym_id, member_id, amount, 'EUR', id, ?, 'monei', UUID(), 'admin', 'provider', UTC_TIMESTAMP() FROM billing_events WHERE id = ?`,
  [status, eventId]);

const auth = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const path = (id: number) => `/members/${id}/default-payment-method`;
const put = (id: number, method: string | null, gym?: string) => auth(request.put(path(id)), gym).send({ default_payment_method: method });
const row = async (id: number) => (await db.query<any>('SELECT * FROM billing_events WHERE id = ?', [id])).rows[0];
const method = async (id: number) => (await row(id)).payment_method;
const stored = async (id: number) => (await db.query<any>('SELECT default_payment_method AS m FROM members WHERE id = ?', [id])).rows[0].m;
const json = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v) as any;
const audits = async (type: string, id: number) => (await db.query<any>(
  'SELECT * FROM audit_logs WHERE gym_id = ? AND entity_type = ? AND entity_id = ?', [gymId, type, String(id)])).rows
  .map((r) => ({ action: r.action, actor: r.actor_user_id, at: r.created_at, previous: json(r.previous_values), next: json(r.new_values) }));

describe('PUT /members/:id/default-payment-method and the Billing Events (#4897)', () => {
  it('moves every unresolved event, changes nothing else, and audits the member and each event', async () => {
    const memberId = await createMember();
    const future = await createEvent(memberId);
    const ownChoice = await createEvent(memberId, { method: 'card' });
    const failedToday = await createEvent(memberId, { day: 0, type: 'failed_billing' });
    const overdueToday = await createEvent(memberId, { day: 0 });
    await db.query('UPDATE billing_events SET overdue_at = UTC_TIMESTAMP() WHERE id = ?', [overdueToday]);
    const pending = await createEvent(memberId);
    await attempt(pending, 'pending');
    const undated = await createEvent(memberId, { day: null, type: 'payment_recorded' });
    await attempt(undated, 'failed');
    const events = [future, ownChoice, failedToday, overdueToday, pending, undated];
    const before = await Promise.all(events.map(row));
    const requestsBefore = (await db.query<any>('SELECT * FROM payment_requests WHERE member_id = ? ORDER BY id', [memberId])).rows;

    const res = await put(memberId, 'cash');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ default_payment_method: 'cash', billing_events_updated: 6 });
    expect(await stored(memberId)).toBe('cash');

    const statuses = ['scheduled', 'scheduled', 'failed', 'overdue', 'pending', 'failed'];
    for (const [i, id] of events.entries()) {
      const after = await row(id);
      expect(after.payment_method).toBe('cash');
      expect(after.status).toBe(statuses[i]);
      const same = (r: any) => ({ ...r, payment_method: 0, status: 0, modified_at: 0, modified_by: 0 });
      expect(same(after)).toEqual(same(before[i]));
      const entries = await audits('billing_event', id);
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({
        action: 'change_payment_method', actor: 'test-user-id',
        previous: { payment_method: id === ownChoice ? 'card' : 'automated' },
        next: { payment_method: 'cash', changed_by: 'member_default_payment_method', member: { id: memberId } },
      });
      expect(entries[0].at).toBeTruthy();
    }
    expect((await db.query<any>('SELECT * FROM payment_requests WHERE member_id = ? ORDER BY id', [memberId])).rows).toEqual(requestsBefore);

    const memberEntries = await audits('member', memberId);
    expect(memberEntries).toHaveLength(1);
    expect(memberEntries[0]).toMatchObject({
      action: 'update', actor: 'test-user-id', previous: { default_payment_method: 'automated' },
      next: { default_payment_method: 'cash', changed_by: 'member_default_payment_method', billing_events_updated: 6 },
    });
  });

  it('leaves alone resolved, cancelled and expired events, purchases, card verifications and other members', async () => {
    const memberId = await createMember();
    const paid = await createEvent(memberId);
    await attempt(paid, 'completed');
    const waived = await createEvent(memberId, { type: 'waived_billing' });
    const cancelled = await createEvent(memberId);
    await db.query('UPDATE billing_events SET cancelled_at = UTC_TIMESTAMP() WHERE id = ?', [cancelled]);
    const expired = await createEvent(memberId);
    await db.query('UPDATE billing_events SET cancelled_at = UTC_TIMESTAMP(), expired_at = UTC_TIMESTAMP() WHERE id = ?', [expired]);
    const purchase = await createEvent(memberId, { type: 'product_purchase' });
    await attempt(purchase, 'failed');
    const verification = await createEvent(memberId, { type: 'card_verification' });
    await attempt(verification, 'pending');
    const earlierPaid = await createEvent(memberId, { day: -3 });
    await attempt(earlierPaid, 'completed');
    const earlierWaived = await createEvent(memberId, { day: -3, type: 'waived_billing' });
    const somebodyElse = await createEvent(await createMember());

    const res = await put(memberId, 'cash');
    expect(res.body.billing_events_updated).toBe(0);
    for (const id of [paid, waived, cancelled, expired, purchase, verification, earlierPaid, earlierWaived, somebodyElse]) {
      expect(await method(id)).toBeNull();
      expect(await audits('billing_event', id)).toEqual([]);
    }
  });

  it('moves the unpaid events of earlier dates too, a rejected charge included', async () => {
    const memberId = await createMember();
    const failed = await createEvent(memberId, { day: -2, type: 'failed_billing', method: 'automated' });
    await attempt(failed, 'failed');
    const overdue = await createEvent(memberId, { day: -35, method: 'members_app' });
    await db.query('UPDATE billing_events SET overdue_at = UTC_TIMESTAMP() WHERE id = ?', [overdue]);
    const due = await createEvent(memberId, { day: -1, method: 'automated' });
    const pending = await createEvent(memberId, { day: -1, method: 'automated' });
    await attempt(pending, 'pending');
    const events = [failed, overdue, due, pending];
    const before = await Promise.all(events.map(row));
    const requestsBefore = (await db.query<any>('SELECT * FROM payment_requests WHERE member_id = ? ORDER BY id', [memberId])).rows;

    const res = await put(memberId, 'cash');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.billing_events_updated).toBe(4);
    for (const [i, id] of events.entries()) {
      const after = await row(id);
      expect(after.payment_method).toBe('cash');
      expect(after.status).toBe(['failed', 'overdue', 'scheduled', 'pending'][i]);
      expect([after.amount, after.billing_date, after.event_type]).toEqual([before[i].amount, before[i].billing_date, before[i].event_type]);
      expect(await audits('billing_event', id)).toEqual([expect.objectContaining({
        action: 'change_payment_method', previous: { payment_method: before[i].payment_method },
        next: expect.objectContaining({ payment_method: 'cash', changed_by: 'member_default_payment_method' }),
      })]);
    }
    expect((await db.query<any>('SELECT * FROM payment_requests WHERE member_id = ? ORDER BY id', [memberId])).rows).toEqual(requestsBefore);
  });

  it('the next billing run collects earlier unpaid events with the new method', async () => {
    const run = () => executeDueScheduledEvents({ today: isoDay(0), gymId });
    const toCard = await createMember();
    await db.query('UPDATE members SET default_payment_method = ? WHERE id = ?', ['cash', toCard]);
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', 'tok', 'seq')`, [gymId, toCard]);
    const overdue = await createEvent(toCard, { day: -5, method: 'cash' });
    const toCash = await createMember();
    const failed = await createEvent(toCash, { day: -5, method: 'automated' });
    await run();
    expect([(await row(overdue)).status, (await row(failed)).status]).toEqual(['overdue', 'failed']);

    expect((await put(toCard, 'automated')).body.billing_events_updated).toBe(1);
    expect((await put(toCash, 'cash')).body.billing_events_updated).toBe(1);
    expect(provider.orders).toEqual([]); // the change itself charges nothing
    await run();
    expect([(await row(overdue)).status, (await row(failed)).status]).toEqual(['paid', 'overdue']);
    expect(provider.orders.filter((o) => o.includes(`-${overdue}-`))).toHaveLength(1);
    expect(provider.orders.filter((o) => o.includes(`-${failed}-`))).toEqual([]);
  });

  it('writes nothing on an event that already has the new method, nor when the method does not change', async () => {
    const memberId = await createMember();
    const already = await createEvent(memberId, { method: 'cash' });
    const chosen = await createEvent(memberId, { method: 'card' });
    // No preference reads as Automated: storing it is not a change.
    expect((await put(memberId, 'automated')).body.billing_events_updated).toBe(0);
    expect(await method(chosen)).toBe('card');
    expect((await put(memberId, 'cash')).body.billing_events_updated).toBe(1);
    expect(await audits('billing_event', already)).toEqual([]);
    expect((await put(memberId, 'cash')).body.billing_events_updated).toBe(0);
    expect(await audits('member', memberId)).toHaveLength(1);
  });

  it('follows the payer: a Family Owner moves the events they pay, a child moves none', async () => {
    const owner = await createMember();
    const child = await createMember();
    await createTestFamily(gymId, owner, [child]);
    const id = await createEvent(child);
    expect((await auth(request.get(path(child)))).body.pays_own_events).toBe(false);
    expect((await auth(request.get(path(owner)))).body).toMatchObject({ pays_own_events: true, has_stored_card: false });
    expect((await put(child, 'card')).body.billing_events_updated).toBe(0);
    expect(await method(id)).toBeNull();
    expect((await put(owner, 'cash')).body.billing_events_updated).toBe(1);
    expect(await method(id)).toBe('cash');
  });

  it('refuses a method that is not available, or a role that cannot write members, and changes nothing', async () => {
    const memberId = await createMember();
    const id = await createEvent(memberId);
    await db.query("UPDATE base_payment_methods SET status = 'inactive' WHERE code = 'card'");
    try {
      expect((await put(memberId, 'card')).status).toBe(400);
    } finally {
      await db.query("UPDATE base_payment_methods SET status = 'active' WHERE code = 'card'");
    }
    expect((await put(memberId, 'bitcoin')).status).toBe(400);
    expect(await stored(memberId)).toBeNull();
    expect(await method(id)).toBeNull();

    const other = await createMember(trainerGymId);
    const otherEvent = await createEvent(other, { gym: trainerGymId });
    expect((await put(other, 'cash', trainerGymId)).status).toBe(403);
    expect(await stored(other)).toBeNull();
    expect(await method(otherEvent)).toBeNull();
  });

  it('changes neither the member nor any event when one of them fails', async () => {
    const memberId = await createMember();
    const first = await createEvent(memberId);
    const second = await createEvent(memberId);
    failAuditOf.eventId = second;
    try {
      expect((await put(memberId, 'cash')).status).toBe(500);
    } finally {
      failAuditOf.eventId = null;
    }
    expect(await stored(memberId)).toBeNull();
    for (const id of [first, second]) {
      expect(await method(id)).toBeNull();
      expect(await audits('billing_event', id)).toEqual([]);
    }
    expect(await audits('member', memberId)).toEqual([]);
  });
});
