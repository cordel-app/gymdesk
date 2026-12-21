// Tests for payments-dashboard.ts router (#674, #4453)
//
// GET /payments/dashboard/summary returns the Payments Dashboard's three money
// cards in one round trip (#4453): scheduled next month, failed / overdue, and
// collected last month — each a sum and a count over the persisted Billing
// Events the Billing Events list shows. GET /payments/dashboard/member-debt
// ranks the members owing failed or overdue obligations.
//
// Every scenario gets its own gym so the counts asserted are exact — the cards
// are gym-wide totals, not a filtered list.

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { invalidateFeatureFlagsCache } from '../infra/featureFlags';
import { countScheduledInWindow, monthWindows } from '../api/payments-dashboard';
import { todayInZone } from '../domain/homeDashboard';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request, ensureTestProductSet, seedScheduledEvent, legacyAssignmentQuery } from './helpers';

const PATH = '/payments/dashboard/summary';

interface Kpi { amount: number; count: number }
interface Summary {
  next_month_start: string;
  next_month_end: string;
  previous_month_start: string;
  previous_month_end: string;
  scheduled_next_month: Kpi;
  failed_overdue: Kpi;
  successful_previous_month: Kpi;
  current_month_start: string;
  current_month_end: string;
  billed_current_month: Kpi;
  drilldown_statuses: Record<
    'scheduled_next_month' | 'failed_overdue' | 'successful_previous_month' | 'billed_current_month', string[]
  >;
}

// The month boundaries are computed the same way the router computes them
// rather than hardcoded, so the file keeps passing in every calendar month.
const W = monthWindows(new Date().toISOString().slice(0, 10));

let gymId: string;

// ── Local setup helpers ──────────────────────────────────────────────────────

const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

async function createMember(gym: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'PD Test Member', ?)`,
    [gym, `pd-${uniq()}@test.com`],
  );
  return insertId;
}

async function getChargeTypeId(code = 'membership_fee'): Promise<number> {
  const { rows } = await db.query<{ id: number }>('SELECT id FROM charge_types WHERE code = ?', [code]);
  return rows[0].id;
}

async function createPlan(gym: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status)
     VALUES (?, ?, 'active', 'staff_only')`,
    [gym, `PD-Plan-${uniq()}`],
  );
  return insertId;
}

async function createUserMembership(
  gym: string,
  memberId: number,
  planId: number,
  nextBillingDate: string | null = null,
  status: 'active' | 'paused' | 'cancelled' | 'expired' = 'active',
): Promise<number> {
  const { insertId } = await legacyAssignmentQuery(
    `INSERT INTO user_memberships
       (gym_id, member_id, membership_plan_id, status, starts_at, base_price)
     VALUES (?, ?, ?, ?, '2000-01-01', '49.00')`,
    [gym, memberId, planId, status],
  );
  // #1325 PR 3c: what is scheduled is the member's ProductSet's persisted event.
  if (nextBillingDate && status === 'active') await seedScheduledEvent(gym, memberId, insertId, nextBillingDate, 49);
  return insertId;
}

/** A member + plan + active membership, the parents every transaction row needs. */
async function createBillableMember(gym: string): Promise<{ memberId: number; userMembershipId: number }> {
  const memberId = await createMember(gym);
  const planId = await createPlan(gym);
  const userMembershipId = await createUserMembership(gym, memberId, planId);
  return { memberId, userMembershipId };
}

const get = (gym: string) =>
  request.get(PATH).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

async function summary(gym: string): Promise<Summary> {
  const res = await get(gym);
  expect(res.status).toBe(200);
  return res.body as Summary;
}

/** A fresh gym the test user administers, so each scenario's totals stand alone. */
async function freshGym(name: string): Promise<string> {
  const gym = await createTestGym(name);
  await createTestMembership(gym, 'admin');
  return gym;
}

beforeAll(async () => {
  gymId = await freshGym('Payments Dashboard Gym');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

// ── Auth ─────────────────────────────────────────────────────────────────────

describe('GET /payments/dashboard/summary — auth', () => {
  it('returns 401 without auth', async () => {
    const res = await request.get(PATH).set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it('returns 403 when the user has no membership in the requested gym', async () => {
    const otherGym = await createTestGym('PD No Membership Gym');
    const res = await get(otherGym);
    expect(res.status).toBe(403);
  });

  it('returns 403 for a role with no PAYMENTS access', async () => {
    const gym = await createTestGym('PD Nutritionist Gym');
    await createTestMembership(gym, 'nutritionist');
    const res = await get(gym);
    expect(res.status).toBe(403);
  });

  it('returns 200 for a read-only PAYMENTS role', async () => {
    const gym = await createTestGym('PD Accountant Gym');
    await createTestMembership(gym, 'accountant');
    const res = await get(gym);
    expect(res.status).toBe(200);
    expect(typeof res.body.failed_overdue.amount).toBe('number');
  });
});

// ── Feature flag ─────────────────────────────────────────────────────────────

// The Dashboard has its own `payments.dashboard` key (migration 171) so it can
// be switched off on its own. Superadmins bypass flags entirely, so the caller
// here is a plain gym admin.
describe('GET /payments/dashboard/summary — feature flag', () => {
  const KEY = 'payments.dashboard';
  let original: number | undefined;

  beforeAll(async () => {
    const { rows } = await db.query<{ enabled: number }>(
      'SELECT enabled FROM feature_flags WHERE feature_key = ?',
      [KEY],
    );
    original = rows[0]?.enabled;
  });

  afterEach(async () => {
    if (original !== undefined) {
      await db.query('UPDATE feature_flags SET enabled = ? WHERE feature_key = ?', [original, KEY]);
    }
    invalidateFeatureFlagsCache();
  });

  // Without this, a renamed or unseeded key would make the case below pass
  // vacuously — an absent flag row counts as enabled.
  it('seeds the payments.dashboard flag', () => {
    expect(original).toBe(1);
  });

  it('returns 403 when payments.dashboard is switched off', async () => {
    await db.query('UPDATE feature_flags SET enabled = 0 WHERE feature_key = ?', [KEY]);
    invalidateFeatureFlagsCache();
    expect((await get(gymId)).status).toBe(403);
  });

  it('serves the Dashboard again once the flag is back on', async () => {
    expect((await get(gymId)).status).toBe(200);
  });
});

// ── Happy path ───────────────────────────────────────────────────────────────

// ── #4453: the three money cards ─────────────────────────────────────────────

/** A DATE comfortably inside next calendar month. */
const nextMonthDay = () => `${W.nextMonthStart.slice(0, 8)}15`;
/** A DATE comfortably inside the previous calendar month. */
const lastMonthDay = () => `${W.previousMonthStart.slice(0, 8)}15`;

/** An obligation with its billing date and amount pinned; the fixture syncs its status. */
async function insertObligation(
  gym: string, memberId: number, billingDate: string, amount: string,
  opts: { eventType?: string; overdue?: boolean; cancelled?: boolean } = {},
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, product_set_id, event_type, charge_type_id, source, amount,
                                 billing_date, overdue_at, cancelled_at)
     VALUES (?, ?, ?, ?, ?, 'system', ?, ?, ${opts.overdue ? 'NOW()' : 'NULL'}, ${opts.cancelled ? 'NOW()' : 'NULL'})`,
    [gym, memberId, opts.eventType === 'product_purchase' ? null : await ensureTestProductSet(gym, memberId),
      opts.eventType ?? 'charge_created', await getChargeTypeId(), amount, billingDate],
  );
  return Number(insertId);
}

async function insertAttempt(
  gym: string, eventId: number, memberId: number, userMembershipId: number,
  status: 'completed' | 'failed' | 'pending', amount: string,
): Promise<void> {
  await db.query(
    `INSERT INTO payment_requests
       (gym_id, anchor_plan_snapshot_id, member_id, amount, currency, charge_type_id,
        status, provider, provider_order, page_token, page_token_expires, source, billing_event_id)
     VALUES (?, ?, ?, ?, 'EUR', ?, ?, 'monei', UUID(), UUID(), DATE_ADD(NOW(), INTERVAL 10 MINUTE), 'billing_run', ?)`,
    [gym, userMembershipId, memberId, amount, await getChargeTypeId(), status, eventId],
  );
}

async function persistedStatus(eventId: number): Promise<string | null> {
  const { rows } = await db.query<{ status: string | null }>('SELECT status FROM billing_events WHERE id = ?', [eventId]);
  return rows[0]?.status ?? null;
}

describe('GET /payments/dashboard/summary — money cards (#4453)', () => {
  let gym: string;
  let ids: Record<string, number>;

  // In one gym:
  //   scheduled next month: 30.00 + 20.50               → 50.50 over 2
  //   scheduled this month and two months out           → not next month
  //   failed (any date) 40.00 + overdue 9.99            → 49.99 over 2
  //   cancelled failed event, failed one-time purchase  → in no card
  //   paid last month: collected 25.00 and 15.00         → 40.00 over 2
  //   paid this month                                    → not last month
  beforeAll(async () => {
    gym = await freshGym('PD Money Gym');
    const { memberId, userMembershipId } = await createBillableMember(gym);
    ids = {
      next1: await insertObligation(gym, memberId, nextMonthDay(), '30.00'),
      next2: await insertObligation(gym, memberId, W.nextMonthEnd, '20.50'),
      thisMonth: await insertObligation(gym, memberId, W.currentMonthEnd, '99.00'),
      later: await insertObligation(gym, memberId, `${monthWindows(W.nextMonthEnd).nextMonthStart.slice(0, 8)}10`, '99.00'),
      failed: await insertObligation(gym, memberId, lastMonthDay(), '40.00'),
      overdue: await insertObligation(gym, memberId, lastMonthDay(), '9.99', { overdue: true }),
      cancelled: await insertObligation(gym, memberId, lastMonthDay(), '77.00', { cancelled: true }),
      purchase: await insertObligation(gym, memberId, lastMonthDay(), '66.00', { eventType: 'product_purchase' }),
      paid1: await insertObligation(gym, memberId, lastMonthDay(), '25.00'),
      paid2: await insertObligation(gym, memberId, W.previousMonthStart, '15.00'),
      paidNow: await insertObligation(gym, memberId, W.currentMonthStart, '88.00'),
    };
    await insertAttempt(gym, ids.failed, memberId, userMembershipId, 'failed', '40.00');
    await insertAttempt(gym, ids.cancelled, memberId, userMembershipId, 'failed', '77.00');
    await insertAttempt(gym, ids.purchase, memberId, userMembershipId, 'failed', '66.00');
    await insertAttempt(gym, ids.paid1, memberId, userMembershipId, 'failed', '25.00');
    await insertAttempt(gym, ids.paid1, memberId, userMembershipId, 'completed', '25.00');
    await insertAttempt(gym, ids.paid2, memberId, userMembershipId, 'completed', '15.00');
    await insertAttempt(gym, ids.paidNow, memberId, userMembershipId, 'completed', '88.00');
  });

  it('seeds the statuses the cards read', async () => {
    expect(await persistedStatus(ids.next1)).toBe('scheduled');
    expect(await persistedStatus(ids.failed)).toBe('failed');
    expect(await persistedStatus(ids.overdue)).toBe('overdue');
    expect(await persistedStatus(ids.paid1)).toBe('paid');
  });

  it('reports the next and previous calendar months it counted over', async () => {
    const body = await summary(gym);
    expect(body.next_month_start).toBe(W.nextMonthStart);
    expect(body.next_month_end).toBe(W.nextMonthEnd);
    expect(body.previous_month_start).toBe(W.previousMonthStart);
    expect(body.previous_month_end).toBe(W.previousMonthEnd);
  });

  it('sums the obligations still scheduled next month, and counts them', async () => {
    expect((await summary(gym)).scheduled_next_month).toEqual({ amount: 50.5, count: 2 });
  });

  it('sums every failed or overdue obligation, never a cancelled one or a purchase', async () => {
    expect((await summary(gym)).failed_overdue).toEqual({ amount: 49.99, count: 2 });
  });

  it('sums the money collected on last month\'s paid events', async () => {
    expect((await summary(gym)).successful_previous_month).toEqual({ amount: 40, count: 2 });
  });

  it('names the statuses each card opens the Billing Events list with', async () => {
    const body = await summary(gym);
    expect(body.drilldown_statuses.scheduled_next_month).toEqual(['scheduled']);
    expect([...body.drilldown_statuses.failed_overdue].sort()).toEqual(['failed', 'overdue']);
    expect(body.drilldown_statuses.successful_previous_month).toContain('paid');
  });

  it('reconciles with the Billing Events list it opens', async () => {
    const list = async (q: string) => {
      const res = await request.get(`/payments/billing-events?${q}&limit=100`)
        .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
      expect(res.status).toBe(200);
      return res.body.items as { amount: string }[];
    };
    const body = await summary(gym);
    const scheduled = await list(`from=${W.nextMonthStart}&to=${W.nextMonthEnd}&status=scheduled`);
    expect(scheduled.length).toBe(body.scheduled_next_month.count);
    const problems = await list('status=failed,overdue');
    // The list also shows the failed one-time purchase; the card counts obligations only.
    expect(problems.length).toBe(body.failed_overdue.count + 1);
    const paid = await list(`from=${W.previousMonthStart}&to=${W.previousMonthEnd}&status=${body.drilldown_statuses.successful_previous_month.join(',')}`);
    expect(paid.length).toBe(body.successful_previous_month.count);
  });

  it('answers zeroes for a gym with nothing billed', async () => {
    const body = await summary(await freshGym('PD Empty Gym'));
    expect(body.scheduled_next_month).toEqual({ amount: 0, count: 0 });
    expect(body.failed_overdue).toEqual({ amount: 0, count: 0 });
    expect(body.successful_previous_month).toEqual({ amount: 0, count: 0 });
  });

  it("never counts another gym's events", async () => {
    const other = await freshGym('PD Money Other Gym');
    const body = await summary(other);
    expect(body.failed_overdue.count).toBe(0);
    expect(body.successful_previous_month.count).toBe(0);
  });
});

// ── #4670: Billed this month ─────────────────────────────────────────────────

describe('GET /payments/dashboard/summary — billed this month (#4670)', () => {
  let gym: string;
  let memberId: number;
  let ids: Record<string, number>;

  /** A DATE comfortably inside the current calendar month. */
  const thisMonthDay = () => `${W.currentMonthStart.slice(0, 8)}15`;

  // The gym runs on UTC here so its month is the chart's (which counts UTC months):
  //   scheduled this month 30.00, failed this month 12.50       → owed, due this month
  //   paid this month, due this month: collected 20.00           → collected
  //   paid this month for last month's debt                      → not this month's billing
  //   scheduled next month, failed last month, cancelled/waived   → in neither
  //                                                       total → 30 + 12.5 + 20 = 62.50 over 3
  beforeAll(async () => {
    gym = await freshGym('PD Billed This Month Gym');
    await db.query(`UPDATE gyms SET time_zone = 'UTC' WHERE id = ?`, [gym]);
    const billable = await createBillableMember(gym);
    memberId = billable.memberId;
    const { userMembershipId } = billable;
    ids = {
      scheduled: await insertObligation(gym, memberId, thisMonthDay(), '30.00'),
      failed: await insertObligation(gym, memberId, W.currentMonthStart, '12.50'),
      paidNow: await insertObligation(gym, memberId, W.currentMonthStart, '20.00'),
      paidOld: await insertObligation(gym, memberId, lastMonthDay(), '55.00'),
      next: await insertObligation(gym, memberId, nextMonthDay(), '44.00'),
      lastFailed: await insertObligation(gym, memberId, W.previousMonthEnd, '33.00'),
      cancelled: await insertObligation(gym, memberId, W.currentMonthEnd, '77.00', { cancelled: true }),
    };
    await insertAttempt(gym, ids.failed, memberId, userMembershipId, 'failed', '12.50');
    await insertAttempt(gym, ids.lastFailed, memberId, userMembershipId, 'failed', '33.00');
    await insertAttempt(gym, ids.paidNow, memberId, userMembershipId, 'completed', '20.00');
    await insertAttempt(gym, ids.paidOld, memberId, userMembershipId, 'completed', '55.00');
    await db.query(
      `UPDATE payment_requests SET completed_at = UTC_TIMESTAMP() WHERE gym_id = ? AND status = 'completed'`, [gym],
    );
  });

  it('reports the current calendar month it counted over', async () => {
    const body = await summary(gym);
    expect(body.current_month_start).toBe(W.currentMonthStart);
    expect(body.current_month_end).toBe(W.currentMonthEnd);
  });

  it('sums and counts the Billing Events the current month bills', async () => {
    expect((await summary(gym)).billed_current_month).toEqual({ amount: 62.5, count: 3 });
  });

  it("matches the monthly billing chart's current month (its persisted part)", async () => {
    const res = await request.get('/financials/dashboard/monthly-billing')
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
    expect(res.status).toBe(200);
    const month = res.body.months[0];
    expect(month.start).toBe(W.currentMonthStart);
    const body = await summary(gym);
    expect(body.billed_current_month.amount).toBeCloseTo(month.paid + month.scheduled, 2);
  });

  it('follows a status change: a cancelled event leaves the card', async () => {
    await db.query('UPDATE billing_events SET cancelled_at = NOW() WHERE id = ?', [ids.scheduled]);
    try {
      expect((await summary(gym)).billed_current_month).toEqual({ amount: 32.5, count: 2 });
    } finally {
      await db.query('UPDATE billing_events SET cancelled_at = NULL WHERE id = ?', [ids.scheduled]);
    }
  });

  it('opens the list the way the current-month bar does, and leaves the other cards alone', async () => {
    const body = await summary(gym);
    expect([...body.drilldown_statuses.billed_current_month].sort())
      .toEqual(['failed', 'overdue', 'paid', 'pending', 'scheduled']);
    expect(body.scheduled_next_month).toEqual({ amount: 44, count: 1 });
    expect(body.previous_month_start).toBe(W.previousMonthStart);
  });

  it("takes the current month from the gym's time zone", async () => {
    // UTC+14 and UTC-11 are a day apart, so around a month turn they name different months.
    for (const zone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      const g = await freshGym(`PD Zone ${zone}`);
      await db.query('UPDATE gyms SET time_zone = ? WHERE id = ?', [zone, g]);
      const before = monthWindows(todayInZone(zone));
      const body = await summary(g);
      const after = monthWindows(todayInZone(zone));
      expect([before.currentMonthStart, after.currentMonthStart]).toContain(body.current_month_start);
      expect(body.billed_current_month).toEqual({ amount: 0, count: 0 });
    }
  });

  it("never counts another gym's events", async () => {
    expect((await summary(await freshGym('PD Billed Other Gym'))).billed_current_month).toEqual({ amount: 0, count: 0 });
  });
});

// ── #4453: the member debt ranking ───────────────────────────────────────────

describe('GET /payments/dashboard/member-debt (#4453)', () => {
  const DEBT = '/payments/dashboard/member-debt';
  const debt = (gym: string) => request.get(DEBT).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

  it('ranks members by what their failed and overdue obligations add up to', async () => {
    const gym = await freshGym('PD Debt Gym');
    const a = await createBillableMember(gym);
    const b = await createBillableMember(gym);
    const c = await createBillableMember(gym);
    await db.query(`UPDATE members SET name = 'Ann Debt', phone = '600111222', image_thumbnail_url = 'https://x/a.webp' WHERE id = ?`, [a.memberId]);
    await db.query(`UPDATE members SET name = 'Bob Debt' WHERE id = ?`, [b.memberId]);

    const fa = await insertObligation(gym, a.memberId, lastMonthDay(), '10.00');
    await insertAttempt(gym, fa, a.memberId, a.userMembershipId, 'failed', '10.00');
    await insertObligation(gym, a.memberId, lastMonthDay(), '5.50', { overdue: true });
    const fb = await insertObligation(gym, b.memberId, lastMonthDay(), '30.00');
    await insertAttempt(gym, fb, b.memberId, b.userMembershipId, 'failed', '30.00');
    // c only owes a scheduled event and a paid one: not in the ranking.
    await insertObligation(gym, c.memberId, nextMonthDay(), '50.00');
    const pc = await insertObligation(gym, c.memberId, lastMonthDay(), '50.00');
    await insertAttempt(gym, pc, c.memberId, c.userMembershipId, 'completed', '50.00');

    const res = await debt(gym);
    expect(res.status).toBe(200);
    expect(res.body.total_members).toBe(2);
    expect(res.body.members.map((m: any) => [m.member_id, m.amount, m.event_count])).toEqual([
      [b.memberId, 30, 1],
      [a.memberId, 15.5, 2],
    ]);
    expect(res.body.members[1]).toMatchObject({ member_name: 'Ann Debt', phone: '600111222', image_url: 'https://x/a.webp' });
  });

  it('leaves out a soft-deleted member and another gym\'s members', async () => {
    const gym = await freshGym('PD Debt Deleted Gym');
    const m = await createBillableMember(gym);
    const f = await insertObligation(gym, m.memberId, lastMonthDay(), '10.00');
    await insertAttempt(gym, f, m.memberId, m.userMembershipId, 'failed', '10.00');
    expect((await debt(gym)).body.total_members).toBe(1);
    expect((await debt(await freshGym('PD Debt Other Gym'))).body.members).toEqual([]);
    await db.query('UPDATE members SET deleted_at = NOW() WHERE id = ?', [m.memberId]);
    expect((await debt(gym)).body.members).toEqual([]);
  });

  it('is behind the same PAYMENTS access as the summary', async () => {
    const gym = await createTestGym('PD Debt Nutritionist Gym');
    await createTestMembership(gym, 'nutritionist');
    expect((await debt(gym)).status).toBe(403);
    expect((await request.get(DEBT).set('x-gym-id', gym)).status).toBe(401);
  });
});

// ── Pure helpers (no DB, no HTTP) ────────────────────────────────────────────

// `monthWindows` and `countScheduledInWindow` take the clock as an argument
// precisely so the boundary cases can be pinned to a date instead of waiting
// for a month to turn over.
describe('monthWindows()', () => {
  it('bounds the current and previous calendar months', () => {
    expect(monthWindows('2026-03-15')).toEqual({
      today: '2026-03-15',
      currentMonthStart: '2026-03-01',
      currentMonthEnd: '2026-03-31',
      previousMonthStart: '2026-02-01',
      previousMonthEnd: '2026-02-28',
      nextMonthStart: '2026-04-01',
      nextMonthEnd: '2026-04-30',
    });
  });

  it('rolls back across the year boundary in January', () => {
    const w = monthWindows('2026-01-05');
    expect(w.previousMonthStart).toBe('2025-12-01');
    expect(w.previousMonthEnd).toBe('2025-12-31');
    expect(w.currentMonthStart).toBe('2026-01-01');
    expect(w.nextMonthStart).toBe('2026-02-01');
  });

  it('rolls forward across the year boundary in December', () => {
    const w = monthWindows('2026-12-31');
    expect(w.currentMonthEnd).toBe('2026-12-31');
    expect(w.nextMonthStart).toBe('2027-01-01');
    expect(w.nextMonthEnd).toBe('2027-01-31');
    expect(w.previousMonthStart).toBe('2026-11-01');
    expect(w.previousMonthEnd).toBe('2026-11-30');
  });

  it('gives February 29 days in a leap year', () => {
    expect(monthWindows('2024-03-10').previousMonthEnd).toBe('2024-02-29');
    expect(monthWindows('2024-02-10').currentMonthEnd).toBe('2024-02-29');
  });

  it('is stable on the first and last day of the month', () => {
    expect(monthWindows('2026-03-01').currentMonthStart).toBe('2026-03-01');
    expect(monthWindows('2026-03-31').currentMonthEnd).toBe('2026-03-31');
  });
});

describe('countScheduledInWindow()', () => {
  // Mid-month, so both "still to come" and "already passed" are expressible.
  const w = monthWindows('2026-03-15');

  it('counts a billing date still to come this month', () => {
    expect(countScheduledInWindow('2026-03-20', 1, 'month', w)).toBe(1);
  });

  it('counts a billing date falling exactly today', () => {
    expect(countScheduledInWindow('2026-03-15', 1, 'month', w)).toBe(1);
  });

  it('does not count a billing date that has already passed', () => {
    expect(countScheduledInWindow('2026-03-10', 1, 'month', w)).toBe(0);
  });

  it('projects an overdue date forward and counts only what is still ahead', () => {
    // Jan 5 → Feb 5 → Mar 5 (already gone) → Apr 5 (out of the window).
    expect(countScheduledInWindow('2026-01-05', 1, 'month', w)).toBe(0);
    // Jan 20 → Feb 20 → Mar 20, which is still ahead of today.
    expect(countScheduledInWindow('2026-01-20', 1, 'month', w)).toBe(1);
  });

  it('counts every occurrence of a short interval left in the month', () => {
    // Mar 1, 8, 15, 22, 29 — the last three are today or later.
    expect(countScheduledInWindow('2026-03-01', 7, 'day', w)).toBe(3);
    // Mar 15 … Mar 31 inclusive.
    expect(countScheduledInWindow('2026-03-01', 1, 'day', w)).toBe(17);
  });

  it('does not count a date beyond the end of this month', () => {
    expect(countScheduledInWindow('2026-04-02', 1, 'month', w)).toBe(0);
    expect(countScheduledInWindow('2026-03-20', 1, 'year', w)).toBe(1);
    expect(countScheduledInWindow('2027-03-20', 1, 'year', w)).toBe(0);
  });

  it('returns 0 rather than looping on a missing or non-positive interval', () => {
    expect(countScheduledInWindow('', 1, 'month', w)).toBe(0);
    expect(countScheduledInWindow('2026-03-20', 0, 'month', w)).toBe(0);
    expect(countScheduledInWindow('2026-03-20', -1, 'month', w)).toBe(0);
  });
});
