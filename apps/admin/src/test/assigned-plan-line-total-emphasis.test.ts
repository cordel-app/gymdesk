import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { assignedBenefitPriceDisplay } from '@/lib/benefitPriceDisplay';
import { formatBenefitPrice } from '@/components/ProductBenefits';

// #3694 — on the Assigned Membership Plan grid the line total is the price
// that reads first, with `quantity × unit` under it. Presentation only: every
// figure is the server's, so these cases feed the server's unit and line
// figures in and check which one leads.

const SRC = join(__dirname, '..');
const LOCALES_DIR = join(__dirname, '..', '..', 'locales', 'base');

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

describe('#3694: assignedBenefitPriceDisplay', () => {
  it('quantity 5 at €100.00 leads with €500.00 and reads 5 × €100.00 underneath', () => {
    const d = assignedBenefitPriceDisplay(100, 500, 5);
    expect(d.primary).toBe(500);
    expect(formatBenefitPrice(d.primary!)).toBe('€500.00');
    expect(d.secondary).toEqual({ kind: 'breakdown', quantity: 5, unit: 100 });
  });

  it('quantity 10 at €50.00 (the ticket example) leads with €500.00', () => {
    expect(assignedBenefitPriceDisplay(50, 500, 10)).toEqual({
      primary: 500, secondary: { kind: 'breakdown', quantity: 10, unit: 50 },
    });
  });

  it('Final Price uses the final per-unit amount after a discount', () => {
    // Base €100.00 × 5; a 20% treatment makes the final unit €80.00.
    const base = assignedBenefitPriceDisplay(100, 500, 5);
    const final = assignedBenefitPriceDisplay(80, 400, 5);
    expect(base.secondary).toEqual({ kind: 'breakdown', quantity: 5, unit: 100 });
    expect(final.primary).toBe(400);
    expect(final.secondary).toEqual({ kind: 'breakdown', quantity: 5, unit: 80 });
  });

  it('a waived line leads with €0.00 and still shows the multiplication', () => {
    expect(assignedBenefitPriceDisplay(0, 0, 3)).toEqual({
      primary: 0, secondary: { kind: 'breakdown', quantity: 3, unit: 0 },
    });
  });

  it('a line-level treatment that does not add up names the unit price instead', () => {
    // A €10 fixed discount on the whole line: unit €40, line €490 — 10 × €40 ≠ €490.
    expect(assignedBenefitPriceDisplay(40, 490, 10)).toEqual({
      primary: 490, secondary: { kind: 'unit', unit: 40 },
    });
  });

  it('compares to the cent, not in floating point', () => {
    // 3 × 33.33 = 99.99 exactly in cents, though not in binary floating point.
    expect(assignedBenefitPriceDisplay(33.33, 99.99, 3).secondary?.kind).toBe('breakdown');
  });

  it('quantity 1 keeps the compact single figure', () => {
    expect(assignedBenefitPriceDisplay(50, 50, 1)).toEqual({ primary: 50, secondary: null });
  });

  it('a row with no line total (the Membership Fee, an access row) keeps its one figure', () => {
    expect(assignedBenefitPriceDisplay(39.9, null, 1)).toEqual({ primary: 39.9, secondary: null });
    expect(assignedBenefitPriceDisplay(0, null, 1)).toEqual({ primary: 0, secondary: null });
  });

  it('an item with no price stays absent', () => {
    expect(assignedBenefitPriceDisplay(null, null, 4)).toEqual({ primary: null, secondary: null });
  });

  it('reads a quantity the API sends as a string', () => {
    expect(assignedBenefitPriceDisplay(100, 500, '5').secondary).toEqual({
      kind: 'breakdown', quantity: 5, unit: 100,
    });
  });
});

describe('#3694: wiring', () => {
  const componentSrc = stripComments(
    readFileSync(join(SRC, 'components', 'ProductBenefits.tsx'), 'utf-8'),
  );
  const configSrc = stripComments(
    readFileSync(join(SRC, 'components', 'assignedPlan', 'AssignedPlanConfiguration.tsx'), 'utf-8'),
  );

  it('both price columns ask the rule, only on the breakdown grid', () => {
    const matches = componentSrc.match(/quantity=\{row\.quantity\} emphasizeLineTotal=\{emphasizeLineTotal \?\? showBreakdown\}/g) ?? [];
    expect(matches).toHaveLength(2);
  });

  it('only the Assigned Plan card passes showBreakdown, so the Plans and Promotions grids are unchanged', () => {
    for (const page of ['plans', 'promotions']) {
      const src = readFileSync(join(SRC, 'app', '[locale]', page, 'page.tsx'), 'utf-8');
      expect(src, page).not.toContain('showBreakdown');
    }
    expect(configSrc).toContain('showBreakdown');
  });

  it('the Membership Fee rows carry no line total, so their scope and figure stay as they were', () => {
    expect(configSrc).toMatch(/original_line_price_incl_tax: null,\s*final_line_price_incl_tax: null,/);
  });

  it('computes no price in the component', () => {
    expect(componentSrc).not.toMatch(/_price_incl_tax\s*\*/);
    expect(componentSrc).not.toMatch(/\*\s*row\.quantity/);
  });
});

describe('#3694: locales', () => {
  for (const code of ['en', 'es', 'ca']) {
    it(`${code}.json has both secondary lines in assigned_plans_page`, () => {
      const messages = JSON.parse(readFileSync(join(LOCALES_DIR, `${code}.json`), 'utf-8'));
      const ns = messages.assigned_plans_page as Record<string, string>;
      expect(ns.benefit_unit_breakdown).toContain('{quantity}');
      expect(ns.benefit_unit_breakdown).toContain('{amount}');
      expect(ns.benefit_unit_price).toContain('{amount}');
    });
  }
});
