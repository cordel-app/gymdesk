/**
 * #3694 stage 2 — the Membership Plans catalogue's benefit grid leads each
 * price cell with the line total and puts `quantity × unit` under it, exactly
 * as the Assigned Plan card does since #3707.
 *
 * Rendered for real (react-dom/server + the app's own en messages), so the
 * assertions are on what a gym owner reads, not on how the cell is built.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { ProductBenefitView } from '@/components/ProductBenefits';
import type { ProductBenefitRow } from '@/lib/benefitEditing';

const SRC = join(__dirname, '..');
const LOCALES_DIR = join(__dirname, '..', '..', 'locales', 'base');
const messages = JSON.parse(readFileSync(join(LOCALES_DIR, 'en.json'), 'utf-8'));

function plansT(key: string, values?: Record<string, unknown>): string {
  let text = (messages.plans as Record<string, string>)[key] ?? `plans.${key}`;
  for (const [name, value] of Object.entries(values ?? {})) {
    text = text.split(`{${name}}`).join(String(value));
  }
  return text;
}

function row(over: Partial<ProductBenefitRow> & Record<string, unknown>): ProductBenefitRow {
  return {
    product_id: 1,
    product_name: 'Group Class',
    quantity: 1,
    action: 'no_benefit',
    value: null,
    ...over,
  } as unknown as ProductBenefitRow;
}

/** The catalogue grid as the Plans page renders it, or the pre-#3694 grid with `emphasize: false`. */
function render(rows: ProductBenefitRow[], emphasize = true): string {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
      <ProductBenefitView
        t={plansT}
        emptyKey="no_benefits"
        rows={rows}
        showFrequency
        enforceMandatory
        benefitContext="plan"
        showPrices
        emphasizeLineTotal={emphasize}
        showPlanMandatory
        showOnePerMember
        showSharingType
      />
    </NextIntlClientProvider>,
  );
}

/** The text of every cell that leads with a price, in document order. */
function primaries(html: string): string[] {
  return [...html.matchAll(/data-price-primary="true"[^>]*>([^<]*)</g)].map((m) => m[1]);
}
function breakdowns(html: string): string[] {
  return [...html.matchAll(/data-price-breakdown="true"[^>]*>([^<]*)</g)].map((m) => m[1]);
}

describe('#3694 stage 2: Membership Plans catalogue price cells', () => {
  it('Group Class, quantity 10 at €50.00, leads with €500.00 and reads 10 × €50.00 underneath', () => {
    const html = render([row({
      quantity: 10,
      original_price_incl_tax: 50, original_line_price_incl_tax: 500,
      final_price_incl_tax: 50, final_line_price_incl_tax: 500,
    })]);
    expect(primaries(html)).toEqual(['€500.00', '€500.00']);
    expect(breakdowns(html)).toEqual(['10 × €50.00', '10 × €50.00']);
  });

  it('quantity 5 at €100.00 leads with €500.00 and reads 5 × €100.00', () => {
    const html = render([row({
      quantity: 5,
      original_price_incl_tax: 100, original_line_price_incl_tax: 500,
      final_price_incl_tax: 100, final_line_price_incl_tax: 500,
    })]);
    expect(primaries(html)).toEqual(['€500.00', '€500.00']);
    expect(breakdowns(html)).toEqual(['5 × €100.00', '5 × €100.00']);
  });

  it('Final Price breaks down by the final per-unit amount after a % discount', () => {
    const html = render([row({
      quantity: 5, action: 'percentage_discount', value: 20,
      original_price_incl_tax: 100, original_line_price_incl_tax: 500,
      final_price_incl_tax: 80, final_line_price_incl_tax: 400,
    })]);
    expect(primaries(html)).toEqual(['€500.00', '€400.00']);
    expect(breakdowns(html)).toEqual(['5 × €100.00', '5 × €80.00']);
  });

  it('a line whose total is not quantity × unit names the unit price instead of a false multiplication', () => {
    const html = render([row({
      quantity: 3,
      original_price_incl_tax: 50, original_line_price_incl_tax: 150,
      final_price_incl_tax: 40, final_line_price_incl_tax: 100,
    })]);
    expect(primaries(html)).toEqual(['€150.00', '€100.00']);
    expect(breakdowns(html)).toEqual(['3 × €50.00', 'Unit price €40.00']);
  });

  it('quantity 1 keeps the single figure with no breakdown', () => {
    const html = render([row({
      quantity: 1,
      original_price_incl_tax: 50, original_line_price_incl_tax: 50,
      final_price_incl_tax: 50, final_line_price_incl_tax: 50,
    })]);
    expect(primaries(html)).toEqual(['€50.00', '€50.00']);
    expect(breakdowns(html)).toEqual([]);
    expect(html).not.toContain('1 × ');
    expect(html).not.toContain('Total €');
  });

  it('without the opt-in the grid keeps the unit price first (Promotions, unchanged)', () => {
    const html = render([row({
      quantity: 10,
      original_price_incl_tax: 50, original_line_price_incl_tax: 500,
      final_price_incl_tax: 50, final_line_price_incl_tax: 500,
    })], false);
    expect(primaries(html)).toEqual([]);
    expect(html).toContain('Total €500.00');
  });
});

describe('#3694 stage 2: wiring', () => {
  it('the Plans page opts in on its read-only benefit grid, without the breakdown column', () => {
    const src = readFileSync(join(SRC, 'app', '[locale]', 'plans', 'page.tsx'), 'utf-8');
    expect(src).toContain('emphasizeLineTotal');
    expect(src).not.toContain('showBreakdown');
  });

  it('the Promotions page does not opt in', () => {
    const src = readFileSync(join(SRC, 'app', '[locale]', 'promotions', 'page.tsx'), 'utf-8');
    expect(src).not.toContain('emphasizeLineTotal');
  });

  for (const code of ['en', 'es', 'ca']) {
    it(`${code}.json has both secondary lines in plans`, () => {
      const loc = JSON.parse(readFileSync(join(LOCALES_DIR, `${code}.json`), 'utf-8'));
      expect(loc.plans.benefit_unit_breakdown).toBe(loc.assigned_plans_page.benefit_unit_breakdown);
      expect(loc.plans.benefit_unit_price).toBe(loc.assigned_plans_page.benefit_unit_price);
    });
  }
});
