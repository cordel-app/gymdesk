// #3612 — the pending cart a Billing Event belongs to, as `POST /payments/billing-events/:id/cancel`
// names it when cancelling the event also cancels the cart. Pure: the dialog only draws it.

export interface LinkedCart {
  id: number;
  name: string | null;
  created_at: string;
}

export const CART_CONFIRMATION_REQUIRED = 'cart_cancellation_confirmation_required';

/** The cart a cancel refusal names, recognised by shape (status, code and a usable cart), else `null`. */
export function linkedCartOf(err: unknown): LinkedCart | null {
  const e = err as { status?: number; body?: { error?: unknown; cart?: unknown } } | null;
  if (!e || e.status !== 409 || e.body?.error !== CART_CONFIRMATION_REQUIRED) return null;
  const cart = e.body.cart as Partial<LinkedCart> | undefined;
  if (!cart || typeof cart.id !== 'number' || typeof cart.created_at !== 'string') return null;
  return { id: cart.id, name: typeof cart.name === 'string' && cart.name.trim() ? cart.name : null, created_at: cart.created_at };
}
