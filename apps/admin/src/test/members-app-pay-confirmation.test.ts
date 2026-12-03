import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'fs';
import { join } from 'path';
import {
  MEMBERS_APP_PAYMENT_METHOD, cartCheckoutCommitted, chosenPaymentMethod, paymentActions, recurringForecastShown,
} from '../lib/paymentConfirmation';

// #3313 — choosing Members App only enables Pay and Cancel; the Billing Event and the payment are
// created by Pay's own request. No component-test infra exists for apps/admin, so the wiring is
// read from the source and the decisions are asserted on the pure module.

const DIR = join(__dirname, '..', 'app', '[locale]', 'members');
const REVIEW_MODAL = readFileSync(join(DIR, 'ReviewChangesModal.tsx'), 'utf8');
const ROW = readFileSync(join(DIR, 'MemberExpandedRow.tsx'), 'utf8');

const METHODS = [
  { code: 'members_app', available: true },
  { code: 'monei', available: false },
  { code: 'cash', available: true },
];

describe('#3313 payment method choice', () => {
  it('no selection leaves Pay disabled and Cancel enabled', () => {
    const chosen = chosenPaymentMethod(METHODS, '');
    expect(chosen).toBeNull();
    expect(paymentActions({ chosen, loading: false, busy: false })).toEqual({ pay: false, cancel: true });
  });

  it('selecting Members App enables Pay and Cancel', () => {
    const chosen = chosenPaymentMethod(METHODS, MEMBERS_APP_PAYMENT_METHOD);
    expect(chosen?.code).toBe('members_app');
    expect(paymentActions({ chosen, loading: false, busy: false })).toEqual({ pay: true, cancel: true });
  });

  it('an unavailable method is never chosen, and nothing is enabled while Pay runs', () => {
    expect(chosenPaymentMethod(METHODS, 'monei')).toBeNull();
    const chosen = chosenPaymentMethod(METHODS, 'cash');
    expect(paymentActions({ chosen, loading: true, busy: false }).pay).toBe(false);
    expect(paymentActions({ chosen, loading: false, busy: true })).toEqual({ pay: false, cancel: false });
  });

});

// #3733 — every Admin checkout is the one ReviewChangesModal; the standalone cart's own modal is gone.
describe('#3733 standalone cart Save & Pay uses the shared modal', () => {
  it('Save & Pay opens the shared modal on the standalone cart', () => {
    expect(existsSync(join(DIR, 'StandaloneCartPayModal.tsx'))).toBe(false);
    expect(ROW).toMatch(/target === 'cart'\) setCartPayOpen\(true\)/);
    expect(ROW).toMatch(/<ReviewChangesModal\s+standaloneCartMemberId=\{memberId\}\s+open=\{cartPayOpen\}/);
    expect(ROW).not.toMatch(/product-purchases\/checkout/);
  });

  it('reads the cart Summary, and only Pay posts the checkout with the chosen method', () => {
    expect(REVIEW_MODAL).toContain('/product-purchases/cart-summary');
    const confirm = REVIEW_MODAL.slice(REVIEW_MODAL.indexOf('async function confirm()'), REVIEW_MODAL.indexOf('if (!open) return null'));
    expect(confirm).toMatch(/if \(inFlight\.current\)/);
    expect(confirm.indexOf('apiFetch<Review>(reviewPath)')).toBeLessThan(confirm.indexOf('product-purchases/checkout'));
    expect(confirm).toMatch(/purchase_ids: fresh\.purchase_ids \?\? \[\], \.\.\.\(owesNow \? \{ method: chosen!\.code \} : \{\}\)/);
    // The method picker is the shared one; choosing calls nothing.
    expect(REVIEW_MODAL).toMatch(/onChange=\{setMethod\}/);
  });

  it('the forecast is omitted when nothing recurs, kept when it does', () => {
    expect(recurringForecastShown({ standaloneCart: true, forecast: null })).toBe(false);
    expect(recurringForecastShown({ standaloneCart: false, forecast: { dates: [] } })).toBe(false);
    expect(recurringForecastShown({ standaloneCart: false, forecast: { dates: [{}] } })).toBe(true);
    // A forecast that could not be read still says so.
    expect(recurringForecastShown({ standaloneCart: false, forecast: null })).toBe(true);
  });

  it('maps the cart checkout answer to the shared outcome', () => {
    expect(cartCheckoutCommitted({ checkoutUrl: 'https://pay/x' })).toEqual({ activated: false, checkoutUrl: 'https://pay/x', outcome: 'awaiting' });
    expect(cartCheckoutCommitted({ checkoutUrl: null, outcome: 'paid' })).toEqual({ activated: true, checkoutUrl: null, outcome: 'paid' });
    expect(cartCheckoutCommitted({ checkoutUrl: null, outcome: 'failed' }).outcome).toBe('failed');
    expect(cartCheckoutCommitted({ checkoutUrl: 'x', outcome: 'pending' })).toEqual({ activated: false, checkoutUrl: null, outcome: 'pending' });
  });

  it('#3845: a cart that owed nothing is complete, never an error', () => {
    expect(cartCheckoutCommitted({ checkoutUrl: null, outcome: 'completed' })).toEqual({ activated: true, checkoutUrl: null, outcome: 'activated' });
  });
});

describe('#3313 Draft review modal', () => {
  it('Pay is enabled by the shared rule and the second action reads Cancel', () => {
    expect(REVIEW_MODAL).toMatch(/chosenPaymentMethod\(methods, method\)/);
    expect(REVIEW_MODAL).toMatch(/saveDisabled=\{!actions\.pay\}/);
    expect(REVIEW_MODAL).toMatch(/cancelLabel=\{t\('cancel'\)\}/);
  });
});
