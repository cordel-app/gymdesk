import { paymentDescriptionForEvent } from './purchases';
import { resolvePayerFor } from './payer-resolution';
import { recordPaymentAttempt } from './payment-attempt';
import crypto from 'crypto';
import { payerCheckoutUrl } from './checkout-url';
import { Router, Request, Response, NextFunction } from 'express';
import { db } from '../infra/db';
import { resolveRequestActor } from '../domain/auditActor';
import { openInitialEventForAssignment } from './product-set-bridge';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { getPaymentProvider } from '../payments';
import { toMinorUnits } from '../payments/money';
import { parseQuery, z } from '../infra/validate';
import { currentMembershipFee } from './membership-fee-pricing';
import { CARD_UPDATE_SOURCE } from '../domain/storedCards';
import { ANCHOR_PLAN_SNAPSHOT_VALUE_SQL, assignmentOfLegacyIdSql } from '../domain/planAssignments';

export const paymentRequestsRouter = Router();

// Module-level read gate (requireModuleAccess('PAYMENTS')) applied in app.ts

const PR_STATUSES = ['pending', 'completed', 'failed', 'expired', 'expired_24h', 'cancelled'] as const;

paymentRequestsRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  const { gymId } = getTenantContext(req);
  const q = parseQuery(req, res, z.object({
    member_id: z.coerce.number().int().positive().optional(),
    status: z.enum(PR_STATUSES).optional(),
  }));
  if (!q) return;

  try {
    // #788: card verifications carry no money and no charge type — they are read
    // through GET /payment-methods, not as a 0.00 payment in this list.
    const params: (string | number)[] = [gymId, CARD_UPDATE_SOURCE];
    let where = 'WHERE pr.gym_id = ? AND pr.source <> ?';
    if (q.member_id !== undefined) { where += ' AND pr.member_id = ?'; params.push(q.member_id); }
    if (q.status) { where += ' AND pr.status = ?'; params.push(q.status); }

    const { rows } = await db.query(
      `SELECT pr.id, pr.anchor_plan_snapshot_id AS user_membership_id, pr.member_id, pr.amount, pr.currency,
              pr.status, pr.provider, pr.provider_order, pr.provider_ref,
              pr.source, pr.created_by, pr.created_at, pr.completed_at,
              pr.modified_at, pr.modified_by, pr.updated_at,
              pr.transaction_type, pr.refund_of_payment_request_id,
              m.name AS member_name
       FROM payment_requests pr
       JOIN members m ON m.id = pr.member_id
       ${where}
       ORDER BY pr.created_at DESC`,
      params,
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

paymentRequestsRouter.get('/:id', async (req: Request, res: Response, next: NextFunction) => {
  const { gymId } = getTenantContext(req);
  try {
    const { rows } = await db.query(
      // Excluded here too, not only from the list: a card verification reachable
      // by id would render in the staff transaction detail view as a 0.00
      // payment with no charge type.
      `SELECT pr.*, m.name AS member_name, m.email AS member_email
       FROM payment_requests pr
       JOIN members m ON m.id = pr.member_id
       WHERE pr.id = ? AND pr.gym_id = ? AND pr.source <> ?`,
      [Number(req.params.id), gymId, CARD_UPDATE_SOURCE],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Not found' });
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

paymentRequestsRouter.post(
  '/',
  requireModuleWrite('PAYMENTS'),
  async (req: Request, res: Response, next: NextFunction) => {
    const { gymId } = getTenantContext(req);
    const { user_membership_id } = req.body as { user_membership_id?: number };

    if (!user_membership_id) {
      return res.status(400).json({ error: 'user_membership_id is required' });
    }

    try {
      const { rows: umRows } = await db.query<{
        member_id: number;
        membership_plan_id: number;
        member_email: string;
        member_name: string;
      }>(
        `SELECT um.member_id, um.membership_plan_id,
                m.email AS member_email, m.name AS member_name
         FROM plan_snapshots um
         JOIN members m ON m.id = um.member_id
         WHERE ${assignmentOfLegacyIdSql('?', 'um')} AND um.gym_id = ?
           AND um.status NOT IN ('active_cancel_at_period_end', 'to_be_reactivated', 'to_be_canceled_immediately', 'cancelled', 'superseded')`,
        [user_membership_id, gymId],
      );
      if (!umRows[0]) return res.status(404).json({ error: 'Membership not found' });
      const um = umRows[0];

      // #635 stage 15 — what to ask for is the Membership Fee resolved on the
      // cycle this assignment is next charged for, not a stored number: a
      // request raised during a Free Period, or after an applied Promotion's
      // timeline has ended, has to ask for what the nightly run would take.
      const fee = await currentMembershipFee(gymId, Number(user_membership_id));
      if (fee == null) return res.status(404).json({ error: 'Membership not found' });
      if (!(fee > 0)) {
        return res.status(400).json({ error: 'This membership owes nothing for its current billing cycle' });
      }

      const { rows: ctRows } = await db.query<{ id: number }>(
        `SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1`,
      );
      if (!ctRows[0]) return res.status(500).json({ error: 'charge_type membership_fee not configured' });

      // #1325 PR 3b: a Pending Payment assignment's version already holds its
      // initial Billing Event; the link raised here is an attempt on it, for
      // the amount that event owes.
      const open = await openInitialEventForAssignment(db, gymId, Number(user_membership_id));
      // #2533 stage 2: a cancelled initial event is closed; no new attempt on it.
      if (open?.cancelled) return res.status(409).json({ error: 'billing_event_cancelled', message: 'The payment of this membership was cancelled.' });
      const charged = open ? open.amount : fee;
      const amount = toMinorUnits(charged);
      // #2123: a family obligation is paid by the Family Owner, who also gets the checkout link.
      const payer = await resolvePayerFor(db, gymId, um.member_id);
      const orderId = crypto.randomUUID();
      const pageToken = crypto.randomUUID();
      const pageTokenExpires = new Date(Date.now() + 10 * 60 * 1000);

      req.log.info({ orderId, memberId: um.member_id, amount }, 'Payment request created');

      const provider = getPaymentProvider();
      const result = await provider.createPaymentRequest({
        orderId,
        amount,
        currency: 'EUR',
        // #3288: a retry of a checkout sends the purchase name its first attempt sent.
        description: await paymentDescriptionForEvent(db, gymId, open?.eventId, 'Membership fee'),
        memberEmail: um.member_email,
        okUrl: process.env.PAYMENT_OK_URL ?? '',
        koUrl: process.env.PAYMENT_KO_URL ?? '',
        notificationUrl: process.env.PAYMENT_NOTIFICATION_URL ?? '',
      });

      req.log.info({ orderId, providerOrderId: result.providerOrderId }, 'Provider API call succeeded');

      const { rows: prevAttempt } = open
        ? await db.query<{ n: number }>('SELECT COALESCE(MAX(attempt), 0) AS n FROM payment_requests WHERE billing_event_id = ?', [open.eventId])
        : { rows: [{ n: 0 }] };
      const { insertId } = await db.query(
        `INSERT INTO payment_requests
           (gym_id, anchor_plan_snapshot_id, member_id, payer_member_id, amount, currency, charge_type_id, billing_event_id,
            status, provider, provider_order, provider_ref, page_token, page_token_expires,
            created_by, source, attempt)
         VALUES (?, ${ANCHOR_PLAN_SNAPSHOT_VALUE_SQL}, ?, ?, ?, 'EUR', ?, ?, 'pending', 'monei', ?, ?, ?, ?, ?, 'admin', ?)`,
        [
          gymId, user_membership_id, gymId, um.member_id, payer.payerMemberId, charged.toFixed(2), ctRows[0].id, open ? open.eventId : null,
          orderId, result.providerOrderId, pageToken, pageTokenExpires,
          resolveRequestActor(getTenantContext(req)), Number(prevAttempt[0]?.n ?? 0) + 1,
        ],
      );

      await recordPaymentAttempt(db, insertId);
      const checkoutUrl = await payerCheckoutUrl({ gymId, memberId: payer.payerMemberId, pageToken });
      res.status(201).json({ id: insertId, checkoutUrl });
    } catch (err) {
      req.log.error({ err: (err as Error).message }, 'Payment request creation failed');
      next(err);
    }
  },
);
