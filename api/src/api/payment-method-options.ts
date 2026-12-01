/**
 * #1664 / #3733 — the payment methods an Admin checkout's shared payment modal offers: every active
 * Base Payment Method, named in the request's locale, with whether Gymdesk can process it for this
 * member (`methodAvailability()`). Read by a Draft's `GET /product-sets/:id/review` and by a
 * standalone cart's `GET /members/:id/product-purchases/cart-summary`, so both checkouts offer the
 * same methods with the same reasons. Writes nothing.
 */
import { db } from '../infra/db';
import { methodAvailability, type UnavailableReason } from '../domain/productSetPayment';

export interface PaymentMethodOption {
  code: string;
  name: string;
  available: boolean;
  reason: UnavailableReason | null;
}

/** `tokenMemberId` is the member whose stored Monei token a charge would use. */
export async function loadPaymentMethodOptions(gymId: string, tokenMemberId: number, locale: string): Promise<PaymentMethodOption[]> {
  const { rows: tok } = await db.query<{ n: number }>(
    'SELECT COUNT(*) AS n FROM payment_methods WHERE gym_id = ? AND member_id = ? AND payment_token IS NOT NULL AND sequence_id IS NOT NULL',
    [gymId, tokenMemberId]);
  const hasMoneiToken = Number(tok[0]?.n ?? 0) > 0;
  const { rows: methods } = await db.query<any>(
    `SELECT m.code,
            COALESCE((SELECT t.name FROM base_payment_method_translations t WHERE t.base_payment_method_id = m.id AND t.locale = ?),
                     (SELECT t.name FROM base_payment_method_translations t WHERE t.base_payment_method_id = m.id AND t.locale = 'en'),
                     m.code) AS name
       FROM base_payment_methods m
      WHERE m.status = 'active' AND m.deleted_at IS NULL ORDER BY m.id`, [locale]);
  return methods.map((m: any) => ({ code: String(m.code), name: String(m.name), ...methodAvailability(String(m.code), { hasMoneiToken }) }));
}
