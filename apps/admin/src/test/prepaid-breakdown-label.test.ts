import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import IntlMessageFormat from 'intl-messageformat';
import { prepaidBreakdownKey, prepaidBreakdownLabel } from '@/lib/prepaidBreakdown';

// #3960 stage 2 — the sentence under a Membership Fee line that collects a Promotion's Pay
// Beforehand lump. The groups are the server's; this only words them, the same way on the
// Initial Payment and on the Billing Event Simulation.

const LOCALES_DIR = join(__dirname, '..', '..', 'locales', 'base');
const messages = (code: string) => JSON.parse(readFileSync(join(LOCALES_DIR, `${code}.json`), 'utf-8'));
const translator = (code: string) => {
  const ns = messages(code).billing_frequency as Record<string, string>;
  return (key: string, values?: Record<string, string | number>) =>
    new IntlMessageFormat(ns[key], code).format(values) as string;
};
const money = (n: number) => `€${n.toFixed(2)}`;

const EXAMPLE = [
  { source: 'plan_waiver' as const, periods: 1, amount: 0 },
  { source: 'promotion' as const, periods: 2, amount: 10 },
  { source: 'regular' as const, periods: 1, amount: 100 },
];

describe('prepaidBreakdownLabel() (#3960 stage 2)', () => {
  it('words the issue\'s example', () => {
    expect(prepaidBreakdownLabel(EXAMPLE, translator('en'), money)).toBe(
      '1 free Plan period + 2 prepaid periods at Promotion price (€10.00) + 1 prepaid period at regular price (€100.00)',
    );
  });

  it('pluralises from the count and takes every figure from the group', () => {
    expect(prepaidBreakdownLabel([
      { source: 'plan_waiver', periods: 2, amount: 0 },
      { source: 'promotion', periods: 1, amount: 40 },
      { source: 'regular', periods: 3, amount: 80 },
    ], translator('en'), money)).toBe(
      '2 free Plan periods + 1 prepaid period at Promotion price (€40.00) + 3 prepaid periods at regular price (€80.00)',
    );
  });

  it('says nothing for a line with nothing to explain', () => {
    expect(prepaidBreakdownLabel(null, translator('en'), money)).toBeNull();
    expect(prepaidBreakdownLabel([], translator('en'), money)).toBeNull();
    expect(prepaidBreakdownKey({ source: 'other' as never })).toBeNull();
  });

  it('has the three sentences in every language', () => {
    for (const code of ['en', 'es', 'ca']) {
      const label = prepaidBreakdownLabel(EXAMPLE, translator(code), money);
      expect(label, code).toContain('€10.00');
      expect(label, code).toContain('€100.00');
      expect(label!.split(' + ')).toHaveLength(3);
    }
  });

  it('both surfaces draw it through the one module', () => {
    const src = (...p: string[]) => readFileSync(join(__dirname, '..', ...p), 'utf-8');
    for (const file of [
      src('components', 'BillingEventSimulation.tsx'),
      // #4853: the Summary's notes, drawn once for it and for the Billing Event Lines.
      src('app', '[locale]', 'members', 'LineNotes.tsx'),
    ]) {
      expect(file).toContain("from '@/lib/prepaidBreakdown'");
      expect(file).toContain('prepaidBreakdownLabel(');
    }
  });

  it('the Promotion card names the promotional part of the lump as prepaid periods', () => {
    const page = readFileSync(join(__dirname, '..', 'app', '[locale]', 'promotions', 'page.tsx'), 'utf-8');
    expect(page).toContain("t('timeline_prepaid_periods_count', { count: part.count })");
    expect(messages('en').promotions.timeline_prepaid_periods_count).toBe('{count} (prepaid periods)');
    for (const code of ['es', 'ca']) expect(messages(code).promotions.timeline_prepaid_periods_count).toContain('{count}');
  });
});
