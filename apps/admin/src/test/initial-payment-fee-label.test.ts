import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { compactInitialPaymentLabel, initialPaymentLineName } from '../app/[locale]/members/productsWorkflowView';

// #3763 — a Membership Fee line of the Initial Payment reads "Membership Fee · <plan>".

const fee = (plan: string) => `Membership Fee · ${plan}`;

describe('#3763 Initial Payment Membership Fee label', () => {
  it('labels a Membership Fee line with the fee and its plan, prorated or not', () => {
    expect(initialPaymentLineName({ name: 'on-line-test', kind: 'membership_fee' }, fee)).toBe('Membership Fee · on-line-test');
    expect(compactInitialPaymentLabel({ name: 'on-line-test', kind: 'membership_fee', quantity: 2 }, fee))
      .toBe('Membership Fee · on-line-test × 2');
  });

  it('keeps every other line, and a line with no kind, as its own name', () => {
    expect(initialPaymentLineName({ name: 'Locker Rental', kind: 'product' }, fee)).toBe('Locker Rental');
    expect(initialPaymentLineName({ name: 'Gold' }, fee)).toBe('Gold');
    expect(initialPaymentLineName({ name: null, kind: 'membership_fee' }, fee)).toBe('—');
  });

  it('both Initial Payment views and the waive confirmation name a line through the helper', () => {
    const src = readFileSync(join(__dirname, '..', 'app', '[locale]', 'members', 'CheckoutSummarySections.tsx'), 'utf8');
    expect(src).toContain('compactInitialPaymentLabel(l, feeLabel)');
    expect(src).toContain("name: initialPaymentLineName(l, feeLabel)");
    expect(src).not.toMatch(/\{l\.name \?\? '—'\}/);
  });

  it('the label is a locale key in every language', () => {
    for (const loc of ['en', 'es', 'ca']) {
      const msgs = JSON.parse(readFileSync(join(__dirname, '..', '..', 'locales', 'base', `${loc}.json`), 'utf8'));
      expect(msgs.members.checkout_membership_fee_line).toContain('{plan}');
    }
  });
});
