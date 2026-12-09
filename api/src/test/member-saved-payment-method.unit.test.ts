// #4124 — the Members App's decisions about paying with the saved payment method. In the API
// suite because CI runs `npm test` in `api/` only.
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import {
  SAVED_METHOD_PAY_BODY, savedMethodLabel, savedMethodOffer, savedMethodPayBody, savedPayNext,
} from '../../../apps/member/src/lib/savedPaymentMethod';
import { buildCheckoutUrl, pageTokenOfCheckoutUrl } from '../domain/checkoutUrl';

const MEMBER_SRC = join(__dirname, '../../../apps/member/src');

describe('savedMethodOffer()', () => {
  it('offers the saved method only when the API says it can pay', () => {
    expect(savedMethodOffer({ usable_for_payment: true, payment_method: { card_brand: 'visa', card_last4: '4242' } }))
      .toEqual({ brand: 'visa', last4: '4242' });
    expect(savedMethodOffer({ usable_for_payment: false, payment_method: { card_brand: 'visa', card_last4: '4242' } })).toBeNull();
    expect(savedMethodOffer({ payment_method: { card_brand: 'visa', card_last4: '4242' } })).toBeNull();
    expect(savedMethodOffer(null)).toBeNull();
  });

  it('still offers a usable method whose brand or digits were never stored', () => {
    expect(savedMethodOffer({ usable_for_payment: true, payment_method: null })).toEqual({ brand: null, last4: null });
  });
});

describe('savedMethodLabel()', () => {
  it('identifies the method by brand and last four digits only', () => {
    expect(savedMethodLabel({ brand: 'visa', last4: '4242' })).toBe('Visa •••• 4242');
    expect(savedMethodLabel({ brand: null, last4: '4242' })).toBe('•••• 4242');
    expect(savedMethodLabel({ brand: 'mastercard', last4: null })).toBe('Mastercard');
    expect(savedMethodLabel({ brand: null, last4: null })).toBeNull();
  });
});

describe('savedPayNext()', () => {
  it('maps each API outcome to what the app does next', () => {
    expect(savedPayNext({ outcome: 'paid' })).toEqual({ kind: 'success' });
    expect(savedPayNext({ outcome: 'pending' })).toEqual({ kind: 'success' });
    expect(savedPayNext({ outcome: 'failed' })).toEqual({ kind: 'failure' });
    expect(savedPayNext({ outcome: 'error' })).toEqual({ kind: 'use_other' });
    expect(savedPayNext({ outcome: 'authentication_required', redirectUrl: 'https://3ds.test/x' }))
      .toEqual({ kind: 'challenge', url: 'https://3ds.test/x' });
  });

  it('never treats an unreadable answer as paid', () => {
    expect(savedPayNext(null)).toEqual({ kind: 'use_other' });
    expect(savedPayNext({ outcome: 'authentication_required', redirectUrl: '' } as any)).toEqual({ kind: 'use_other' });
    expect(savedPayNext({ checkoutUrl: 'https://pay.test/x' } as any)).toEqual({ kind: 'use_other' });
  });

  it('sends the choice the API reads', () => {
    expect(JSON.parse(SAVED_METHOD_PAY_BODY)).toEqual({ payment_choice: 'saved' });
  });
});

describe('savedMethodPayBody() (stage 2)', () => {
  it("keeps the cart's expected_amount beside the choice", () => {
    expect(JSON.parse(savedMethodPayBody(JSON.stringify({ expected_amount: 12.5 })))).toEqual({ expected_amount: 12.5, payment_choice: 'saved' });
  });
  it('is the choice alone for a Pay that sends no body', () => {
    for (const body of [undefined, null, '', 'not json', '[]']) {
      expect(JSON.parse(savedMethodPayBody(body))).toEqual({ payment_choice: 'saved' });
    }
  });
});

describe('the cart Pay buttons offer the saved method (stage 2)', () => {
  const read = (rel: string) => readFileSync(join(MEMBER_SRC, rel), 'utf8');
  it('both cart Pay routes are started through the prompt, with their expected_amount body', () => {
    for (const file of ['components/MemberCart.tsx', 'app/[locale]/membership/page.tsx']) {
      const src = read(file);
      const payCart = src.slice(src.indexOf('function payCart('), src.indexOf('async function checkoutStandalone('));
      expect(payCart).toContain('/save-and-pay`');
      expect(payCart).toContain("'/me/cart/checkout'");
      expect(payCart.match(/savedPay\.begin\(/g)).toHaveLength(2);
      expect(payCart.match(/body: checkoutRequestBody\(/g)).toHaveLength(2);
      expect(payCart.match(/afterFailedAttempt:/g)).toHaveLength(2);
    }
  });
});

describe('pageTokenOfCheckoutUrl()', () => {
  it('reads the page token of a hosted checkout URL', () => {
    expect(pageTokenOfCheckoutUrl(buildCheckoutUrl('https://pay.test', 'abc-123', 'es'))).toBe('abc-123');
    expect(pageTokenOfCheckoutUrl(buildCheckoutUrl('', 'abc', null))).toBe('abc');
  });
  it('answers null for anything else', () => {
    expect(pageTokenOfCheckoutUrl('https://pay.test/es/checkout')).toBeNull();
    expect(pageTokenOfCheckoutUrl('')).toBeNull();
    expect(pageTokenOfCheckoutUrl(undefined)).toBeNull();
  });
});

describe('the prompt is offered by every stage 1 Pay button', () => {
  const read = (rel: string) => readFileSync(join(MEMBER_SRC, rel), 'utf8');
  it('the cart and the My Products page go through useSavedMethodPay()', () => {
    for (const file of ['components/MemberCart.tsx', 'app/[locale]/membership/page.tsx']) {
      const src = read(file);
      expect(src).toContain('useSavedMethodPay()');
      expect(src).toContain('{savedPay.prompt}');
    }
  });
  it('the prompt has its copy in every language', () => {
    for (const locale of ['en', 'es', 'ca']) {
      const msgs = JSON.parse(readFileSync(join(MEMBER_SRC, `../locales/base/${locale}.json`), 'utf8')).saved_method;
      for (const key of ['title', 'body', 'generic_method', 'use_saved', 'use_other', 'processing', 'could_not_use']) {
        expect(msgs[key], `${locale}.${key}`).toBeTruthy();
      }
      expect(msgs.body).toContain('{amount}');
      expect(msgs.body).toContain('{method}');
    }
  });
});
