// #3612 — the Billing Event cancel recognises the cart confirmation refusal by its shape.
import { describe, expect, it } from 'vitest';
import { linkedCartOf } from '../app/[locale]/payments/billing-events/linkedCartCancel';

const refusal = (cart: unknown, error = 'cart_cancellation_confirmation_required', status = 409) =>
  Object.assign(new Error(error), { status, body: { error, cart } });

describe('linkedCartOf', () => {
  it('reads the cart a confirmation refusal names', () => {
    expect(linkedCartOf(refusal({ id: 7, name: 'Gym - Locker', created_at: '2026-11-29T10:00:00Z' })))
      .toEqual({ id: 7, name: 'Gym - Locker', created_at: '2026-11-29T10:00:00Z' });
  });
  it('treats a blank name as none', () => {
    expect(linkedCartOf(refusal({ id: 7, name: '  ', created_at: '2026-11-29T10:00:00Z' }))?.name).toBeNull();
  });
  it('answers null for any other failure', () => {
    expect(linkedCartOf(new Error('boom'))).toBeNull();
    expect(linkedCartOf(refusal({ id: 7, created_at: 'x' }, 'payment_unresolved'))).toBeNull();
    expect(linkedCartOf(refusal({ id: 7, created_at: 'x' }, undefined, 400))).toBeNull();
    expect(linkedCartOf(refusal(null))).toBeNull();
    expect(linkedCartOf(refusal({ id: '7', created_at: 'x' }))).toBeNull();
  });
});
