/**
 * #674: Payments → Dashboard.
 *
 * Read-only aggregation over the Payments domain. Nothing here writes, and no
 * Billing Event or payment-processing behaviour changes — the cards (#4453: three
 * money KPIs) and the member debt ranking only sum what `billing_events` (past
 * rows and persisted scheduled ones) already record.
 *
 * Mounted under its own `payments.dashboard` feature flag rather than a sibling
 * page's flag, so the Dashboard survives Transactions or Billing Events being
 * switched off — and can be switched off on its own (issue §Requirements).
 */
import { Router } from 'express';
import { db } from '../infra/db';
import { getTenantContext } from '../infra/tenantContext';
import { advanceBillingDate } from './billing';
import { EVENT_LIST_DATE_SQL } from '../domain/billingEventListFilters';
import { NON_OBLIGATION_EVENT_TYPES } from '../domain/billingEventStatus';
import { PROBLEM_BILLING_EVENT_STATUSES } from '../domain/homeDashboard';
import { MEMBER_DEBT_RANKING_LIMIT, type MemberDebtInputRow, rankMemberDebt } from '../domain/memberDebtRanking';
import { resolveTimeZone, todayInZone } from '../domain/homeDashboard';
import { billedInMonth } from '../domain/monthlyBillingChart';
import { loadTimelineEventInputs } from './payments-timeline';
import { paymentsAnalyticsRouter } from './payments-analytics';

export const paymentsDashboardRouter = Router();

// #4912: the analysis charts — /monthly-status, /debt-aging, /revenue.
paymentsDashboardRouter.use(paymentsAnalyticsRouter);

/** #4453: one KPI card's figures — money first, the Billing Event count beside it. */
export interface DashboardKpi {
  /** Sum in euros, two decimals. */
  amount: number;
  count: number;
}

export interface PaymentsDashboardSummary {
  /** First / last day of the next calendar month, YYYY-MM-DD (UTC). */
  next_month_start: string;
  next_month_end: string;
  /** First / last day of the previous calendar month, YYYY-MM-DD (UTC). */
  previous_month_start: string;
  previous_month_end: string;
  /** #4670: first / last day of the current calendar month in the gym's time zone, YYYY-MM-DD. */
  current_month_start: string;
  current_month_end: string;
  /** #4453: Billing Events still `scheduled` whose billing date falls next month. */
  scheduled_next_month: DashboardKpi;
  /** #4453: obligations whose persisted status is `failed` or `overdue`, any date. */
  failed_overdue: DashboardKpi;
  /** #4453: events billed last month and collected — money actually received. */
  successful_previous_month: DashboardKpi;
  /**
   * #4670: what the current month bills — the persisted Billing Events the
   * monthly billing chart places in it (`billedInMonth()`), so the card is that
   * bar's paid + scheduled part.
   */
  billed_current_month: DashboardKpi;
  /** #4453: the Billing Events list statuses each card opens with (`status=`). */
  drilldown_statuses: {
    scheduled_next_month: string[];
    failed_overdue: string[];
    successful_previous_month: string[];
    billed_current_month: string[];
  };
}

export interface MonthWindows {
  today: string;
  currentMonthStart: string;
  currentMonthEnd: string;
  previousMonthStart: string;
  previousMonthEnd: string;
  /** Exclusive upper bound for "this month" — the first day of next month. */
  nextMonthStart: string;
  /** #4453: the last day of next month. */
  nextMonthEnd: string;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Calendar-month boundaries around `today` (YYYY-MM-DD, UTC).
 *
 * Derived in JS rather than with MySQL date functions so the SQL ranges and the
 * JS-side projection of scheduled dates below agree on where a month starts —
 * `billing_events.created_at` is stored in UTC and the pool runs at `Z`, so UTC
 * is the one clock both halves can share.
 *
 * Exported for `api/src/test/payments-dashboard.test.ts`, which pins a date
 * rather than waiting for a month boundary to come round.
 */
export function monthWindows(today: string): MonthWindows {
  const d = new Date(`${today}T00:00:00Z`);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const currentMonthStart = new Date(Date.UTC(y, m, 1));
  const nextMonthStart = new Date(Date.UTC(y, m + 1, 1));
  const previousMonthStart = new Date(Date.UTC(y, m - 1, 1));
  const dayBefore = (x: Date) => new Date(x.getTime() - 86_400_000);

  return {
    today,
    currentMonthStart: iso(currentMonthStart),
    currentMonthEnd: iso(dayBefore(nextMonthStart)),
    previousMonthStart: iso(previousMonthStart),
    previousMonthEnd: iso(dayBefore(currentMonthStart)),
    nextMonthStart: iso(nextMonthStart),
    nextMonthEnd: iso(dayBefore(new Date(Date.UTC(y, m + 2, 1)))),
  };
}

/**
 * #4453: the statuses each card opens the Billing Events list with. The list
 * filters by the status it *shows* (`shownBillingEventStatus()`), so a collected
 * event later refunded reads `partially_refunded` / `refunded` there and the
 * successful card's list names those too.
 */
export const DRILLDOWN_STATUSES = {
  scheduled_next_month: ['scheduled'],
  failed_overdue: [...PROBLEM_BILLING_EVENT_STATUSES],
  successful_previous_month: ['paid', 'partially_refunded', 'refunded'],
  // #4670: the current-month bar's own drilldown (`monthDrilldownStatuses()` in the admin).
  billed_current_month: ['scheduled', 'pending', 'failed', 'overdue', 'paid'],
};

const NON_OBLIGATION_SQL = NON_OBLIGATION_EVENT_TYPES.map((t) => `'${t}'`).join(', ');
const PROBLEM_STATUSES_SQL = PROBLEM_BILLING_EVENT_STATUSES.map((s) => `'${s}'`).join(', ');

const kpi = (row: { amount: string | number | null; cnt: string | number | null } | undefined): DashboardKpi => ({
  amount: Math.round(Number(row?.amount ?? 0) * 100) / 100,
  count: Number(row?.cnt ?? 0),
});

/**
 * GET /payments/dashboard/summary
 *
 * #4453: the three financial cards, in one round trip. Each is a sum and a count
 * over persisted Billing Events — the rows the Billing Events list shows — so a
 * card and the list it opens agree:
 *
 * | Card                    | Events                                                   | Amount                    |
 * |-------------------------|----------------------------------------------------------|---------------------------|
 * | Scheduled next month    | `status = 'scheduled'`, billing date in next month       | the event's amount        |
 * | Failed / Overdue        | `status` failed or overdue, any date                     | the event's amount (owed) |
 * | Successful last month   | `status = 'paid'`, list date in last month               | completed payments        |
 * | Billed this month (#4670)| the monthly billing chart's persisted events of the gym's current month | the event's amount |
 *
 * Every card is an obligation only (never a one-time purchase or a card
 * verification, `NON_OBLIGATION_EVENT_TYPES`); a cancelled event carries status
 * `cancelled` and so is in none. The date a row is placed in is the date the list
 * filters by (`EVENT_LIST_DATE_SQL`: the billing date, else the creation day).
 * The forecast is not counted: the list does not show it, and the persisted
 * window already holds the next obligations (#3445).
 */
paymentsDashboardRouter.get('/summary', async (req, res, next) => {
  const { gymId } = getTenantContext(req);

  try {
    const w = monthWindows(new Date().toISOString().slice(0, 10));

    const { rows } = await db.query<{ card: string; amount: string | null; cnt: string | number }>(
      `SELECT 'scheduled' AS card, SUM(be.amount) AS amount, COUNT(*) AS cnt
         FROM billing_events be
        WHERE be.gym_id = ? AND be.status = 'scheduled'
          AND be.event_type NOT IN (${NON_OBLIGATION_SQL})
          AND ${EVENT_LIST_DATE_SQL} >= ? AND ${EVENT_LIST_DATE_SQL} <= ?
       UNION ALL
       SELECT 'problem', SUM(be.amount), COUNT(*)
         FROM billing_events be
        WHERE be.gym_id = ? AND be.status IN (${PROBLEM_STATUSES_SQL})
          AND be.event_type NOT IN (${NON_OBLIGATION_SQL})
       UNION ALL
       -- Money received: the completed payment attempts (never a refund or a waiver).
       SELECT 'successful',
              SUM((SELECT COALESCE(SUM(pr.amount), 0) FROM payment_requests pr
                    WHERE pr.billing_event_id = be.id AND pr.status = 'completed'
                      AND COALESCE(pr.transaction_type, 'payment') <> 'refund'
                      AND COALESCE(pr.method, 'provider') <> 'waive')),
              COUNT(*)
         FROM billing_events be
        WHERE be.gym_id = ? AND be.status = 'paid'
          AND be.event_type NOT IN (${NON_OBLIGATION_SQL})
          AND ${EVENT_LIST_DATE_SQL} >= ? AND ${EVENT_LIST_DATE_SQL} <= ?`,
      [
        gymId, w.nextMonthStart, w.nextMonthEnd,
        gymId,
        gymId, w.previousMonthStart, w.previousMonthEnd,
      ],
    );
    const byCard = new Map(rows.map((r) => [r.card, r]));

    // #4670: the current month is the gym's own calendar month (its configured
    // time zone), counted by the monthly billing chart's rule over the same
    // Billing Events the chart reads.
    const { rows: gymRows } = await db.query<{ time_zone: string | null }>(
      'SELECT time_zone FROM gyms WHERE id = ?', [gymId],
    );
    const current = monthWindows(todayInZone(resolveTimeZone(gymRows[0]?.time_zone)));
    const events = await loadTimelineEventInputs(gymId, { since: current.currentMonthStart });

    const summary: PaymentsDashboardSummary = {
      next_month_start: w.nextMonthStart,
      next_month_end: w.nextMonthEnd,
      previous_month_start: w.previousMonthStart,
      previous_month_end: w.previousMonthEnd,
      current_month_start: current.currentMonthStart,
      current_month_end: current.currentMonthEnd,
      scheduled_next_month: kpi(byCard.get('scheduled')),
      failed_overdue: kpi(byCard.get('problem')),
      successful_previous_month: kpi(byCard.get('successful')),
      billed_current_month: billedInMonth(current.today, events),
      drilldown_statuses: DRILLDOWN_STATUSES,
    };
    res.json(summary);
  } catch (err) {
    next(err);
  }
});

/**
 * GET /payments/dashboard/member-debt
 *
 * #4453: the Members owing `failed` or `overdue` obligations, highest amount
 * first (`rankMemberDebt()`), with their thumbnail and phone, from one query (no
 * per-member read). Members of this gym only, soft-deleted ones left out — the
 * ranking is people staff can chase, Home's rule (#4208).
 */
paymentsDashboardRouter.get('/member-debt', async (req, res, next) => {
  const { gymId } = getTenantContext(req);

  try {
    const { rows } = await db.query<MemberDebtInputRow>(
      `SELECT be.id AS billing_event_id, be.member_id, be.event_type, be.status,
              be.billing_date, be.created_at, be.amount,
              m.name AS member_name, m.phone AS member_phone,
              COALESCE(m.image_thumbnail_url, m.image_url) AS member_image_url
         FROM billing_events be
         JOIN members m ON m.id = be.member_id AND m.gym_id = be.gym_id AND m.deleted_at IS NULL
        WHERE be.gym_id = ? AND be.status IN (${PROBLEM_STATUSES_SQL})
          AND be.event_type NOT IN (${NON_OBLIGATION_SQL})`,
      [gymId],
    );
    const ranked = rankMemberDebt(rows);
    res.json({
      members: ranked.slice(0, MEMBER_DEBT_RANKING_LIMIT),
      total_members: ranked.length,
      statuses: [...PROBLEM_BILLING_EVENT_STATUSES],
    });
  } catch (err) {
    next(err);
  }
});

/**
 * How many billing dates this membership still has inside the current calendar
 * month.
 *
 * Dates before today are skipped rather than counted: an overdue
 * `next_billing_date` is a charge the nightly run has not made yet, and the
 * Billing Events page projects past that same way instead of showing it as
 * still scheduled. So a month whose only billing date has already gone by
 * contributes 0, not 1.
 *
 * Exported for the unit test — pure, with the clock passed in.
 */
export function countScheduledInWindow(
  nextBillingDate: string,
  interval: number,
  unit: 'day' | 'week' | 'month' | 'year',
  w: MonthWindows,
): number {
  if (!nextBillingDate || !interval || interval < 1) return 0;

  // `today` always falls inside the current month, so a date at or after the
  // floor is necessarily at or after the month's first day.
  const floor = nextBillingDate > w.today ? nextBillingDate : w.today;
  let date = nextBillingDate;

  // Catch up to the floor first. A schedule can be arbitrarily overdue — a
  // membership left active while the nightly run was off — so this walk needs
  // far more headroom than the counting loop below; a schedule further behind
  // than that contributes nothing rather than spinning.
  for (let guard = 0; date < floor && guard < 5000; guard++) {
    const advanced = advanceBillingDate(date, interval, unit);
    if (advanced <= date) return 0;
    date = advanced;
  }
  if (date < floor) return 0;

  let count = 0;
  // A daily interval tops out at 31 dates in a month; the cap only guards
  // against a policy row that somehow fails to advance the date.
  for (let guard = 0; guard < 400 && date <= w.currentMonthEnd; guard++) {
    count++;
    const advanced = advanceBillingDate(date, interval, unit);
    if (advanced <= date) break;
    date = advanced;
  }

  return count;
}
