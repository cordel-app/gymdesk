import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { planCardBenefits } from '../app/[locale]/plans/planProfile';

// #4071 — the Membership Plan card's product summary shows each line's own
// Product frequency and an Optional chip for a line with `mandatory === false`.
const tFreq = (key: string) => `[${key}]`;
const PLANS_DIR = join(__dirname, '..', 'app', '[locale]', 'plans');

describe('Membership Plan card product summary (#4071)', () => {
  const rows = [
    { product_id: 1, product_name: 'Locker', quantity: 1, product_billing_frequency: 'month', mandatory: false },
    { product_id: 2, product_name: 'Insurance', quantity: 1, product_billing_frequency: 'year', mandatory: true },
    { product_id: 3, product_name: 'PT Pack', quantity: 2, product_billing_frequency: 'once', mandatory: 0 },
    { product_id: 4, product_name: 'Towel', quantity: 1, product_billing_frequency: null },
  ];

  it("uses each Product's own frequency through the shared labels", () => {
    const out = planCardBenefits(rows, tFreq);
    expect(out.map((b) => b.frequencyLabel)).toEqual(['[frequency_month]', '[frequency_year]', '[frequency_once]', null]);
  });

  it('marks only optional lines (mandatory false) as Optional', () => {
    expect(planCardBenefits(rows, tFreq).map((b) => b.optional)).toEqual([true, false, true, false]);
  });

  it('keeps the names, quantities and order', () => {
    expect(planCardBenefits(rows, tFreq).map((b) => b.label)).toEqual(['Locker', 'Insurance', '2 × PT Pack', 'Towel']);
  });

  it('the card renders the frequency and the Optional chip', () => {
    const card = readFileSync(join(PLANS_DIR, 'PlanCard.tsx'), 'utf-8');
    const page = readFileSync(join(PLANS_DIR, 'page.tsx'), 'utf-8');
    expect(card).toContain("t('viewer_optional_tag')");
    expect(card).toContain('b.frequencyLabel');
    expect(page).toContain('benefits: planCardBenefits(rows, tFreq)');
  });
});
