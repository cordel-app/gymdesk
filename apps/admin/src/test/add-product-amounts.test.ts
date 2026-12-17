import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { DEFAULT_GYM_FORMAT, formatGymAmount } from '../lib/gymFormat';

// #4561 — the standalone Add Product selector reads in the staff member's language (the
// owner's answer on the issue: Product names are `display_name`, #4363, and the payment-type
// labels come from the locale files), and every amount the form prints goes through the gym
// formatter rather than an ad hoc `toFixed(2)€`. Wiring pinned from source, like
// add-product-frequency.test.ts.
const FORM = readFileSync(join(__dirname, '..', 'app', '[locale]', 'members', 'AddProductPurchase.tsx'), 'utf8');

describe('Add Product selector (#4561)', () => {
  it('formats every amount through the gym formatter and nothing else', () => {
    expect(FORM).toContain('const money = (n: number) => formatGymAmount(n, gymFmt);');
    expect(FORM).toContain('useGymFormatSettings()');
    expect(FORM).not.toMatch(/toFixed\(/);
  });

  it('builds each option from the localized name, the gym-formatted price and the translated type label', () => {
    const option = FORM.slice(FORM.indexOf('<option key={p.id} value={p.id}>'), FORM.indexOf('</option>', FORM.indexOf('<option key={p.id} value={p.id}>')));
    expect(option).toContain('localizedOptionName(p)');
    expect(option).toContain('f.money(p.price_incl_tax)');
    expect(option).toContain("t('add_product_recurring')");
    expect(option).toContain("t('add_product_one_time')");
  });

  it('prints a price the way the gym formats amounts', () => {
    expect(formatGymAmount(1234.5, DEFAULT_GYM_FORMAT)).toBe('1.234,50 €');
    expect(formatGymAmount(12, { ...DEFAULT_GYM_FORMAT, number_format: 'dot_decimal' })).toBe('12.00 €');
  });
});

describe('the selector’s type labels are translated in every Admin language (#4561)', () => {
  for (const locale of ['en', 'es', 'ca']) {
    it(locale, () => {
      const messages = JSON.parse(readFileSync(join(__dirname, '..', '..', 'locales', 'base', `${locale}.json`), 'utf8'));
      expect(typeof messages.members.add_product_one_time).toBe('string');
      expect(typeof messages.members.add_product_recurring).toBe('string');
    });
  }
});
