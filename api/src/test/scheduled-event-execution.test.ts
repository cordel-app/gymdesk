import { TEST_ASSIGNMENTS } from './assignmentReads';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, legacyAssignmentQuery, linkTestSetToAssignment, snapshotTestAssignment } from './helpers';

const provider = vi.hoisted(() => ({
  next: { success: true, providerRef: 'ref', providerStatus: 'SUCCEEDED' } as any,
  /** Answers given before `next`, one per call. */
  queue: [] as any[],
  throws: false as boolean | string,
  calls: [] as Array<{ orderId: string; amount: number; description?: string; paymentToken?: string }>,
}));
vi.mock('../payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../payments')>()),
  getPaymentProvider: () => ({
    executeRecurring: async (p: { orderId: string; amount: number; description?: string }) => {
      provider.calls.push(p);
      if (provider.throws) throw new Error(typeof provider.throws === 'string' ? provider.throws : 'timeout');
      return provider.queue.shift() ?? provider.next;
    },
  }),
}));

import { executeDueScheduledEvents, simulateDueScheduledEvents } from '../api/scheduled-event-execution';
import { onScheduleSql } from '../domain/billingEventPersistedStatus';
import { encryptStoredCardOf, makeStoredCardUnreadable } from './paymentTokenFixture';

import createKnex from 'knex';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const migration620 = require('../infra/migrations/620_billing_events_auto_retry_stopped.js');

let gymId: string;
const TODAY = new Date().toISOString().slice(0, 10);
const YESTERDAY = (() => { const d = new Date(); d.setUTCDate(d.getUTCDate() - 1); return d.toISOString().slice(0, 10); })();

async function setup(opts: { card?: boolean; amount?: number; setStatus?: string; date?: string; method?: string | null } = {}) {
  const m = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'M', `see-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`]);
  const s = await db.query(
    `INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, ?, ?)`,
    [gymId, m.insertId, opts.setStatus ?? 'active', YESTERDAY]);
  if (opts.card !== false) {
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', 'tok', 'seq')`,
      [gymId, m.insertId]);
  }
  const e = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, billing_date, payment_method)
     VALUES (?, ?, 'charge_created', 'system', ?, ?, ?, ?)`,
    [gymId, m.insertId, opts.amount ?? 25, s.insertId, opts.date ?? TODAY, opts.method === undefined ? 'automated' : opts.method]);
  return { memberId: m.insertId, eventId: e.insertId };
}
async function event(id: number) {
  const { rows } = await db.query<any>(`SELECT event_type, status, ${onScheduleSql('billing_events')} AS on_schedule FROM billing_events WHERE id = ?`, [id]);
  return rows[0];
}
async function attempts(id: number) {
  const { rows } = await db.query<any>(
    'SELECT attempt, status, method, provider_status, provider_ref FROM payment_requests WHERE billing_event_id = ? ORDER BY attempt', [id]);
  return rows;
}

/** Moves the event's attempts into the past, as if that many days had gone by. */
async function ageAttempts(id: number, days: number) {
  await db.query('UPDATE payment_requests SET created_at = DATE_SUB(created_at, INTERVAL ? DAY) WHERE billing_event_id = ?', [days, id]);
}

beforeAll(async () => {
  gymId = await createTestGym('Scheduled exec gym');
  await db.query("INSERT IGNORE INTO charge_types (code, name, is_system) VALUES ('membership_fee','Membership Fee',1)").catch(() => {});
});
afterEach(() => { provider.next = { success: true, providerRef: 'ref', providerStatus: 'SUCCEEDED' }; provider.queue = []; provider.throws = false; provider.calls = []; });
afterAll(async () => {
  await db.query('DELETE FROM payment_requests WHERE gym_id = ?', [gymId]);
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('executing persisted Billing Events (#1325 PR 2c)', () => {
  it('charges a due scheduled event from its own amount and records the raw provider status', async () => {
    const { eventId } = await setup({ amount: 25 });
    const s = await executeDueScheduledEvents({ today: TODAY });
    expect(s.succeeded).toBeGreaterThanOrEqual(1);
    expect(provider.calls.some((c) => c.amount === 2500)).toBe(true);
    expect(await event(eventId)).toMatchObject({ event_type: 'recurring_payment' });
    expect(Number((await event(eventId)).on_schedule)).toBe(0);
    expect(await attempts(eventId)).toEqual([expect.objectContaining({ attempt: 1, status: 'completed', provider_status: 'SUCCEEDED', method: 'provider' })]);
  });

  it('#3727: sends the Billing Event name as the provider description, whatever its line count', async () => {
    const { eventId } = await setup({ amount: 31 });
    const name = `Scheduled exec gym · January · 5 Services ${eventId}`;
    await db.query('UPDATE billing_events SET name = ? WHERE id = ?', [name, eventId]);
    await executeDueScheduledEvents({ today: TODAY });
    expect(provider.calls).toContainEqual(expect.objectContaining({ amount: 3100, description: name }));
  });

  it('#4342: never charges an obligation whose payer is a deleted member', async () => {
    const { eventId, memberId } = await setup({ amount: 42 });
    await db.query('UPDATE members SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [memberId]);
    await executeDueScheduledEvents({ today: TODAY });
    expect(provider.calls.some((c) => c.amount === 4200)).toBe(false);
    expect(await attempts(eventId)).toEqual([]);
  });

  it('is idempotent: a second pass the same day charges nothing', async () => {
    const { eventId } = await setup();
    await executeDueScheduledEvents({ today: TODAY });
    const callsAfterFirst = provider.calls.length;
    await executeDueScheduledEvents({ today: TODAY });
    expect(provider.calls.length).toBe(callsAfterFirst);
    expect((await attempts(eventId)).length).toBe(1);
  });

  it('waives a zero amount without calling the provider', async () => {
    const { eventId } = await setup({ amount: 0 });
    await executeDueScheduledEvents({ today: TODAY });
    expect(provider.calls.length).toBe(0);
    expect((await event(eventId)).event_type).toBe('waived_billing');
    expect(await attempts(eventId)).toEqual([expect.objectContaining({ method: 'waive', status: 'completed' })]);
  });

  it('#3597: an Automated payer with no stored card: the event becomes Failed, no transaction, payment status null', async () => {
    const { eventId } = await setup({ card: false, date: YESTERDAY });
    await executeDueScheduledEvents({ today: TODAY });
    expect(provider.calls.length).toBe(0);
    const row = await event(eventId);
    expect(row.event_type).toBe('failed_billing');
    expect(Number(row.on_schedule)).toBe(0);
    expect((await attempts(eventId)).length).toBe(0);
  });

  it('#3597: a Failed no-card event is charged once a card is stored', async () => {
    const { eventId, memberId } = await setup({ card: false, date: YESTERDAY });
    await executeDueScheduledEvents({ today: TODAY });
    expect((await event(eventId)).event_type).toBe('failed_billing');
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', 'tok', 'seq')`,
      [gymId, memberId]);
    await executeDueScheduledEvents({ today: TODAY });
    expect(await attempts(eventId)).toEqual([expect.objectContaining({ method: 'provider', status: 'completed' })]);
    expect((await event(eventId)).event_type).toBe('recurring_payment');
  });

  describe('#3597: status transitions count as updated, unchanged events as skipped', () => {
    // Files run one at a time (vitest `fileParallelism: false`), so after a flush run
    // every leftover due event of this file is unchanged on a second run the same day.
    async function run() {
      const s = await executeDueScheduledEvents({ today: TODAY });
      expect(s.processed).toBe(s.skipped + s.overdue + s.waived + s.succeeded + s.failed);
      return s;
    }

    it('a non-Automated event: Overdue counts once, then skipped', async () => {
      await run();
      await setup({ date: YESTERDAY, method: 'cash' });
      const first = await run();
      expect(first.overdue).toBe(1);
      expect(first.skipped).toBe(first.processed - 1);
      const second = await run();
      expect(second.overdue).toBe(0);
      expect(second.skipped).toBe(second.processed);
    });

    it('an Automated payer with no card: Failed counts once as updated, then skipped', async () => {
      await run();
      await setup({ card: false, date: YESTERDAY });
      const first = await run();
      expect(first.failed).toBe(1);
      expect(first.noToken).toBe(1);
      expect(first.skipped).toBe(first.processed - 1);
      const second = await run();
      expect(second.noToken).toBe(0);
      expect(second.skipped).toBe(second.processed);
    });

    it('a rejected Automated charge: Failed counts as updated', async () => {
      await run();
      provider.next = { success: false, providerRef: 'ref', providerStatus: 'FAILED', errorCode: 'E' };
      const { eventId } = await setup({ date: YESTERDAY });
      const first = await run();
      expect(first.failed).toBe(1);
      expect(first.skipped).toBe(first.processed - 1);
      expect((await event(eventId)).event_type).toBe('failed_billing');
    });
  });

  describe('#3566: a due event that is not on Automated is marked Overdue', () => {
    const setMethod = (eventId: number, method: string | null) =>
      db.query('UPDATE billing_events SET payment_method = ? WHERE id = ?', [method, eventId]);
    async function overdueRow(id: number) {
      const { rows } = await db.query<any>(
        `SELECT be.overdue_at, ${onScheduleSql('be')} AS on_schedule, be.event_type,
                (SELECT pr.status FROM payment_requests pr WHERE pr.billing_event_id = be.id ORDER BY pr.id DESC LIMIT 1) AS tx_status,
                (SELECT pr.provider_status FROM payment_requests pr WHERE pr.billing_event_id = be.id ORDER BY pr.id DESC LIMIT 1) AS provider_status
           FROM billing_events be WHERE be.id = ?`, [id]);
      return rows[0];
    }

    it.each(['cash', 'card', 'members_app'])('a scheduled %s event: Overdue, no transaction, payment status null', async (method) => {
      const { eventId } = await setup({ date: YESTERDAY, method });
      const s = await executeDueScheduledEvents({ today: TODAY });
      expect(s.overdue).toBeGreaterThanOrEqual(1);
      expect(provider.calls.length).toBe(0);
      expect(await attempts(eventId)).toEqual([]);
      const row = await overdueRow(eventId);
      expect(row.overdue_at).not.toBeNull();
      expect(Number(row.on_schedule)).toBe(1);
      expect(row.tx_status).toBeNull();
      expect(row.provider_status).toBeNull();
      // A second run keeps it Overdue and writes nothing either.
      await executeDueScheduledEvents({ today: TODAY });
      expect(await attempts(eventId)).toEqual([]);
    });

    it('a failed event moved off Automated becomes Overdue with no new attempt', async () => {
      provider.next = { success: false, providerRef: 'ref', providerStatus: 'FAILED', errorCode: 'E' };
      const { eventId } = await setup({ date: YESTERDAY });
      await executeDueScheduledEvents({ today: TODAY });
      await db.query("UPDATE payment_requests SET created_at = DATE_SUB(created_at, INTERVAL 1 DAY) WHERE billing_event_id = ?", [eventId]);
      expect((await event(eventId)).event_type).toBe('failed_billing');
      await setMethod(eventId, 'cash');
      provider.calls = [];
      await executeDueScheduledEvents({ today: TODAY });
      expect(provider.calls.length).toBe(0);
      expect((await attempts(eventId)).length).toBe(2); // the initial attempt and retry 1
      expect((await overdueRow(eventId)).overdue_at).not.toBeNull();
    });

    it('an Overdue event moved back to Automated is charged and leaves Overdue', async () => {
      const { eventId } = await setup({ date: YESTERDAY });
      await setMethod(eventId, 'cash');
      await executeDueScheduledEvents({ today: TODAY });
      expect((await overdueRow(eventId)).overdue_at).not.toBeNull();
      await setMethod(eventId, 'automated');
      await executeDueScheduledEvents({ today: TODAY });
      expect(await attempts(eventId)).toEqual([expect.objectContaining({ method: 'provider', status: 'completed' })]);
      expect((await overdueRow(eventId)).overdue_at).toBeNull();
    });

    it('leaves a future event alone', async () => {
      const tomorrow = (() => { const d = new Date(); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); })();
      const { eventId } = await setup({ date: tomorrow });
      await setMethod(eventId, 'cash');
      await executeDueScheduledEvents({ today: TODAY });
      expect((await overdueRow(eventId)).overdue_at).toBeNull();
    });

    it('leaves an event with a pending attempt alone (not eligible, never marked or charged)', async () => {
      const { eventId, memberId } = await setup({ date: YESTERDAY });
      await db.query(
        `INSERT INTO payment_requests (gym_id, member_id, amount, currency, billing_event_id, status, provider, provider_order, source, attempt, method, created_at)
         VALUES (?, ?, 25, 'EUR', ?, 'pending', 'monei', UUID(), 'admin', 1, 'provider', DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY))`,
        [gymId, memberId, eventId]);
      await db.query("UPDATE billing_events SET event_type = 'failed_billing' WHERE id = ?", [eventId]);
      for (const method of ['cash', 'automated']) {
        await setMethod(eventId, method);
        await executeDueScheduledEvents({ today: TODAY });
        expect(provider.calls.length).toBe(0);
        expect((await attempts(eventId)).length).toBe(1);
        expect((await overdueRow(eventId)).overdue_at).toBeNull();
      }
    });

    it('leaves a cancelled event alone', async () => {
      const { eventId } = await setup({ date: YESTERDAY });
      await setMethod(eventId, 'cash');
      await db.query('UPDATE billing_events SET cancelled_at = UTC_TIMESTAMP() WHERE id = ?', [eventId]);
      await executeDueScheduledEvents({ today: TODAY });
      expect((await overdueRow(eventId)).overdue_at).toBeNull();
      expect(await attempts(eventId)).toEqual([]);
    });
  });

  describe('#4904: the event is collected with its own method and never with its payer default', () => {
    it('a cash event of an Automated payer with a card is never charged: it becomes Overdue', async () => {
      const { eventId } = await setup({ date: YESTERDAY, method: 'cash' });
      await executeDueScheduledEvents({ today: TODAY });
      expect(provider.calls).toEqual([]);
      expect(await attempts(eventId)).toEqual([]);
      expect((await event(eventId)).status).toBe('overdue');
    });

    it('an Automated event is charged although the payer default is cash', async () => {
      const { eventId, memberId } = await setup({ date: YESTERDAY });
      await db.query("UPDATE members SET default_payment_method = 'cash' WHERE id = ?", [memberId]);
      await executeDueScheduledEvents({ today: TODAY });
      expect(await attempts(eventId)).toEqual([expect.objectContaining({ method: 'provider', status: 'completed' })]);
    });

    it('an event with no method is Failed, not charged to the card of its Automated payer, and says why', async () => {
      const { eventId, memberId } = await setup({ date: YESTERDAY, method: null });
      await db.query("UPDATE members SET default_payment_method = 'automated' WHERE id = ?", [memberId]);
      const [simulated] = (await simulateDueScheduledEvents({ today: TODAY })).filter((d) => d.event.id === eventId);
      expect(simulated.decision).toEqual({ kind: 'no_method' });
      expect((await executeDueScheduledEvents({ today: TODAY })).noMethod).toBe(1);
      expect(provider.calls).toEqual([]);
      expect(await attempts(eventId)).toEqual([]);
      expect(await event(eventId)).toMatchObject({ status: 'failed', event_type: 'failed_billing' });
      const { rows } = await db.query<any>(
        "SELECT new_values FROM audit_logs WHERE gym_id = ? AND entity_type = 'billing_event' AND entity_id = ?", [gymId, String(eventId)]);
      const next = rows.map((r: any) => (typeof r.new_values === 'string' ? JSON.parse(r.new_values) : r.new_values));
      expect(next).toContainEqual(expect.objectContaining({ reason: 'no_payment_method' }));
      expect((await executeDueScheduledEvents({ today: TODAY })).noMethod).toBe(0);
    });
  });

  it('keeps a PENDING_PROCESSING outcome unresolved, never a failure, and refuses to charge it again', async () => {
    provider.next = { success: false, providerRef: 'ref', providerStatus: 'PENDING_PROCESSING' };
    const { eventId } = await setup();
    await executeDueScheduledEvents({ today: TODAY });
    const rows = await attempts(eventId);
    expect(rows[0]).toMatchObject({ status: 'pending', provider_status: 'PENDING_PROCESSING' });
    expect((await event(eventId)).event_type).toBe('charge_created');
    // Even on a later day (simulated by clearing today's date), the guard refuses.
    await db.query('UPDATE payment_requests SET created_at = DATE_SUB(created_at, INTERVAL 1 DAY) WHERE billing_event_id = ?', [eventId]);
    await db.query("UPDATE billing_events SET event_type = 'failed_billing' WHERE id = ?", [eventId]);
    const before = provider.calls.length;
    await executeDueScheduledEvents({ today: TODAY });
    expect(provider.calls.length).toBe(before);
  });

  it('a provider timeout leaves an attempt with no status — unknown, not failed', async () => {
    provider.throws = true;
    const { eventId } = await setup();
    const s = await executeDueScheduledEvents({ today: TODAY });
    expect(s.failed).toBeGreaterThanOrEqual(1);
    const rows = await attempts(eventId);
    expect(rows[0]).toMatchObject({ status: 'pending', provider_status: null });
  });

  it('#3289: an answer with no raw status stores none, and its outcome is unchanged', async () => {
    provider.next = { success: true, providerRef: 'ref' };
    const ok = await setup();
    await executeDueScheduledEvents({ today: TODAY });
    expect((await event(ok.eventId)).event_type).toBe('recurring_payment');
    expect((await attempts(ok.eventId))[0]).toMatchObject({ status: 'completed', provider_status: null });

    provider.next = { success: false, providerRef: 'ref', errorCode: 'E' };
    const ko = await setup();
    await executeDueScheduledEvents({ today: TODAY });
    expect((await event(ko.eventId)).event_type).toBe('failed_billing');
    expect((await attempts(ko.eventId))[0]).toMatchObject({ status: 'failed', provider_status: null });
  });

  describe('#4906: the automatic retry schedule', () => {
    const DECLINED = { success: false, providerRef: 'r1', providerStatus: 'FAILED', errorCode: 'E', errorMessage: 'declined' };
    const count = async (id: number) => (await attempts(id)).length;
    const run = () => executeDueScheduledEvents({ today: TODAY });

    it('retries at once, then after 1, 1, 1, 4 and 7 days, and never again', async () => {
      provider.next = DECLINED;
      const { eventId } = await setup();
      await run();
      // The initial attempt and retry 1, in the same run.
      expect((await attempts(eventId)).map((a: any) => [a.attempt, a.status])).toEqual([[1, 'failed'], [2, 'failed']]);
      expect(await event(eventId)).toMatchObject({ event_type: 'failed_billing', status: 'failed' });
      await run();
      expect(await count(eventId)).toBe(2);

      let expected = 2;
      for (const days of [1, 1, 1, 4, 7]) {
        if (days > 1) {
          await ageAttempts(eventId, days - 1);
          await run();
          expect(await count(eventId)).toBe(expected); // the day before: not yet
          await ageAttempts(eventId, 1);
        } else {
          await ageAttempts(eventId, days);
        }
        await run();
        expected += 1;
        expect(await count(eventId)).toBe(expected);
        await run(); // the same day again
        expect(await count(eventId)).toBe(expected);
      }
      expect(expected).toBe(7); // the initial attempt and six retries

      await ageAttempts(eventId, 60);
      const calls = provider.calls.length;
      await run();
      expect(provider.calls.length).toBe(calls);
      expect(await event(eventId)).toMatchObject({ status: 'failed' });
    });

    it('a first retry the provider accepts settles the event, which counts once', async () => {
      await run();
      provider.queue = [DECLINED];
      const { eventId } = await setup({ amount: 71 });
      const s = await run();
      expect(s).toMatchObject({ succeeded: 1, failed: 0, receiptsIssued: 1 });
      expect(s.processed).toBe(s.skipped + s.succeeded);
      expect((await attempts(eventId)).map((a: any) => a.status)).toEqual(['failed', 'completed']);
      expect(await event(eventId)).toMatchObject({ status: 'paid', event_type: 'recurring_payment' });
    });

    it('does not retry at once an attempt that is in flight or never answered', async () => {
      provider.next = { success: false, providerRef: 'r', providerStatus: 'PENDING_PROCESSING' };
      const inFlight = await setup();
      await run();
      expect(await count(inFlight.eventId)).toBe(1);
      provider.throws = true;
      const unknown = await setup();
      await run();
      await ageAttempts(unknown.eventId, 30);
      await run();
      expect(await count(unknown.eventId)).toBe(1);
    });

    it('two overlapping runs never make the same retry twice', async () => {
      provider.next = DECLINED;
      const { eventId } = await setup();
      await Promise.all([run(), run()]);
      expect(await count(eventId)).toBeLessThanOrEqual(2);
      await run(); // completes retry 1 if the overlap left it for later
      expect(await count(eventId)).toBe(2);
      await ageAttempts(eventId, 1);
      await Promise.all([run(), run()]);
      expect((await attempts(eventId)).map((a: any) => a.status)).toEqual(['failed', 'failed', 'failed']);
    });

    it('migration 620 stops exactly the due events tried on two days, also when only its backfill is left', async () => {
      const NEXT_WEEK = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      const tried = async (daysAgo: number[], over: { type?: string; source?: string; date?: string; cancelled?: boolean } = {}) => {
        const { eventId, memberId } = await setup({ date: over.date ?? YESTERDAY });
        for (const d of daysAgo) {
          await db.query(
            `INSERT INTO payment_requests (gym_id, member_id, amount, currency, billing_event_id, status, provider, provider_order, source, method, created_at)
             VALUES (?, ?, 25, 'EUR', ?, 'failed', 'monei', ?, ?, 'provider', UTC_TIMESTAMP() - INTERVAL ? DAY)`,
            [gymId, memberId, eventId, `M620-${eventId}-${d}-${Math.random().toString(36).slice(2, 6)}`, over.source ?? 'billing_run', d]);
        }
        await db.query('UPDATE billing_events SET event_type = ?, cancelled_at = ? WHERE id = ?',
          [over.type ?? 'failed_billing', over.cancelled ? new Date() : null, eventId]);
        return eventId;
      };
      const stopped = [
        await tried([5, 4]),
        await tried([5, 4], { type: 'charge_created' }), // failed by webhook: never retyped
        await tried([5, 4], { type: 'charge_created', source: 'admin' }),
      ];
      const following = [
        await tried([4]), await tried([4, 4]), await tried([5, 4], { cancelled: true }),
        await tried([5, 4], { type: 'recurring_payment' }), await tried([5, 4], { type: 'charge_created', source: 'admin', date: NEXT_WEEK }),
      ];
      // The column exists already here, as after a run that failed between the ALTER and the backfill.
      const knex = createKnex({ client: 'mysql2', connection: process.env.DATABASE_URL });
      try { await migration620.up(knex); } finally { await knex.destroy(); }
      const { rows } = await db.query<any>(
        'SELECT id FROM billing_events WHERE gym_id = ? AND auto_retry_stopped_at IS NOT NULL', [gymId]);
      const marked = rows.map((r: any) => Number(r.id));
      expect(marked).toEqual(expect.arrayContaining(stopped));
      expect(marked.filter((id: number) => following.includes(id))).toEqual([]);
      await run();
      for (const id of stopped) expect(await count(id)).toBe(2);
    });

    it('never retries an event the previous rule had given up on (migration 620)', async () => {
      provider.next = DECLINED;
      const { eventId } = await setup();
      await run();
      await ageAttempts(eventId, 5);
      await db.query('UPDATE billing_events SET auto_retry_stopped_at = UTC_TIMESTAMP() WHERE id = ?', [eventId]);
      await run();
      expect(await count(eventId)).toBe(2);
    });
  });

  it('pauses the projected assignment when the sixth retry fails, not before, with an audit row (#785, #4906)', async () => {
    provider.next = { success: false, providerRef: 'r1', providerStatus: 'FAILED', errorCode: 'E', errorMessage: 'declined' };
    const { eventId, memberId } = await setup();
    const { rows: ps } = await db.query<any>('SELECT product_set_id FROM billing_events WHERE id = ?', [eventId]);
    const um = await legacyAssignmentQuery(
      `INSERT INTO user_memberships (gym_id, member_id, status, starts_at, base_price) VALUES (?, ?, 'active', ?, 0)`,
      [gymId, memberId, YESTERDAY]);
    await linkTestSetToAssignment(Number(ps[0].product_set_id), Number(um.insertId));
    // #2125 M6b-47: the pause reads the assignment's status off its plan snapshot.
    await snapshotTestAssignment(Number(um.insertId));

    await executeDueScheduledEvents({ today: TODAY });
    let status = (await db.query<any>(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [um.insertId])).rows[0].status;
    expect(status).toBe('active');
    for (let retry = 2; retry <= 5; retry += 1) {
      await ageAttempts(eventId, 7);
      expect((await executeDueScheduledEvents({ today: TODAY })).paused).toBe(0);
    }
    status = (await db.query<any>(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [um.insertId])).rows[0].status;
    expect(status).toBe('active'); // five retries failed: not yet

    await ageAttempts(eventId, 7);
    const s = await executeDueScheduledEvents({ today: TODAY });
    expect(s.paused).toBe(1);
    status = (await db.query<any>(`SELECT status FROM ${TEST_ASSIGNMENTS} um WHERE id = ?`, [um.insertId])).rows[0].status;
    expect(status).toBe('paused');
    const { rows: audit } = await db.query<any>(
      `SELECT action, previous_values, new_values, source FROM audit_logs
        WHERE gym_id = ? AND entity_type = 'user_membership' AND entity_id = ?`, [gymId, String(um.insertId)]);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ action: 'status_change', source: 'system' });
    const parse = (v: any) => (typeof v === 'string' ? JSON.parse(v) : v);
    expect(parse(audit[0].previous_values).status).toBe('active');
    expect(parse(audit[0].new_values).status).toBe('paused');
    // No status_changed ledger row any more (A4).
    const { rows: sc } = await db.query<any>("SELECT id FROM billing_events WHERE gym_id = ? AND event_type = 'status_changed'", [gymId]);
    expect(sc).toHaveLength(0);
  });

});

describe('#3816 stage 2: the run selects by persisted Billing Event status', () => {
  async function statusOf(id: number) {
    const { rows } = await db.query<any>('SELECT status FROM billing_events WHERE id = ?', [id]);
    return rows[0]?.status ?? null;
  }

  it('charges a due obligation whose Product Set is no longer Active', async () => {
    const { eventId } = await setup({ setStatus: 'superseded', date: YESTERDAY });
    await executeDueScheduledEvents({ today: TODAY });
    expect(await attempts(eventId)).toEqual([expect.objectContaining({ method: 'provider', status: 'completed' })]);
    expect(await statusOf(eventId)).toBe('paid');
  });

  it('does not charge an obligation dated after today', async () => {
    const tomorrow = (() => { const d = new Date(); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); })();
    const { eventId } = await setup({ date: tomorrow });
    await executeDueScheduledEvents({ today: TODAY });
    expect((await attempts(eventId)).length).toBe(0);
  });

  it('retries a failed obligation after an expired attempt, and persists each transition', async () => {
    const { eventId, memberId } = await setup({ date: YESTERDAY });
    // An earlier collection attempt (a payment link) that expired on a previous day.
    await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, amount, currency, billing_event_id, status, provider, provider_order,
                                     source, attempt, method, created_at)
       VALUES (?, ?, 25, 'EUR', ?, 'expired', 'monei', ?, 'admin', 1, 'provider', UTC_TIMESTAMP() - INTERVAL 2 DAY)`,
      [gymId, memberId, eventId, `ORD-${eventId}`]);
    await db.query("UPDATE billing_events SET event_type = 'failed_billing' WHERE id = ?", [eventId]);
    provider.next = { success: false, providerRef: 'r', providerStatus: 'FAILED' };
    await executeDueScheduledEvents({ today: TODAY });
    expect(await statusOf(eventId)).toBe('failed');
    expect((await attempts(eventId)).map((a: any) => a.status)).toEqual(['expired', 'failed', 'failed']);
  });

  it('an expired attempt on a still-scheduled obligation leaves it chargeable', async () => {
    const { eventId, memberId } = await setup({ date: YESTERDAY });
    await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, amount, currency, billing_event_id, status, provider, provider_order,
                                     source, attempt, method, created_at)
       VALUES (?, ?, 25, 'EUR', ?, 'expired', 'monei', ?, 'admin', 1, 'provider', UTC_TIMESTAMP() - INTERVAL 1 DAY)`,
      [gymId, memberId, eventId, `ORD-S-${eventId}`]);
    await executeDueScheduledEvents({ today: TODAY });
    expect(await statusOf(eventId)).toBe('paid');
  });

  it('never selects a pending, cancelled or waived obligation', async () => {
    const pending = await setup({ date: YESTERDAY });
    await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, amount, currency, billing_event_id, status, provider, provider_order,
                                     source, attempt, method, created_at)
       VALUES (?, ?, 25, 'EUR', ?, 'pending', 'monei', ?, 'admin', 1, 'provider', UTC_TIMESTAMP() - INTERVAL 1 DAY)`,
      [gymId, pending.memberId, pending.eventId, `ORD-P-${pending.eventId}`]);
    const cancelled = await setup({ date: YESTERDAY });
    await db.query('UPDATE billing_events SET cancelled_at = UTC_TIMESTAMP() WHERE id = ?', [cancelled.eventId]);
    const waived = await setup({ date: YESTERDAY });
    await db.query("UPDATE billing_events SET event_type = 'waived_billing' WHERE id = ?", [waived.eventId]);

    await executeDueScheduledEvents({ today: TODAY });
    expect(provider.calls.length).toBe(0);
    expect(await statusOf(pending.eventId)).toBe('pending');
    expect(await statusOf(cancelled.eventId)).toBe('cancelled');
    expect((await attempts(cancelled.eventId)).length).toBe(0);
    expect((await attempts(waived.eventId)).length).toBe(0);
  });

  it('leaves an in-flight outcome pending and does not charge it again', async () => {
    const { eventId } = await setup({ date: YESTERDAY });
    provider.next = { success: false, providerRef: 'r', providerStatus: 'PENDING' };
    await executeDueScheduledEvents({ today: TODAY });
    expect(await statusOf(eventId)).toBe('pending');
    provider.calls = [];
    await executeDueScheduledEvents({ today: TODAY });
    expect(provider.calls.length).toBe(0);
  });

  it('does not charge a failed initial checkout event (not an obligation of the run)', async () => {
    const { eventId, memberId } = await setup({ date: YESTERDAY });
    await db.query("UPDATE billing_events SET event_type = 'payment_recorded' WHERE id = ?", [eventId]);
    await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, amount, currency, billing_event_id, status, provider, provider_order,
                                     source, attempt, method, created_at)
       VALUES (?, ?, 25, 'EUR', ?, 'failed', 'monei', ?, 'admin', 1, 'provider', UTC_TIMESTAMP() - INTERVAL 1 DAY)`,
      [gymId, memberId, eventId, `ORD-I-${eventId}`]);
    await executeDueScheduledEvents({ today: TODAY });
    expect((await attempts(eventId)).length).toBe(1);
  });
});

describe('an encrypted stored token (#4688)', () => {
  it('sends MONEI the original token, from an encrypted row and from one that is still plain', async () => {
    const encrypted = await setup({ amount: 61 });
    await encryptStoredCardOf(encrypted.memberId);
    const plain = await setup({ amount: 62 });
    await executeDueScheduledEvents({ today: TODAY });
    for (const [amount, eventId] of [[6100, encrypted.eventId], [6200, plain.eventId]]) {
      expect(provider.calls.filter((c) => c.amount === amount)).toEqual([expect.objectContaining({ paymentToken: 'tok' })]);
      expect(await event(eventId)).toMatchObject({ status: 'paid' });
    }
  });

  it('charges nothing when it cannot be decrypted, and leaves the event to be charged later', async () => {
    const { memberId, eventId } = await setup({ amount: 63 });
    await makeStoredCardUnreadable(memberId);
    const before = await event(eventId);
    // Two runs: neither counts as a failed day.
    for (let i = 0; i < 2; i += 1) {
      const outcomes: string[] = [];
      const s = await executeDueScheduledEvents({
        today: TODAY, onEvent: async (e, _a, o) => { if (e.id === eventId) outcomes.push(o.kind); },
      });
      expect(s.tokenUnreadable).toBe(1);
      expect(s.processed).toBe(s.skipped + s.overdue + s.waived + s.succeeded + s.failed);
      expect(outcomes).toEqual(['token_unreadable']);
    }
    expect(provider.calls.some((c) => c.amount === 6300)).toBe(false);
    expect(await attempts(eventId)).toEqual([]);
    expect(await event(eventId)).toEqual(before);

    // The card is readable again: the same event is charged.
    await db.query("UPDATE payment_methods SET payment_token = 'tok' WHERE member_id = ?", [memberId]);
    await encryptStoredCardOf(memberId);
    await executeDueScheduledEvents({ today: TODAY });
    expect(await event(eventId)).toMatchObject({ status: 'paid' });
  });

  it('the token never reaches a recorded provider error', async () => {
    const { memberId, eventId } = await setup({ amount: 64 });
    await db.query("UPDATE payment_methods SET payment_token = 'tok_secret_4688' WHERE member_id = ?", [memberId]);
    await encryptStoredCardOf(memberId);
    provider.throws = 'refused tok_secret_4688';
    await executeDueScheduledEvents({ today: TODAY });
    const { rows } = await db.query<any>('SELECT failure_message FROM payment_requests WHERE billing_event_id = ?', [eventId]);
    expect(rows).toHaveLength(1);
    expect(rows[0].failure_message).toContain('refused');
    expect(rows[0].failure_message).not.toContain('tok_secret_4688');
  });
});
