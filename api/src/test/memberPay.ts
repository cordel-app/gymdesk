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
