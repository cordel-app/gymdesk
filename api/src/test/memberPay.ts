import type { Response } from 'supertest';
import { db } from '../infra/db';
import { commitCharge, createProductSetCheckout } from '../api/product-set-checkout';

/**
 * #3609 / #4121 — staff Save & Pay to the Members App leaves the version Pending Payment with **no**
 * Billing Event and **no** payment attempt; the attempt and the hosted checkout are the member's Pay
 * (`POST /me/payment-requests` → `createProductSetCheckout()`). A test that needs that attempt
 * wraps the staff response in this, which performs the member's Pay and reports its
 * `payment_request_id` / `checkout_url` on the response body as the old staff answer did.
 * Any other response (an error, a member's own Save & Pay, a manual method) is returned untouched.
 */
export async function withMemberPay(res: Response): Promise<Response> {
  const body = res.body ?? {};
  if (res.status !== 201 || body.status !== 'pending_payment' || body.payment_request_id != null || body.product_set_id == null) {
    return res;
  }
  const { rows } = await db.query<any>('SELECT * FROM product_sets WHERE id = ?', [body.product_set_id]);
  const set = rows[0];
  const { startsAt, charge } = await commitCharge(set.gym_id, set);
  const checkout = await createProductSetCheckout({
    gymId: set.gym_id, productSetId: Number(set.id), memberId: Number(set.owner_member_id), memberEmail: '',
    startsAt, charge: charge ?? ({ amount: Number(body.amount) } as any), actor: 'Member',
  });
  body.payment_request_id = checkout.paymentRequestId;
  body.billing_event_id = checkout.billingEventId;
  body.checkout_url = checkout.checkoutUrl;
  return res;
}

/**
 * #4121 stage 2 — staff handing a standalone one-time checkout to the Members App (the cart's
 * `POST /members/:id/product-purchases/checkout` with no method or `members_app`, a staff one-time
 * purchase, a draft's `/pay`) leave the purchases Pending Payment with **no** Billing Event and no
 * attempt; the member's Pay (`payHandedOffCart()`) writes them. A test that needs them wraps the
 * staff response in this, which performs that Pay and reports `billingEventId` / `checkoutUrl` /
 * `paymentRequestId` on the body as the old staff answer did. Anything else is returned untouched.
 */
export async function withMemberCartPay(res: Response): Promise<Response> {
  const body = res.body ?? {};
  if (res.status !== 201 || body.checkoutUrl != null || body.completed === true) return res;
  const lineIds: number[] = Array.isArray(body.purchaseIds) ? body.purchaseIds.map(Number)
    : body.purchaseId != null && body.kind === 'one_time' ? [Number(body.purchaseId)] : [];
  if (lineIds.length === 0 || (body.billingEventId != null)) return res;
  const { payHandedOffCart } = await import('../api/cart-checkout');
  const { rows } = await db.query<any>(
    `SELECT gym_id, member_id, purchase_id FROM (
       SELECT gym_id, member_id, purchase_id, source_id, status FROM product_oneoff_snapshots
       UNION ALL SELECT gym_id, member_id, purchase_id, source_id, status FROM product_session_snapshots
     ) s WHERE s.source_id = ? AND s.status = 'pending_payment'`, [lineIds[0]]);
  if (!rows[0]) return res;
  const paid = await payHandedOffCart({
    gymId: rows[0].gym_id, memberId: Number(rows[0].member_id), cartId: Number(rows[0].purchase_id),
    memberEmail: '', actorName: 'Member',
  });
  if (!paid) return res;
  body.billingEventId = paid.billingEventId;
  body.paymentRequestId = paid.paymentRequestId;
  body.checkoutUrl = paid.checkoutUrl;
  return res;
}
