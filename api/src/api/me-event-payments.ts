/**
 * #3498 stage 2 — a Billing Event staff sent to the Members App to be paid
 * (Admin → Payments → Pay now → *Members App*), seen and acted on by the member.
 *
 * Save & Pay → Members App leaves a Pending Payment Product Set, which the
 * Members App cart card already shows with Pay and Cancel. Pay now raises a
 * hosted checkout on an **existing** event instead (a failed charge, a due
 * obligation, a purchase awaiting payment), and nothing in the Members App
 * carried it: the request read as a membership-fee prompt whose Pay paid the
 * plan's fee rather than the event. This module is that event's half of the
 * same card. Mounted at `/me/event-payments`; the member is never named by the
 * request (#1036) and only ever sees what they are the payer of.
 *
 *   GET  /                 the events awaiting the member's payment, with their
 *                          persisted lines (never re-priced)
 *   POST /:eventId/pay     a link to pay it: the open one when still valid, else
 *                          (#4168) the staff hand-off attempt turned into the
 *                          checkout, else a new attempt on the same event
 *                          (`payNowMembersApp()`, under its lock and charge guard)
 *   POST /:eventId/cancel  ends the payment request, never the obligation: the
 *                          provider is asked first, a settled or in-flight
 *                          payment refuses, and the open attempts close as
 *                          `expired`, so the event reads what it read before
 *                          (scheduled, failed, overdue) and stays owed.
 *
 * `eventPaymentSql()` is the one predicate: the event is not cancelled, staff
 * raised a request on it, and it is not the initial event of a Pending Payment
 * Product Set (that one is the cart card's). `GET /me/payment-requests` reports
 * it per request (`event_payment`), so the Home and My Products never offer a
 * second, fee-shaped Pay for the same request.
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import rateLimit from 'express-rate-limit';
import { db } from '../infra/db';
import { getTenantContext, requireRole } from '../infra/tenantContext';
import { requireFeatureEnabled } from '../infra/featureFlags';
import { getRequestLocale } from '../infra/locale';
import { resolveRequestActor } from '../domain/auditActor';
import { pendingCancellation, type PendingAttempt } from '../domain/productSet';
import { resolveMemberId } from './me';
import { savedMethodChoiceOfCaller } from './saved-method-payment';
import { eventPaymentSql } from '../domain/memberEventPayment';
import { payNowMembersApp } from './billing-event-pay-now';
import { reconcileSubmittedAttempts, type SubmittedAttempt } from './product-set-cancellation';
import { withBillingEventAudit } from './billing-event-audit';

/** The member's open request on such an event (as its payer). */
const OPEN_REQUEST_SQL = `pr.status = 'pending' AND pr.transaction_type = 'payment'
  AND pr.source IN ('admin', 'customer') AND COALESCE(pr.payer_member_id, pr.member_id) = ?`;

export const meEventPaymentsRouter = Router();
meEventPaymentsRouter.use(requireRole('member'), requireFeatureEnabled('member_web.my_membership'));

const eventPayRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => (req as any).auth?.userId ?? 'unauthenticated',
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ error: 'Too many payment requests. Please try again later.' }),
});

async function caller(req: Request): Promise<{ gymId: string; memberId: number; actor: string | null }> {
  const ctx = getTenantContext(req);
  return { gymId: ctx.gymId, memberId: await resolveMemberId(ctx.gymId, ctx), actor: resolveRequestActor(ctx) };
}

/** The event when it is one the member may act on, else null. */
async function ownEvent(gymId: string, memberId: number, eventId: number): Promise<{ id: number } | null> {
  const { rows } = await db.query<{ id: number }>(
    `SELECT be.id FROM billing_events be
      WHERE be.id = ? AND be.gym_id = ? AND ${eventPaymentSql('be')}
        AND EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.billing_event_id = be.id AND pr.gym_id = be.gym_id AND ${OPEN_REQUEST_SQL})`,
    [eventId, gymId, memberId]);
  return rows[0] ?? null;
}

meEventPaymentsRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { gymId, memberId } = await caller(req);
    const { rows } = await db.query<any>(
      `SELECT be.id, be.name, be.amount, be.event_type, be.billing_date, MAX(pr.created_at) AS requested_at
         FROM billing_events be
         JOIN payment_requests pr ON pr.billing_event_id = be.id AND pr.gym_id = be.gym_id
        WHERE be.gym_id = ? AND ${OPEN_REQUEST_SQL} AND ${eventPaymentSql('be')}
        GROUP BY be.id, be.name, be.amount, be.event_type, be.billing_date
        ORDER BY requested_at DESC, be.id DESC`,
      [gymId, memberId]);
    const ids = rows.map((r: any) => Number(r.id));
    const linesByEvent = new Map<number, any[]>();
    if (ids.length > 0) {
      const { rows: lines } = await db.query<any>(
        `SELECT billing_event_id, id, kind, item_name, quantity, amount, source FROM billing_event_lines
          WHERE gym_id = ? AND billing_event_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`,
        [gymId, ...ids]);
      for (const l of lines) {
        const list = linesByEvent.get(Number(l.billing_event_id)) ?? [];
        list.push({
          id: Number(l.id), kind: l.kind ?? null, item_name: l.item_name ?? null, quantity: Number(l.quantity ?? 1),
          amount: l.amount == null ? null : Number(l.amount), source: l.source ?? null,
        });
        linesByEvent.set(Number(l.billing_event_id), list);
      }
    }
    res.json(rows.map((r: any) => ({
      billing_event_id: Number(r.id),
      name: r.name ?? null,
      amount: r.amount == null ? null : Number(r.amount),
      currency: 'EUR',
      event_type: r.event_type,
      billing_date: r.billing_date ?? null,
      requested_at: r.requested_at,
      lines: linesByEvent.get(Number(r.id)) ?? [],
    })));
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

meEventPaymentsRouter.post('/:eventId/pay', eventPayRateLimit as any, savedMethodChoiceOfCaller, async (req: Request, res: Response, next: NextFunction) => {
  const eventId = parseInt(String(req.params.eventId), 10);
  if (!eventId) return res.status(400).json({ error: 'Invalid id' });
  try {
    const { gymId, memberId, actor } = await caller(req);
    if (!(await ownEvent(gymId, memberId, eventId))) return res.status(404).json({ error: 'Billing event not found' });
    const out = await payNowMembersApp(gymId, eventId, actor, { payerMemberId: memberId, requestLocale: getRequestLocale(req) });
    if ('failure' in out) return res.status(out.failure.status).json({ error: out.failure.error, message: out.failure.message });
    res.status(out.result.reused ? 200 : 201).json({ id: out.result.payment_request_id, checkoutUrl: out.result.checkoutUrl });
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

meEventPaymentsRouter.post('/:eventId/cancel', async (req: Request, res: Response, next: NextFunction) => {
  const eventId = parseInt(String(req.params.eventId), 10);
  if (!eventId) return res.status(400).json({ error: 'Invalid id' });
  try {
    const { gymId, memberId, actor } = await caller(req);
    if (!(await ownEvent(gymId, memberId, eventId))) return res.status(404).json({ error: 'Billing event not found' });

    // The provider first, outside any transaction: a payment it settled is completed.
    const { rows: submitted } = await db.query<SubmittedAttempt>(
      `SELECT id, provider_ref, provider_order FROM payment_requests
        WHERE gym_id = ? AND billing_event_id = ? AND transaction_type = 'payment'
          AND status = 'pending' AND provider_ref IS NOT NULL`,
      [gymId, eventId]);
    await reconcileSubmittedAttempts(submitted, req.log as any);

    const outcome = await db.transaction(async (tx) => {
      const { rows: ev } = await tx.query<{ id: number }>(
        `SELECT id FROM billing_events WHERE id = ? AND gym_id = ? AND cancelled_at IS NULL FOR UPDATE`, [eventId, gymId]);
      if (!ev[0]) return 'not_found' as const;
      const { rows } = await tx.query<{ provider_ref: string | null; provider_status: string | null; status: string }>(
        `SELECT provider_ref, provider_status, status FROM payment_requests
          WHERE gym_id = ? AND billing_event_id = ? AND transaction_type = 'payment' FOR UPDATE`,
        [gymId, eventId]);
      if (!rows.some((r) => r.status === 'pending')) return 'nothing_open' as const;
      const attempts: PendingAttempt[] = rows.map((a) => ({ providerRef: a.provider_ref, providerStatus: a.provider_status, status: a.status }));
      const decision = pendingCancellation(attempts);
      if (decision !== 'cancellable') return decision;
      await withBillingEventAudit(tx, gymId, [eventId], 'checkout_cancelled', async () => {
        // `expired`, not `cancelled`: the event is not cancelled (#3309's `cancelled` attempt
        // belongs to a checkout whose event is), so it must keep reading scheduled / failed.
        await tx.query(
          `UPDATE payment_requests SET status = 'expired', page_token = NULL, modified_at = UTC_TIMESTAMP(), modified_by = ?
            WHERE gym_id = ? AND billing_event_id = ? AND transaction_type = 'payment' AND status = 'pending'`,
          [actor, gymId, eventId]);
        await tx.query('UPDATE billing_events SET modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
          [actor, eventId, gymId]);
      });
      return 'cancelled' as const;
    });
    switch (outcome) {
      case 'cancelled':
      case 'nothing_open':
        return res.json({ billing_event_id: eventId, cancelled: true });
      case 'not_found':
        return res.status(404).json({ error: 'Billing event not found' });
      case 'payment_settled':
        return res.status(409).json({ error: 'payment_settled', message: 'This payment has already been completed.' });
      default:
        return res.status(409).json({ error: 'payment_unresolved', message: 'This payment is still being processed.' });
    }
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});
