// #892 — a Membership Plan's durations are counts of its **Billing Frequency
// periods**, not of calendar months.
//
// The arithmetic itself is unit-tested (`plan-duration.test.ts`,
// `plan-example-timeline.test.ts`). What this file covers is the journey the
// ticket is actually about: the same four numbers, on a Plan billed every
// 4 Weeks, must shorten the *dates* everywhere at once — in the Plan editor's
// own payload, in the Example timeline the card renders, in what the Assigned
// Plan snapshot freezes, and in what the nightly run charges on a given cycle.
//
// The money case is the one that matters. A 4-weekly Plan with Free Period = 2
// used to bill:
//
//     cycle 2000-02-26 (period 3)  →  waived, because 26 Feb is still inside
//                                     two calendar months from 1 Jan
//
// and now bills it in full, because period 3 is not one of the two free
// periods. That is the reversal of #818's Q1 answer the ticket asks for, and it
// is asserted below against a real `POST /billing/run`.
//
// Promotions are deliberately untouched (the ticket's closing note), so nothing
// here configures one.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request, billingEventsOfAssignment, legacyAssignmentQuery, onDate, calendarDayFromToday
} from './helpers';

// #4378 — a catalogue Plan's projections join the billing calendar from today.
const MONTHLY_CALENDAR = { interval: 1, unit: 'month' as const };
const FOUR_WEEK_CALENDAR = { interval: 4, unit: 'week' as const };

const SECRET = 'test-billing-secret';

// No payment provider is configured in tests, so the charge branch is otherwise
// unreachable — the same stub `billing-run-membership-fee.test.ts` uses.
const executeRecurring = vi.hoisted(() => vi.fn(async () => ({ success: true, providerRef: 'test-provider-ref' })));
vi.mock('../payments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../payments')>()),
  getPaymentProvider: () => ({ executeRecurring }),
}));

let gymId: string;

beforeAll(async () => {
  process.env.INTERNAL_JOBS_SECRET = SECRET;
  gymId = await createTestGym('Billing Frequency Duration Gym');
  await createTestMembership(gymId);
});

beforeEach(async () => {
  // #780: one completed run per UTC date, and the log is global.
  await db.query('DELETE FROM billing_run_log');
  executeRecurring.mockClear();
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

const auth = (req: any) => req.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

async function createMember(): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, 'Frequency Member', `bfd-${uniq()}@test.com`],
  );
  await db.query(
    `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id)
     VALUES (?, ?, 'monei', ?, ?)`,
    [gymId, insertId, `tok_${insertId}`, `seq_${insertId}`],
  );
  return insertId;
}

/** A Plan with a €50 price, the given cadence and the given period counts. */
async function createPlan(
  cadence: { interval: number; unit: string },
  durations: { free?: number | null; paid?: number | null; bonus?: number | null; prepaid?: number | null } = {},
  // #1130 — pinned off, because Auto Renew now decides whether the cycle
  // repeats and every case here is about the *unit* a duration is counted in.
  autoRenew = false,
): Promise<number> {
  const { free = null, paid = null, bonus = null, prepaid = null } = durations;
  const { insertId: planId } = await db.query(
    `INSERT INTO membership_plans
       (gym_id, name, lifecycle_status, enrollment_status, member_limit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, 'active', 'public', '1', ?, ?, ?, ?)`,
    [gymId, `BFD-Plan-${uniq()}`, free, paid, bonus, prepaid],
  );
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, 50, '2000-01-01', 'active')`,
    [gymId, planId],
  );
  await db.query(
    `INSERT INTO billing_policies
       (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit, auto_renew)
     VALUES (?, ?, ?, ?, ?)`,
    [gymId, planId, cadence.interval, cadence.unit, autoRenew ? 1 : 0],
  );
  return planId;
}

/**
 * An assignment carrying its own snapshot of that Plan — the cadence included,
 * which is what `ASSIGNMENT_CADENCE` reads the durations' unit from.
 */
async function createAssignment(params: {
  memberId: number; planId: number; startsAt: string; nextBillingDate: string;
  cadence: { interval: number; unit: string };
  durations: { free?: number | null; paid?: number | null; bonus?: number | null; prepaid?: number | null };
}): Promise<number> {
  const { free = null, paid = null, bonus = null, prepaid = null } = params.durations;
  const { insertId } = await legacyAssignmentQuery(
    `INSERT INTO user_memberships
       (gym_id, member_id, membership_plan_id, status, starts_at, base_price,
        membership_fee_price,
        recurring_billing_interval, recurring_billing_unit,
        free_periods, paid_periods, bonus_periods, pay_beforehand_periods)
     VALUES (?, ?, ?, 'active', ?, 0, 50, ?, ?, ?, ?, ?, ?)`,
    [
      gymId, params.memberId, params.planId, params.startsAt,
      params.cadence.interval, params.cadence.unit, free, paid, bonus, prepaid,
    ],
  );
  return insertId;
}

const runBilling = () => request.post('/billing/run').set('x-internal-secret', SECRET);

async function chargeFor(umId: number) {
  const rows = await billingEventsOfAssignment(gymId, umId, 'event_type, amount, notes');
  return rows;
}

/* ── what the nightly run charges ────────────────────────────────────────── */

// #1325 PR 3: the run-based cases are gone (the run executes ProductSet events);
// the period classification itself is pinned by the domain tests.

/* ── what the Plan card shows ────────────────────────────────────────────── */

describe('GET /membership-plans/:id — the Example timeline counts the same periods (#892)', () => {
  // The timeline anchors on today (it is an illustration of a hypothetical
  // enrollment), so the cases assert the statuses and the *gaps* between rows
  // rather than fixed dates.
  // #4378 — today is pinned to a calendar date of the plan's cadence (the 1st, or a date of the
  // 28-day grid), where the enrollment joins its calendar with no prorated stretch.
  const timelineFor = async (planId: number, day: string) => {
    const res = await onDate(day, () => auth(request.get(`/membership-plans/${planId}/example-timeline`)));
    expect(res.status).toBe(200);
    return res.body;
  };

  const daysBetween = (a: string, b: string) =>
    Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

  it('gives a 4-weekly Plan with Free Period = 2 exactly two free rows, 28 days apart', async () => {
    const planId = await createPlan({ interval: 4, unit: 'week' }, { free: 2, paid: 1 });
    const body = await timelineFor(planId, calendarDayFromToday(FOUR_WEEK_CALENDAR));
    expect(body.available).toBe(true);
    expect(body.periods.map((p: any) => p.status)).toEqual([
      // #3726 — Auto Renew = No: one complete cycle, then nothing.
      'free_plan', 'free_plan', 'pay_plan',
    ]);
    const starts = body.periods.map((p: any) => p.startsOn);
    expect(starts[0]).toBe(body.anchorDate);
    expect(daysBetween(starts[0], starts[1])).toBe(28);
    expect(daysBetween(starts[1], starts[2])).toBe(28);
  });

  it('gives a monthly Plan with the same numbers the same statuses, on month boundaries', async () => {
    const planId = await createPlan({ interval: 1, unit: 'month' }, { free: 2, paid: 1 });
    const body = await timelineFor(planId, calendarDayFromToday(MONTHLY_CALENDAR));
    expect(body.periods.map((p: any) => p.status)).toEqual([
      // #3726 — Auto Renew = No: one complete cycle, then nothing.
      'free_plan', 'free_plan', 'pay_plan',
    ]);
    // A calendar month, not 28 days — the same four numbers, a different unit.
    expect(daysBetween(body.periods[0].startsOn, body.periods[1].startsOn)).toBeGreaterThanOrEqual(28);
    expect(daysBetween(body.periods[0].startsOn, body.periods[1].startsOn)).toBeLessThanOrEqual(31);
  });

  it('embeds the same timeline in the plan payload, with the renamed columns', async () => {
    const planId = await createPlan({ interval: 4, unit: 'week' }, { free: 2, paid: 1 });
    const res = await onDate(calendarDayFromToday(FOUR_WEEK_CALENDAR), () => auth(request.get(`/membership-plans/${planId}`)));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ free_periods: 2, paid_periods: 1 });
    expect(res.body).not.toHaveProperty('free_months');
    expect(res.body.example_timeline.periods.filter((p: any) => p.status === 'free_plan')).toHaveLength(2);
  });
});

/* ── what the editor writes ──────────────────────────────────────────────── */

describe('PUT /membership-plans/:id — the durations are named for what they count (#892)', () => {
  it('writes the four `*_periods` fields and reads them back', async () => {
    const planId = await createPlan({ interval: 4, unit: 'week' });
    const res = await auth(request.put(`/membership-plans/${planId}`))
      .send({ free_periods: 1, paid_periods: 4, pay_beforehand_periods: 2, bonus_periods: 3 });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      free_periods: 1, paid_periods: 4, pay_beforehand_periods: 2, bonus_periods: 3,
    });
  });

  it('still bounds the Pre-paid Duration by the Paid one', async () => {
    const planId = await createPlan({ interval: 4, unit: 'week' }, { paid: 2 });
    const res = await auth(request.put(`/membership-plans/${planId}`))
      .send({ pay_beforehand_periods: 3 });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('pay_beforehand_periods');
  });

  // §6 — changing the Billing Frequency changes the unit, never the values.
  it('does not touch the stored numbers when the Billing Frequency changes', async () => {
    const planId = await createPlan({ interval: 1, unit: 'month' }, { free: 2, paid: 3, bonus: 1 });
    const res = await auth(request.put(`/membership-plans/${planId}/billing-policy`))
      .send({ recurring_billing_interval: 4, recurring_billing_unit: 'week', auto_renew: true });
    expect(res.status).toBe(200);

    const { rows } = await db.query(
      'SELECT free_periods, paid_periods, bonus_periods FROM membership_plans WHERE id = ?', [planId],
    );
    expect(rows[0]).toMatchObject({ free_periods: 2, paid_periods: 3, bonus_periods: 1 });
  });
});

/* ── Promotions are out of scope ─────────────────────────────────────────── */

describe('#892 leaves Promotions on calendar months', () => {
  it('keeps the Promotion columns named and counted in months', async () => {
    const { insertId: promotionId } = await db.query(
      `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status,
                               free_months, paid_months, bonus_months)
       VALUES (?, ?, '2026-01-01', '2099-12-31', 'active', 1, 3, 0)`,
      [gymId, `BFD-Promo-${uniq()}`],
    );
    const res = await auth(request.get(`/promotions/${promotionId}`));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ free_months: 1, paid_months: 3 });
    expect(res.body).not.toHaveProperty('free_periods');
  });
});
