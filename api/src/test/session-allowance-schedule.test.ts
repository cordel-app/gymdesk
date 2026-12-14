// #4132 — a plan's renewing Session Benefit is charged on the Product Set's plan schedule, inside
// the billing window, never as one unscheduled event per projected renewal.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym } from './helpers';
import { createDraft } from '../api/product-sets';
import {
  activateWithEvents, materialiseScheduledEvents, addPlanSnapshotToProductSet,
} from '../api/product-set-configuration';
import { renewalsInPeriod } from '../domain/sessionBenefitFrequency';

let gymId: string;
const actor = { name: 'Test', type: 'staff' };
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}`;
const TODAY = new Date().toISOString().slice(0, 10);
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);

async function member(): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gymId, 'M', `sess-${uniq()}@example.com`]);
  return insertId;
}
async function sessionProduct(): Promise<number> {
  // A session Product sold on its own as a one-time purchase (`once`).
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, units, amount, currency, billing_frequency, status, availability, is_system)
     VALUES (?, ?, 'sessions', 1, 10, 'EUR', 'once', 'active', 'available', 0)`,
    [gymId, `Group Class-${uniq()}`]);
  return insertId;
}
async function planWithSession(productId: number, frequency: string, cadence: [number, string] = [1, 'month']) {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, 'active', 'public', '1')`, [gymId, `Sess-Plan-${uniq()}`]);
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, 50, '2020-01-01', 'active')`, [gymId, insertId]);
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, ?, ?)`, [gymId, insertId, cadence[0], cadence[1]]);
  await db.query(
    `INSERT INTO membership_plan_session (gym_id, membership_plan_id, product_id, quantity, action, frequency, mandatory)
     VALUES (?, ?, ?, 2, 'no_benefit', ?, 1)`, [gymId, insertId, productId, frequency]);
  return insertId;
}
async function activePlanSet(planId: number) {
  const set = await db.transaction(async (tx) => {
    const d = await createDraft(tx, { gymId, ownerMemberId: await member(), membershipPlanId: planId, startsAt: TODAY, actor });
    if (d.kind !== 'created') throw new Error(`expected created, got ${d.kind}`);
    await addPlanSnapshotToProductSet(tx, { gymId, productSetId: d.productSet.id, membershipPlanId: planId, membershipFeePrice: 50, startsAt: TODAY });
    return d.productSet;
  });
  const act = await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: set.id, today: TODAY }));
  expect(act.kind).toBe('ok');
  return set;
}
async function sessionLines(setId: number, productId: number) {
  const { rows } = await db.query<any>(
    `SELECT be.id, be.schedule_id AS event_schedule_id, be.billing_date, bl.schedule_id, bl.period_start, bl.period_end,
            bl.quantity, sch.schedule_key, sch.cadence_interval, sch.cadence_unit
       FROM billing_event_lines bl JOIN billing_events be ON be.id = bl.billing_event_id
       LEFT JOIN product_set_schedules sch ON sch.id = bl.schedule_id
      WHERE be.product_set_id = ? AND be.event_type = 'charge_created' AND bl.product_id = ?
      ORDER BY be.billing_date, be.id`, [setId, productId]);
  return rows.map((r: any) => ({ ...r, billing_date: iso(r.billing_date), quantity: Number(r.quantity) }));
}

beforeAll(async () => { gymId = await createTestGym('Session allowance schedule gym'); });
afterAll(async () => {
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('a renewing Session Benefit bills on the plan schedule (#4132)', () => {
  it('a weekly allowance on a monthly plan is charged only on the plan\'s billing dates, inside the window', async () => {
    const product = await sessionProduct();
    const set = await activePlanSet(await planWithSession(product, 'week'));
    const lines = await sessionLines(set.id, product);
    // Inside the window, not one event per projected weekly renewal.
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThanOrEqual(3);
    const { rows: fees } = await db.query<any>(
      `SELECT DISTINCT be.billing_date FROM billing_event_lines bl JOIN billing_events be ON be.id = bl.billing_event_id
        WHERE be.product_set_id = ? AND be.event_type = 'charge_created' AND bl.kind = 'membership_fee'`, [set.id]);
    const feeDates = new Set(fees.map((r: any) => iso(r.billing_date)));
    for (const l of lines) {
      // Filed under the plan's monthly schedule and consolidated into the plan's own event.
      expect(l.schedule_id).not.toBeNull();
      expect(`${l.cadence_interval} ${l.cadence_unit}`).toBe('1 month');
      expect(feeDates.has(l.billing_date)).toBe(true);
      // The weekly renewals of that billing period, two sessions each.
      const end = l.period_end ? iso(l.period_end) : null;
      if (end) expect(l.quantity).toBe(2 * renewalsInPeriod(TODAY, l.billing_date, end, 'week'));
    }
    // Maintenance (Sandbox and real) has nothing more to create.
    const sandbox = await db.transaction((tx) => materialiseScheduledEvents(tx, { gymId, productSetId: set.id, today: TODAY, simulate: true }));
    expect(sandbox.created).toBe(0);
    const { rows: unscheduled } = await db.query(
      `SELECT id FROM billing_events WHERE product_set_id = ? AND event_type = 'charge_created' AND schedule_id IS NULL`, [set.id]);
    expect(unscheduled.length).toBe(0);
  });

  it('a one-off (`once`) session allowance stays a single unscheduled charge', async () => {
    const product = await sessionProduct();
    const set = await activePlanSet(await planWithSession(product, 'once'));
    const lines = await sessionLines(set.id, product);
    expect(lines.length).toBeLessThanOrEqual(1);
    for (const l of lines) expect(l.schedule_id).toBeNull();
    const { rows } = await db.query<any>('SELECT billing_frequency FROM products WHERE id = ?', [product]);
    expect(rows[0].billing_frequency).toBe('once');
  });

  it('a 4-weekly grid allowance on a monthly plan bills on a 4-week grid schedule, inside the window', async () => {
    const product = await sessionProduct();
    const set = await activePlanSet(await planWithSession(product, 'four_weeks'));
    const lines = await sessionLines(set.id, product);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.length).toBeLessThanOrEqual(3);
    for (const l of lines) {
      expect(l.schedule_id).not.toBeNull();
      expect(`${l.cadence_interval} ${l.cadence_unit}`).toBe('4 week');
    }
    const sandbox = await db.transaction((tx) => materialiseScheduledEvents(tx, { gymId, productSetId: set.id, today: TODAY, simulate: true }));
    expect(sandbox.created).toBe(0);
  });
});
