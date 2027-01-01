/**
 * #4912 — the reads behind Payment & Billing → Dashboard's analysis charts, mounted by
 * `payments-dashboard.ts` (PAYMENTS read, the `payments.dashboard` flag). Read-only; every rule is
 * `domain/paymentsAnalytics.ts`'s. Each read is a fixed number of queries whatever the gym's size.
 */
import { Router } from 'express';
import { DateTime } from 'luxon';
import { db } from '../infra/db';
import { getTenantContext } from '../infra/tenantContext';
import { EVENT_LIST_DATE_SQL } from '../domain/billingEventListFilters';
import { NON_OBLIGATION_EVENT_TYPES } from '../domain/billingEventStatus';
import { PROBLEM_BILLING_EVENT_STATUSES, rangeWindow, todayInZone } from '../domain/homeDashboard';
import { chartMonths } from '../domain/monthlyBillingChart';
import {
  type DebtRow, type RevenueCategoryAmount, type RevenuePayment, debtAging, monthlyStatusBreakdown, revenueBreakdown,
} from '../domain/paymentsAnalytics';
import { loadGymTimeZone } from './event-times';
import { loadTimelineEventInputs } from './payments-timeline';

export const paymentsAnalyticsRouter = Router();

const quoted = (values: readonly string[]) => values.map((v) => `'${v}'`).join(', ');

/** Attempts that brought money in: a waiver and a `prepaid` settlement move none. */
const MONEY_METHODS_SQL = quoted(['provider', 'cash', 'card_terminal']);

/**
 * GET /payments/dashboard/monthly-status — the monthly billing chart's months (UTC calendar months,
 * the current one first), each with its Billing Event amounts Paid, Failed and Scheduled.
 */
paymentsAnalyticsRouter.get('/monthly-status', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const today = new Date().toISOString().slice(0, 10);
    const events = await loadTimelineEventInputs(gymId, { since: chartMonths(today, 1)[0].start });
    res.json({ today, months: monthlyStatusBreakdown(today, events) });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /payments/dashboard/debt-aging — what is owed today on the failed and overdue obligations (the
 * *Failed / Overdue* card's events), by days since the due date in the gym's time zone.
 */
paymentsAnalyticsRouter.get('/debt-aging', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const today = todayInZone(await loadGymTimeZone(gymId));
    const { rows } = await db.query<DebtRow>(
      `SELECT DATE_FORMAT(${EVENT_LIST_DATE_SQL}, '%Y-%m-%d') AS due_date, be.amount,
              (SELECT SUM(pr.amount) FROM payment_requests pr
                WHERE pr.billing_event_id = be.id AND pr.transaction_type = 'payment'
                  AND pr.status = 'completed' AND pr.method IN (${MONEY_METHODS_SQL})) AS collected
         FROM billing_events be
        WHERE be.gym_id = ? AND be.status IN (${quoted(PROBLEM_BILLING_EVENT_STATUSES)})
          AND be.event_type NOT IN (${quoted(NON_OBLIGATION_EVENT_TYPES)})`,
      [gymId],
    );
    res.json(debtAging(today, rows));
  } catch (err) {
    next(err);
  }
});

/** The payments of the window: `?, ?, ?` are the gym, the first instant and the one after the last. */
const COLLECTED_SQL = `pr.gym_id = ? AND pr.transaction_type = 'payment' AND pr.status = 'completed'
      AND pr.method IN (${MONEY_METHODS_SQL}) AND pr.amount > 0
      AND COALESCE(pr.completed_at, pr.created_at) >= ? AND COALESCE(pr.completed_at, pr.created_at) < ?`;

/**
 * A line's category. `billing_event_lines.item_type` is never written, so a Product line reads its
 * Product: sessions and services are Professional Services, the Locker Rental is the one Product the
 * model knows as a rental, and everything else (a deleted Product included) is a Product.
 */
const LINE_CATEGORY_SQL = `CASE
    WHEN bl.kind = 'membership_fee' THEN 'memberships'
    WHEN bl.kind = 'adjustment' THEN 'other'
    WHEN ct.code = 'locker_rental' THEN 'rentals'
    WHEN bl.kind = 'service' OR p.type IN ('service', 'sessions') THEN 'professional_services'
    ELSE 'products' END`;
const LINE_PRODUCT_JOINS = `LEFT JOIN products p ON p.id = bl.product_id AND p.gym_id = bl.gym_id
         LEFT JOIN charge_types ct ON ct.id = p.charge_type_id`;

/**
 * GET /payments/dashboard/revenue — money collected, net of refunds, by payment method and by
 * product or service type. `?month=YYYY-MM` (the gym's current month by default) or `?period=year`,
 * the gym's current calendar year, whose number the answer states.
 */
paymentsAnalyticsRouter.get('/revenue', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { month, period } = req.query;
  if (period !== undefined && period !== 'month' && period !== 'year') {
    return res.status(400).json({ error: "period must be 'month' or 'year'" });
  }
  if (month !== undefined && (typeof month !== 'string' || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month))) {
    return res.status(400).json({ error: 'month must be YYYY-MM' });
  }
  try {
    const zone = await loadGymTimeZone(gymId);
    const today = todayInZone(zone);
    const unit = period === 'year' ? 'year' : 'month';
    const day = DateTime.fromISO(unit === 'month' && month ? `${month}-01` : today, { zone: 'utc' });
    const start = day.startOf(unit).toISODate()!;
    const end = day.endOf(unit).toISODate()!;
    const w = rangeWindow(start, end, zone);
    const params = [gymId, w.from, w.to];

    const [payments, lines, refunds] = await Promise.all([
      db.query<RevenuePayment>(
        `SELECT pr.id, pr.amount, pr.method, pr.source, pr.payment_method_code,
                (SELECT SUM(r.amount) FROM payment_requests r
                  WHERE r.refund_of_payment_request_id = pr.id AND r.transaction_type = 'refund'
                    AND r.status = 'completed') AS refunded
           FROM payment_requests pr
          WHERE ${COLLECTED_SQL}`, params),
      db.query<RevenueCategoryAmount>(
        `SELECT pr.id AS payment_id, ${LINE_CATEGORY_SQL} AS category, SUM(bl.amount) AS amount
           FROM payment_requests pr
           JOIN billing_event_lines bl ON bl.billing_event_id = pr.billing_event_id AND bl.gym_id = pr.gym_id
           ${LINE_PRODUCT_JOINS}
          WHERE ${COLLECTED_SQL}
          GROUP BY payment_id, category`, params),
      db.query<RevenueCategoryAmount>(
        `SELECT pr.id AS payment_id, ${LINE_CATEGORY_SQL} AS category, SUM(prl.amount) AS amount
           FROM payment_requests pr
           JOIN payment_requests r ON r.refund_of_payment_request_id = pr.id
                AND r.transaction_type = 'refund' AND r.status = 'completed'
           JOIN payment_refund_lines prl ON prl.payment_request_id = r.id
           JOIN billing_event_lines bl ON bl.id = prl.billing_event_line_id AND bl.gym_id = pr.gym_id
           ${LINE_PRODUCT_JOINS}
          WHERE ${COLLECTED_SQL}
          GROUP BY payment_id, category`, params),
    ]);

    res.json({
      period: unit, start, end, month: unit === 'month' ? start.slice(0, 7) : null, year: Number(start.slice(0, 4)),
      ...revenueBreakdown(payments.rows, lines.rows, refunds.rows),
    });
  } catch (err) {
    next(err);
  }
});
