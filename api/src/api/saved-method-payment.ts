/**
 * #4124 — the member pays with their saved payment method instead of the hosted checkout.
 *
 * The Members App's Pay routes are unchanged: each one still writes (or reuses) the Billing Event
 * and its `payment_requests` attempt and answers a hosted `checkoutUrl`. When the member chose
 * their saved card (`payment_choice: 'saved'` in the body), `savedMethodChoice()` takes that
 * answer and, instead of sending the member to the hosted page, confirms **the same provider
 * payment** with the payer's stored token (`PaymentProvider.confirmWithSavedMethod()`). Because
 * it is one provider payment on one attempt of one event, a retry, a double click or a later
 * hosted checkout can never collect it twice.
 *
 * The outcome is settled only through `settleFromProviderLookup()` — the provider's own answer,
 * read back, through the webhook's settle function (#2087). A challenge (3-D Secure) is reported
 * as `authentication_required` with the provider's URL; the member returns to the existing
 * payment return page, which confirms as it does after a hosted checkout.
 *
 * The token and sequence id never leave this module: they are not returned, logged or audited.
 */
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { failureFields } from '../infra/cartConfirmation';
import { db } from '../infra/db';
import { getTenantContext } from '../infra/tenantContext';
import { logger } from '../lib/logger';
import { getPaymentProvider } from '../payments';
import { CARD_UPDATE_SOURCE } from '../domain/storedCards';
import { pageTokenOfCheckoutUrl } from '../domain/checkoutUrl';
import { resolveRequestActor } from '../domain/auditActor';
import { resolvePayerFor } from './payer-resolution';
import { settleFromProviderLookup } from './payment-settlement';
import { recordProviderCallError } from './provider-call-error';
import { PaymentTokenUnreadable, readCardCredentials } from './payment-token';

/** What the member is shown of their saved method: never the token. */
export interface SavedMethodView {
  usable: boolean;
  brand: string | null;
  last4: string | null;
}

/** What a screen shows of it: `readCardCredentials()` gives what charges it. */
interface StoredMethod { card_brand: string | null; card_last4: string | null }

/**
 * The stored method `memberId` may pay with themselves: their own row, with a token and its
 * sequence id (the rule the stored-token charges use). A member whose family owner pays (#2123)
 * has none here, since they cannot raise a payment at all.
 */
async function loadStoredMethod(gymId: string, memberId: number): Promise<StoredMethod | null> {
  const payer = await resolvePayerFor(db, gymId, memberId);
  if (payer.viaFamily) return null;
  const { rows } = await db.query<StoredMethod>(
    `SELECT card_brand, card_last4 FROM payment_methods
      WHERE gym_id = ? AND member_id = ? AND payment_token IS NOT NULL AND payment_token <> ''
        AND sequence_id IS NOT NULL AND sequence_id <> ''
      ORDER BY COALESCE(updated_at, created_at) DESC, id DESC LIMIT 1`,
    [gymId, memberId]);
  return rows[0] ?? null;
}

export async function savedMethodView(gymId: string, memberId: number): Promise<SavedMethodView> {
  const m = await loadStoredMethod(gymId, memberId);
  return { usable: m != null, brand: m?.card_brand ?? null, last4: m?.card_last4 ?? null };
}

/**
 * `paid` / `failed`: the provider answered and the attempt holds that outcome.
 * `authentication_required`: the member must be sent to `redirectUrl`.
 * `pending`: confirmed, the provider has no outcome yet (the webhook settles it).
 * `error`: the saved method could not be used; nothing was collected and the same payment can
 *          still be paid through the hosted checkout.
 */
export type SavedMethodOutcome =
  | { outcome: 'paid' | 'failed' | 'pending' | 'error' }
  | { outcome: 'authentication_required'; redirectUrl: string };

export class SavedMethodRefused extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

type Log = Pick<typeof logger, 'info' | 'warn' | 'error'>;

/**
 * Pays the pending attempt a hosted checkout was just issued for (`pageToken`) with the member's
 * saved method. The attempt already exists (#1325 stage 2c); its page token is spent first, under
 * the row lock, so the hosted link and a second submission cannot both act on it.
 */
export async function payWithSavedMethod(input: {
  gymId: string; memberId: number; pageToken: string; actor: string | null; log?: Log;
}): Promise<SavedMethodOutcome> {
  const { gymId, memberId } = input;
  const log = input.log ?? logger;
  const method = await loadStoredMethod(gymId, memberId);
  if (!method) throw new SavedMethodRefused(409, 'saved_method_unavailable', 'No saved payment method can be used');
  // #4688: read before the page token is spent, so an unreadable card leaves the hosted link usable.
  const credentials = await readCardCredentials(db, { gymId, memberId }, 'saved method payment', log);
  if (!credentials) throw new SavedMethodRefused(409, 'saved_method_unavailable', 'No saved payment method can be used');
  const { paymentToken, sequenceId } = credentials;

  const attempt = await db.transaction(async (tx) => {
    const { rows } = await tx.query<any>(
      `SELECT id, billing_event_id, provider_ref, provider_order, amount, source, member_id, payer_member_id
         FROM payment_requests
        WHERE gym_id = ? AND page_token = ? AND status = 'pending' FOR UPDATE`,
      [gymId, input.pageToken]);
    const pr = rows[0];
    if (!pr) return null;
    // A card registration is not a payment, and only the payer's own attempt is theirs to pay.
    if (pr.source === CARD_UPDATE_SOURCE || !(parseFloat(pr.amount) > 0) || !pr.provider_ref) return null;
    if (Number(pr.payer_member_id ?? pr.member_id) !== memberId) return null;
    await tx.query(
      `UPDATE payment_requests
          SET page_token = NULL, page_token_expires = NULL,
              consent_given_at = COALESCE(consent_given_at, UTC_TIMESTAMP()),
              modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE id = ? AND gym_id = ?`,
      [input.actor ?? 'System', pr.id, gymId]);
    return {
      id: Number(pr.id), billingEventId: pr.billing_event_id == null ? null : Number(pr.billing_event_id),
      providerRef: String(pr.provider_ref), providerOrder: String(pr.provider_order),
    };
  });
  if (!attempt) throw new SavedMethodRefused(409, 'saved_method_unavailable', 'This payment cannot be paid with the saved payment method');

  const provider = getPaymentProvider();
  let redirectUrl: string | null;
  try {
    const answer = await provider.confirmWithSavedMethod({ providerRef: attempt.providerRef, paymentToken });
    redirectUrl = answer.redirectUrl;
  } catch (err) {
    // The provider refused or never answered: nothing is known to be collected, the attempt stays
    // pending and the member can pay the same payment through the hosted checkout.
    await recordProviderCallError({
      gymId, paymentRequestId: attempt.id, billingEventId: attempt.billingEventId, orderId: attempt.providerOrder, err,
      secrets: [paymentToken, sequenceId], actor: input.actor, context: 'saved method payment', log,
    });
    return { outcome: 'error' };
  }
  if (redirectUrl) return { outcome: 'authentication_required', redirectUrl };

  // The outcome is the provider's, read back and settled by the one settle function (#2087).
  try {
    const payload = await provider.getPaymentStatus(attempt.providerRef);
    if (payload.orderId !== attempt.providerOrder) {
      log.error({ paymentRequestId: attempt.id }, 'saved method payment: provider order id does not match the payment request');
      return { outcome: 'pending' };
    }
    const settled = await settleFromProviderLookup(payload, { via: 'confirm', log });
    if (settled.kind === 'settled' || settled.kind === 'already_processed') {
      return { outcome: settled.status === 'completed' ? 'paid' : settled.status === 'pending' ? 'pending' : 'failed' };
    }
    return { outcome: 'pending' };
  } catch (err) {
    // Confirmed, but the read-back failed: the webhook (or the cleanup) settles it.
    log.warn({ gymId, ...failureFields(err, [paymentToken, sequenceId]), paymentRequestId: attempt.id }, 'saved method payment: provider read-back failed');
    return { outcome: 'pending' };
  }
}

/**
 * Route middleware for a member Pay route. With no `payment_choice` (or `'hosted'`) the route is
 * untouched. With `'saved'` the route runs as always and its hosted answer (`checkoutUrl`, or Save & Pay's `checkout_url`) is
 * replaced by the outcome of paying that same attempt with the saved method. A member with no
 * usable saved method is refused before the route writes anything.
 */
export function savedMethodChoice(resolveMember: (req: Request) => Promise<number>): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction) => {
    const choice = req.body?.payment_choice;
    if (choice === undefined || choice === null || choice === 'hosted') return next();
    if (choice !== 'saved') return res.status(400).json({ error: "payment_choice must be 'saved' or 'hosted'" });
    try {
      const ctx = getTenantContext(req);
      const memberId = await resolveMember(req);
      const method = await loadStoredMethod(ctx.gymId, memberId);
      if (!method) {
        return res.status(409).json({ error: 'saved_method_unavailable', message: 'No saved payment method can be used' });
      }
      // #4688: a card that cannot be read is refused here too, before the route writes anything.
      await readCardCredentials(db, { gymId: ctx.gymId, memberId }, 'saved method payment', (req as any).log);
      const sendJson = res.json.bind(res);
      res.json = ((body: any) => {
        const pageToken = res.statusCode < 300 ? pageTokenOfCheckoutUrl(body?.checkoutUrl ?? body?.checkout_url) : null;
        if (!pageToken) return sendJson(body);
        payWithSavedMethod({ gymId: ctx.gymId, memberId, pageToken, actor: resolveRequestActor(ctx), log: (req as any).log })
          .then((out) => { res.status(200); sendJson(out); })
          .catch((err) => {
            if (err instanceof SavedMethodRefused || err instanceof PaymentTokenUnreadable) { res.status(err.status); sendJson({ error: err.code, message: err.message }); return; }
            next(err);
          });
        return res;
      }) as Response['json'];
      next();
    } catch (err: any) {
      if (err instanceof PaymentTokenUnreadable) return res.status(err.status).json({ error: err.code, message: err.message });
      if (err?.status) return res.status(err.status).json({ error: err.message });
      next(err);
    }
  };
}

/**
 * The middleware every member Pay route mounts: the caller is the signed-in member, never named
 * by the request (#1036). `./me` is loaded on first use because it mounts this middleware itself.
 */
export const savedMethodChoiceOfCaller = savedMethodChoice(async (req) => {
  const { resolveMemberId } = await import('./me');
  const ctx = getTenantContext(req);
  return resolveMemberId(ctx.gymId, ctx);
});
