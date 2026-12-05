// #3960 stage 3 — the Assigned Plan card explains a Promotion's Pay Beforehand lump in two places:
// under the configured Promotion Benefit of the Membership Fee row, and on the Membership Fee
// Simulation row that collects it. Both word the server's groups through lib/prepaidBreakdown.ts.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatExampleTimelineBilling, type ExampleTimelinePeriodRow } from '../lib/exampleTimeline';
import { prepaidBreakdownLabel } from '../lib/prepaidBreakdown';

const src = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
const en = JSON.parse(readFileSync(join(__dirname, '../../locales/base/en.json'), 'utf8'));
const tFreq = (key: string, values?: Record<string, string | number>) => {
  let text: string = en.billing_frequency[key];
  // Enough ICU for these keys: {count, plural, one {…} other {…}} and plain {name}.
  text = text.replace(/\{count, plural, one \{([^}]*)\} other \{([^}]*)\}\}/g,
    (_m, one, other) => (Number(values?.count) === 1 ? one : other).replace(/#/g, String(values?.count)));
  return text.replace(/\{(\w+)\}/g, (_m, name) => String(values?.[name] ?? ''));
};
const money = (n: number) => `€${n.toFixed(2)}`;

const row = (over: Partial<ExampleTimelinePeriodRow>): ExampleTimelinePeriodRow => ({
  period: 1, status: 'prepaid_promotion', startsOn: '2027-01-01', endsOn: '2027-01-31',
  amount: 120, waived: false, prepaidPeriods: 4, ...over,
});

describe('formatExampleTimelineBilling()', () => {
  const breakdown = prepaidBreakdownLabel([
    { source: 'plan_waiver', periods: 1, amount: 0 },
    { source: 'promotion', periods: 2, amount: 10 },
    { source: 'regular', periods: 1, amount: 100 },
  ], tFreq, money);

  it('says the lump, how many periods it prepays and what each resolves to', () => {
    const text = formatExampleTimelineBilling(row({}), 'No charge', 'VAT included', '4 months pre-payment', breakdown);
    expect(text).toContain('120');
    expect(text).toContain('4 months pre-payment');
    expect(text).toContain('€10.00');
    expect(text).toContain('€100.00');
    expect(text.indexOf('4 months pre-payment')).toBeLessThan(text.indexOf('€10.00'));
  });

  it('is unchanged for a row with nothing to explain', () => {
    const plain = row({ amount: 100, prepaidPeriods: null, status: 'pay_regular' });
    expect(formatExampleTimelineBilling(plain, 'No charge', 'VAT included', null, null))
      .toBe(formatExampleTimelineBilling(plain, 'No charge', 'VAT included'));
    expect(formatExampleTimelineBilling(row({}), 'No charge', 'VAT included', '4 months pre-payment'))
      .toBe(formatExampleTimelineBilling(row({}), 'No charge', 'VAT included', '4 months pre-payment', null));
  });

  it('a covered period still reads as no charge', () => {
    expect(formatExampleTimelineBilling(row({ amount: null, waived: true, prepaidPeriods: null }), 'No charge', 'VAT included', null, null))
      .toBe('No charge');
  });
});

describe('the Assigned Plan card', () => {
  const configuration = src('components/assignedPlan/AssignedPlanConfiguration.tsx');
  const expanded = src('components/assignedPlan/AssignedPlanExpandedRow.tsx');
  const grid = src('components/ProductBenefits.tsx');

  it('hands the engine\'s lump to the fee table and words it through the shared module', () => {
    expect(expanded).toContain('feePrepaidBreakdown={detail.example_timeline?.prepaidLump?.breakdown ?? null}');
    expect(configuration).toMatch(/promotion_benefit_note:[\s\S]{0,120}prepaidBreakdownLabel\(feePrepaidBreakdown/);
  });

  it('keeps the configured Promotion Benefit and draws the explanation under it', () => {
    expect(configuration).toContain('applied_promotion_benefits: feePromotionColumns.benefits.map(feePromotionText)');
    const cell = grid.slice(grid.indexOf("case 'promotion_benefit':"), grid.indexOf("case 'final_price':"));
    expect(cell.indexOf('StackedCellValues values={row.applied_promotion_benefits}')).toBeGreaterThan(-1);
    expect(cell.indexOf('row.promotion_benefit_note')).toBeGreaterThan(cell.indexOf('StackedCellValues'));
  });

  it('the Membership Fee Simulation row words the row\'s own breakdown', () => {
    expect(expanded).toContain('prepaidBreakdownLabel(row.prepaidBreakdown');
  });

  it('computes no count, price or total for the explanation', () => {
    for (const file of [configuration, expanded]) {
      expect(file).not.toMatch(/prepaidBreakdown[^\n]*\.reduce\(/);
      expect(file).not.toMatch(/breakdown[^\n]*\.periods\s*[*+]/);
    }
  });
});
