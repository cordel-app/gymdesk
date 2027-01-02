// #3445 — the rolling window of future Scheduled Billing Events: each recurring schedule keeps its
// next two *positive* obligations persisted, at activation and through `POST /billing/maintain-window`.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, request } from './helpers';
import { createDraft } from '../api/product-sets';
import {
  activateWithEvents, addProductSetService, ensureSchedule, materialiseScheduledEvents, addPlanSnapshotToProductSet,
} from '../api/product-set-configuration';
import { allocateSchedule, cadenceForFrequency } from '../domain/scheduleAllocation';
import { maintainBillingWindow, MAX_WINDOW_PASSES } from '../api/billing-window-maintenance';

const SECRET = 'window-maintenance-secret';
let gymId: string;
const actor = { name: 'Test', type: 'staff' };
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);

async function member(): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'M', `win-${uniq()}@example.com`]);
  return insertId;
}
async function product(name: string, amount: number, billingFrequency: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, availability, is_system)
     VALUES (?, ?, 'fee', ?, 'EUR', ?, 'active', 'available', 0)`,
    [gymId, `${name}-${uniq()}`, amount, billingFrequency]);
  return insertId;
}
async function plan(price: number, free: number | null): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', ?, ?, 0, 0)`,
    [gymId, `Win-Plan-${uniq()}`, free, free ? 12 : null]);
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, ?, '2020-01-01', 'active')`, [gymId, insertId, price]);
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  return insertId;
}
async function planVersion(planId: number, price: number) {
  return db.transaction(async (tx) => {
    const d = await createDraft(tx, { gymId, ownerMemberId: await member(), startsAt: TODAY, actor });
    if (d.kind !== 'created') throw new Error(`expected created, got ${d.kind}`);
    await addPlanSnapshotToProductSet(tx, { gymId, productSetId: d.productSet.id, membershipPlanId: planId, membershipFeePrice: price, startsAt: TODAY });
    return d.productSet;
  });
}
/** A plan-less set holding one recurring line per given product, each on a schedule of its own cadence. */
async function servicesVersion(lines: Array<{ productId: number; frequency: string }>) {
  return db.transaction(async (tx) => {
    const d = await createDraft(tx, { gymId, ownerMemberId: await member(), startsAt: TODAY, actor });
    if (d.kind !== 'created') throw new Error('expected created');
    const existing: Array<{ id: number | null; key: string; cadence: any; anchorDate: string }> = [];
    for (const l of lines) {
      const cadence = cadenceForFrequency(l.frequency)!;
      const allocation = allocateSchedule({ cadence, purchaseDate: TODAY, schedules: existing as any });
      const key = allocation.kind === 'new' ? allocation.key : (allocation as any).key;
      const scheduleId = await ensureSchedule(tx, {
        gymId, productSetId: d.productSet.id, key, anchorDate: TODAY,
        cadenceInterval: cadence.interval, cadenceUnit: cadence.unit,
      });
      existing.push({ id: scheduleId, key, cadence, anchorDate: TODAY });
      await addProductSetService(tx, { gymId, productSetId: d.productSet.id, productId: l.productId, quantity: 1, startsAt: TODAY, scheduleId });
    }
    return d.productSet;
  });
}
/**
 * The set's Scheduled events. A schedule's prorated first stretch (a line joining between two grid
 * dates) is a stub, not a cycle, and holds no slot of the window (#2125 stage 9): `regular` leaves it out.
 */
async function scheduledEvents(setId: number, opts: { regular?: boolean } = {}) {
  const { rows } = await db.query<any>(
    `SELECT id, schedule_id, period_start, billing_date, amount FROM billing_events be
      WHERE product_set_id = ? AND event_type = 'charge_created'
        ${opts.regular ? 'AND NOT EXISTS (SELECT 1 FROM billing_event_lines l WHERE l.billing_event_id = be.id AND l.prorated_days IS NOT NULL)' : ''}
      ORDER BY billing_date, id`, [setId]);
  return rows.map((r: any) => ({ ...r, amount: Number(r.amount), period_start: iso(r.period_start), billing_date: iso(r.billing_date) }));
}
const maintain = () => request.post('/billing/maintain-window').set('x-internal-secret', SECRET);

beforeAll(async () => {
  process.env.INTERNAL_JOBS_SECRET = SECRET;
  gymId = await createTestGym('Billing window gym');
});
afterAll(async () => {
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('the rolling window counts only positive cycles (#3445)', () => {
  it('scans past free periods to persist two positive obligations on activation', async () => {
    const set = await planVersion(await plan(50, 3), 50);
    const act = await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: set.id, today: TODAY }));
    expect(act.kind).toBe('ok');
    const events = await scheduledEvents(set.id, { regular: true });
    expect(events.map((e) => e.amount)).toEqual([50, 50]);
    // The three free months are skipped: the first positive charge is three months out.
    expect(events[0].billing_date > TODAY).toBe(true);
    const { rows: zero } = await db.query('SELECT id FROM billing_events WHERE product_set_id = ? AND amount <= 0', [set.id]);
    expect(zero.length).toBe(0);
  });

  it('the window is the set\'s: two distinct positive dates across a yearly and a four-weekly line (stage 2)', async () => {
    const insurance = await product('Insurance', 30, 'year');
    const locker = await product('Locker', 12, 'four_weeks');
    const set = await servicesVersion([{ productId: insurance, frequency: 'year' }, { productId: locker, frequency: 'four_weeks' }]);
    await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: set.id, today: TODAY }));
    const events = await scheduledEvents(set.id);
    // Two dates in total, not two per schedule: the yearly line's first year (today, with the
    // locker's prorated first stretch consolidated into it) and the locker's next grid date; the
    // locker's later cycles and the second year wait until the window advances.
    const dates = [...new Set(events.map((e) => e.billing_date))];
    expect(dates.length).toBe(2);
    expect(events.length).toBe(2);
    const { rows: yearly } = await db.query<any>(
      `SELECT bl.billing_event_id FROM billing_event_lines bl JOIN billing_events be ON be.id = bl.billing_event_id
        WHERE be.product_set_id = ? AND bl.product_id = ?`, [set.id, insurance]);
    expect(yearly.length).toBe(1);
    const periods = events.map((e) => `${e.schedule_id}|${e.period_start}`);
    expect(new Set(periods).size).toBe(periods.length);
  });

  it('consolidates two schedules owing on one date into ONE event, each line keeping its schedule (stage 2)', async () => {
    const towel = await product('Towel', 9, 'month');
    const parking = await product('Parking', 15, 'month');
    // Two monthly lines on two schedules of their own: both bill on the 1st.
    const set = await db.transaction(async (tx) => {
      const d = await createDraft(tx, { gymId, ownerMemberId: await member(), startsAt: TODAY, actor });
      if (d.kind !== 'created') throw new Error('expected created');
      for (const [key, productId] of [['towel', towel], ['parking', parking]] as const) {
        const scheduleId = await ensureSchedule(tx, {
          gymId, productSetId: d.productSet.id, key, anchorDate: TODAY, cadenceInterval: 1, cadenceUnit: 'month',
        });
        await addProductSetService(tx, { gymId, productSetId: d.productSet.id, productId, quantity: 1, startsAt: TODAY, scheduleId });
      }
      return d.productSet;
    });
    await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: set.id, today: TODAY }));
    const events = await scheduledEvents(set.id, { regular: true });
    expect(events.length).toBe(2);
    expect(new Set(events.map((e) => e.billing_date)).size).toBe(2);
    for (const e of events) {
      expect(e.amount).toBe(24);
      const { rows: lines } = await db.query<any>(
        'SELECT schedule_id, period_start, amount FROM billing_event_lines WHERE billing_event_id = ? ORDER BY id', [e.id]);
      expect(lines.length).toBe(2);
      expect(new Set(lines.map((l: any) => Number(l.schedule_id))).size).toBe(2);
      for (const l of lines) expect(iso(l.period_start)).toBe(e.billing_date);
    }
    // Repeated maintenance creates neither a second event nor a separate one for the other schedule.
    const again = await db.transaction((tx) => materialiseScheduledEvents(tx, { gymId, productSetId: set.id, today: TODAY }));
    expect(again.created).toBe(0);
    expect((await scheduledEvents(set.id, { regular: true })).length).toBe(2);
  });

  it('a repeated activation or materialisation creates nothing twice', async () => {
    const set = await planVersion(await plan(40, 1), 40);
    await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: set.id, today: TODAY }));
    const before = await scheduledEvents(set.id);
    const again = await db.transaction((tx) => materialiseScheduledEvents(tx, { gymId, productSetId: set.id, today: TODAY }));
    expect(again.created).toBe(0);
    expect(await scheduledEvents(set.id)).toEqual(before);
  });
});

describe('POST /billing/maintain-window (#3445)', () => {
  it('answers 401 without the internal secret', async () => {
    expect((await request.post('/billing/maintain-window')).status).toBe(401);
    expect((await request.post('/billing/maintain-window').set('x-internal-secret', 'nope')).status).toBe(401);
  });

  it('replenishes a window that ran short, keeps attempted events, and is idempotent under concurrency', async () => {
    const set = await planVersion(await plan(60, 0), 60);
    await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: set.id, today: TODAY }));
    const full = await scheduledEvents(set.id, { regular: true });
    expect(full.length).toBe(2);
    // The first obligation has an attempt (it was charged); the second disappeared (a window that ran short).
    await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, amount, status, source, billing_event_id, method)
       SELECT gym_id, member_id, amount, 'completed', 'billing_run', id, 'provider' FROM billing_events WHERE id = ?`,
      [full[0].id]);
    await db.query('DELETE FROM billing_events WHERE id = ?', [full[1].id]);

    const [a, b] = await Promise.all([maintain(), maintain()]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(a.body.events_created + b.body.events_created).toBeGreaterThanOrEqual(1);
    expect(a.body.failures).toBe(0);

    // #4920: the paid one is no scheduled event, so the two dates after it are both scheduled.
    const after = await scheduledEvents(set.id, { regular: true });
    expect(after.map((e) => e.amount)).toEqual([60, 60, 60]);
    expect(after[0].id).toBe(full[0].id); // the attempted event is untouched
    const periods = after.map((e) => `${e.schedule_id}|${e.period_start}`);
    expect(new Set(periods).size).toBe(periods.length);

    const res = await maintain();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ run_date: TODAY, failures: 0 });
    expect((await scheduledEvents(set.id, { regular: true })).length).toBe(3);
    // It never charges: no new payment request was written for the set.
    const { rows: reqs } = await db.query(
      'SELECT id FROM payment_requests WHERE billing_event_id IN (SELECT id FROM billing_events WHERE product_set_id = ?)', [set.id]);
    expect(reqs.length).toBe(1);
  });

  it('reports each set\'s target status: replenished, then at target on the next run (#3444)', async () => {
    const set = await planVersion(await plan(35, 0), 35);
    await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: set.id, today: TODAY }));
    const full = await scheduledEvents(set.id, { regular: true });
    await db.query('DELETE FROM billing_events WHERE id = ?', [full[1].id]);

    const first = await maintain();
    expect(first.status).toBe(200);
    expect(first.body.target_events).toBe(2);
    const mine = first.body.product_sets.find((p: any) => p.product_set_id === set.id);
    expect(mine).toMatchObject({ status: 'replenished', events_created: 1 });
    expect(mine.future_events).toBeGreaterThanOrEqual(2);

    const second = await maintain();
    expect(second.status).toBe(200);
    expect(second.body.product_sets.find((p: any) => p.product_set_id === set.id))
      .toMatchObject({ status: 'at_target', events_created: 0 });
    expect(second.body.product_sets_at_target).toBeGreaterThanOrEqual(1);
  });

  it('reports a contract owing fewer than two future obligations as a legitimate shortfall (#3444)', async () => {
    const locker = await product('ShortLocker', 18, 'month');
    const set = await servicesVersion([{ productId: locker, frequency: 'month' }]);
    // The line ends today: whatever the calendar date, at most one obligation (today's) is left
    // within its contract. (Ending it N days out is date-dependent: a monthly line that crosses
    // the 1st owes two dates.)
    const ends = TODAY;
    await db.query(
      `UPDATE product_periodical_snapshots SET ends_at = ?
        WHERE id IN (SELECT product_periodical_snapshot_id FROM product_set_periodical_snapshots WHERE product_set_id = ?)`,
      [ends, set.id]);
    await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: set.id, today: TODAY }));

    const res = await maintain();
    expect(res.status).toBe(200);
    const mine = res.body.product_sets.find((p: any) => p.product_set_id === set.id);
    expect(mine.status).toBe('shortfall');
    expect(mine.reason).toBe('fewer_future_obligations');
    expect(mine.future_events).toBe(mine.planned_events);
    expect(mine.future_events).toBeLessThan(2);
    expect(res.body.product_sets_shortfall).toBeGreaterThanOrEqual(1);
  });

  it('leaves a superseded set alone', async () => {
    const set = await planVersion(await plan(25, 0), 25);
    await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: set.id, today: TODAY }));
    await db.query("UPDATE product_sets SET status = 'superseded' WHERE id = ?", [set.id]);
    await db.query('DELETE FROM billing_events WHERE product_set_id = ?', [set.id]);
    expect((await maintain()).status).toBe(200);
    expect((await scheduledEvents(set.id)).length).toBe(0);
  });
});

/** What happened to one of the set's events since it was scheduled, as the ledger records it. */
type Fate = 'paid' | 'waived' | 'failed' | 'pending' | 'overdue' | 'cancelled';
async function settleAs(eventId: number, fate: Fate): Promise<void> {
  if (fate === 'overdue' || fate === 'cancelled') {
    await db.query(`UPDATE billing_events SET ${fate}_at = UTC_TIMESTAMP() WHERE id = ?`, [eventId]);
    return;
  }
  const [status, method] = fate === 'waived' ? ['completed', 'waive'] : [fate === 'paid' ? 'completed' : fate, 'provider'];
  await db.query(
    `INSERT INTO payment_requests (gym_id, member_id, amount, status, source, billing_event_id, method)
     SELECT gym_id, member_id, amount, ?, 'billing_run', id, ? FROM billing_events WHERE id = ?`, [status, method, eventId]);
}
/** The set's obligations (no prorated stretch), with their persisted status. */
async function ledger(setId: number) {
  const { rows } = await db.query<any>(
    `SELECT be.id, be.status, be.schedule_id, be.period_start, be.amount FROM billing_events be
      WHERE be.product_set_id = ? AND be.event_type = 'charge_created'
        AND NOT EXISTS (SELECT 1 FROM billing_event_lines l WHERE l.billing_event_id = be.id AND l.prorated_days IS NOT NULL)
      ORDER BY be.billing_date, be.id`, [setId]);
  return rows.map((r: any) => ({
    id: Number(r.id), status: r.status as string, schedule: Number(r.schedule_id), date: iso(r.period_start), amount: Number(r.amount),
  }));
}
const activated = async (price: number) => {
  const set = await planVersion(await plan(price, 0), price);
  await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: set.id, today: TODAY }));
  return set;
};
const reportOf = (body: any, setId: number) => body.product_sets.find((p: any) => p.product_set_id === setId);
const expectNoDuplicates = (rows: Array<{ schedule: number; date: string }>) =>
  expect(new Set(rows.map((r) => `${r.schedule}|${r.date}`)).size).toBe(rows.length);

describe('the window is two events whose status is scheduled (#4920)', () => {
  it('fills a set that holds no scheduled event with two', async () => {
    const set = await activated(41);
    await db.query('DELETE FROM billing_events WHERE product_set_id = ?', [set.id]);
    const res = await maintain();
    expect(res.status).toBe(200);
    expect((await ledger(set.id)).map((e) => e.status)).toEqual(['scheduled', 'scheduled']);
    expect(reportOf(res.body, set.id)).toMatchObject({ status: 'replenished', attempts: 1, held_by_status: {} });
  });

  it.each(['paid', 'waived', 'failed', 'pending', 'overdue', 'cancelled'] as const)(
    'a %s event is no substitute: it stays as it is and the next obligation is scheduled', async (fate) => {
      const set = await activated(42);
      const [first, second] = await ledger(set.id);
      await settleAs(first.id, fate);

      const res = await maintain();
      expect(res.status).toBe(200);
      const after = await ledger(set.id);
      expect(after.map((e) => e.status)).toEqual([fate, 'scheduled', 'scheduled']);
      // The held obligation is neither rewritten nor charged again; the scheduled one is kept.
      expect(after[0]).toEqual({ ...first, status: fate });
      expect(after[1]).toEqual(second);
      expect(after[2].date > second.date).toBe(true);
      expectNoDuplicates(after);
      const mine = reportOf(res.body, set.id);
      expect(mine).toMatchObject({ status: 'replenished', future_events: mine.planned_events, events_created: 1, held_by_status: { [fate]: 1 } });
      expect(mine.scheduled_events).toBeGreaterThanOrEqual(2);

      const again = await maintain();
      expect(reportOf(again.body, set.id)).toMatchObject({ status: 'at_target', events_created: 0 });
      expect(await ledger(set.id)).toEqual(after);
    });

  it('goes past several held obligations, and concurrent runs still write each period once', async () => {
    const set = await activated(43);
    const [first, second] = await ledger(set.id);
    await settleAs(first.id, 'paid');
    await settleAs(second.id, 'failed');
    const runs = await Promise.all([maintain(), maintain(), maintain()]);
    expect(runs.map((r) => r.status)).toEqual([200, 200, 200]);
    const after = await ledger(set.id);
    expect(after.map((e) => e.status)).toEqual(['paid', 'failed', 'scheduled', 'scheduled']);
    expectNoDuplicates(after);
    const { rows: requests } = await db.query(
      `SELECT pr.id FROM payment_requests pr JOIN billing_events be ON be.id = pr.billing_event_id
        WHERE be.product_set_id = ?`, [set.id]);
    expect(requests.length).toBe(2); // the two attempts of the setup: maintenance makes none
  });

  it('activation itself leaves two scheduled events when the initial payment covers the first period', async () => {
    const set = await planVersion(await plan(44, 0), 44);
    const act = () => db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: set.id, today: TODAY }));
    await act();
    const [first] = await ledger(set.id);
    await db.query('DELETE FROM billing_events WHERE product_set_id = ?', [set.id]);
    await db.query(
      `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, schedule_id, period_start, billing_date)
       SELECT gym_id, owner_member_id, 'payment_recorded', 'customer', 44, id, ?, ?, ? FROM product_sets WHERE id = ?`,
      [first.schedule, first.date, first.date, set.id]);
    await db.transaction((tx) => materialiseScheduledEvents(tx, { gymId, productSetId: set.id, today: TODAY }));
    const after = await ledger(set.id);
    expect(after.map((e) => e.status)).toEqual(['scheduled', 'scheduled']);
    expect(after.every((e) => e.date > first.date)).toBe(true);
  });

  it('an expired checkout billed nothing: the period it was filed under is scheduled, and it stays as history', async () => {
    const set = await activated(45);
    const [first] = await ledger(set.id);
    await db.query('DELETE FROM billing_events WHERE id = ?', [first.id]);
    const { insertId: checkout } = await db.query(
      `INSERT INTO billing_events (gym_id, member_id, event_type, source, amount, product_set_id, schedule_id, period_start,
          billing_date, cancelled_at, expired_at)
       SELECT gym_id, owner_member_id, 'payment_recorded', 'customer', 45, id, ?, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP()
         FROM product_sets WHERE id = ?`, [first.schedule, first.date, first.date, set.id]);
    await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, amount, status, source, billing_event_id, method)
       SELECT gym_id, member_id, amount, 'expired_24h', 'customer', id, 'provider' FROM billing_events WHERE id = ?`, [checkout]);

    const res = await maintain();
    expect(res.status).toBe(200);
    const after = await ledger(set.id);
    expect(after.map((e) => e.status)).toEqual(['scheduled', 'scheduled']);
    expect(after[0]).toMatchObject({ date: first.date, schedule: first.schedule, amount: 45 });
    const { rows } = await db.query<any>('SELECT status, amount FROM billing_events WHERE id = ?', [checkout]);
    expect(rows[0].status).toBe('expired_24h');
  });

  it('keeps consolidating: the date after a failed one is ONE event with every line', async () => {
    const towel = await product('Towel4920', 9, 'month');
    const parking = await product('Parking4920', 15, 'month');
    const set = await db.transaction(async (tx) => {
      const d = await createDraft(tx, { gymId, ownerMemberId: await member(), startsAt: TODAY, actor });
      if (d.kind !== 'created') throw new Error('expected created');
      for (const [key, productId] of [['towel', towel], ['parking', parking]] as const) {
        const scheduleId = await ensureSchedule(tx, {
          gymId, productSetId: d.productSet.id, key, anchorDate: TODAY, cadenceInterval: 1, cadenceUnit: 'month',
        });
        await addProductSetService(tx, { gymId, productSetId: d.productSet.id, productId, quantity: 1, startsAt: TODAY, scheduleId });
      }
      return d.productSet;
    });
    await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: set.id, today: TODAY }));
    await settleAs((await ledger(set.id))[0].id, 'failed');
    expect((await maintain()).status).toBe(200);
    const after = await ledger(set.id);
    expect(after.map((e) => [e.status, e.amount])).toEqual([['failed', 24], ['scheduled', 24], ['scheduled', 24]]);
    const { rows: lines } = await db.query<any>(
      'SELECT schedule_id FROM billing_event_lines WHERE billing_event_id = ?', [after[2].id]);
    expect(new Set(lines.map((l: any) => Number(l.schedule_id))).size).toBe(2);
  });

  it('a contract whose last obligation is paid is a shortfall, not a failure', async () => {
    const set = await activated(46);
    const [first, second] = await ledger(set.id);
    // Everything due before the contract's last date is paid, the prorated stretch of a mid-month start included.
    for (const e of await scheduledEvents(set.id)) if (e.billing_date <= first.date) await settleAs(e.id, 'paid');
    await db.query(
      `UPDATE plan_snapshots SET ends_at = ?
        WHERE id IN (SELECT plan_snapshot_id FROM product_set_plan_snapshots WHERE product_set_id = ?)`, [second.date, set.id]);
    const res = await maintain();
    expect(res.status).toBe(200);
    expect(reportOf(res.body, set.id)).toMatchObject({
      status: 'shortfall', reason: 'fewer_future_obligations', events_created: 0, scheduled_events: 1,
    });
    expect(reportOf(res.body, set.id).held_by_status.paid).toBeGreaterThanOrEqual(1);
    expect((await ledger(set.id)).map((e) => e.status)).toEqual(['paid', 'scheduled']);
  });
});

describe('a set below target after an error is reconciled (#4920)', () => {
  // A lock conflict cannot be produced on demand: the set's insert is refused at the transaction
  // boundary with the error MySQL gives, and everything else runs for real.
  // `params[6]` is the insert's `product_set_id`.
  async function refusingInserts<T>(setId: number, code: string, times: number, fn: () => Promise<T>): Promise<T> {
    const original = db.transaction.bind(db);
    let left = times;
    const spy = vi.spyOn(db, 'transaction').mockImplementation((work: any) => original((tx) => work({
      query: (sql: string, params?: any[]) => {
        if (left > 0 && /^\s*INSERT INTO billing_events\b/.test(sql) && params?.[6] === setId) {
          left -= 1;
          return Promise.reject(Object.assign(new Error(code), { code, sqlState: '40001' }));
        }
        return tx.query(sql, params);
      },
    })));
    try { return await fn(); } finally { spy.mockRestore(); }
  }
  const emptied = async (price: number) => {
    const set = await activated(price);
    await db.query('DELETE FROM billing_events WHERE product_set_id = ?', [set.id]);
    return set;
  };

  it('a deadlock is retried in the same run and the set ends with its two events', async () => {
    const set = await emptied(51);
    const result = await refusingInserts(set.id, 'ER_LOCK_DEADLOCK', 1, () => maintainBillingWindow(TODAY));
    expect(result).toMatchObject({ failures: 0, product_sets_retried: 1, product_sets_recovered: 1 });
    expect(reportOf(result, set.id)).toMatchObject({ status: 'replenished', attempts: 2 });
    expect(result.metrics.failed).toBe(0);
    expect((await ledger(set.id)).map((e) => e.status)).toEqual(['scheduled', 'scheduled']);
  });

  it('a recoverable error that persists is reported with its reason, and the other sets are completed', async () => {
    const stuck = await emptied(52);
    const other = await emptied(53);
    const result = await refusingInserts(stuck.id, 'ER_LOCK_DEADLOCK', Infinity, () => maintainBillingWindow(TODAY));
    expect(result).toMatchObject({ failures: 1, product_sets_retried: 1, product_sets_recovered: 0 });
    expect(reportOf(result, stuck.id)).toMatchObject({
      status: 'failed', reason: 'recoverable_error', attempts: MAX_WINDOW_PASSES, scheduled_events: 0,
    });
    expect(await ledger(stuck.id)).toEqual([]);
    expect((await ledger(other.id)).length).toBe(2);
  });

  it('any other error is not retried', async () => {
    const set = await emptied(54);
    const result = await refusingInserts(set.id, 'ER_BAD_FIELD_ERROR', Infinity, () => maintainBillingWindow(TODAY));
    expect(result).toMatchObject({ failures: 1, product_sets_retried: 0 });
    expect(reportOf(result, set.id)).toMatchObject({ status: 'failed', reason: 'error', attempts: 1 });
  });
});
