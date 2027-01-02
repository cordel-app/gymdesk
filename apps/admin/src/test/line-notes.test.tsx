// #4853 — a line's stored notes read as the Initial Payment Summary's, in every language.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as h } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { DEFAULT_GYM_FORMAT } from '@/lib/gymFormat';
import { LineItemNotes, LineProrationNote } from '@/app/[locale]/members/LineNotes';
import { InitialPaymentSection } from '@/app/[locale]/members/CheckoutSummarySections';
import type { InitialPaymentLike } from '@/app/[locale]/members/productsWorkflowView';
import en from '../../locales/base/en.json';
import es from '../../locales/base/es.json';

vi.mock('@/lib/useGymFormatSettings', () => ({ useGymFormatSettings: () => DEFAULT_GYM_FORMAT }));

const line = {
  quantity: 5,
  fee_split: { prorated: { days: 22, period_days: 31, start: '2026-12-10', end: '2026-12-31', amount: 28.39 }, prepaid: null },
  effective_date: '2027-02-01', scheduled_amount: 40, prepaid: true, waived: false,
  prepaid_periods: 2, prepaid_cadence: { interval: 1, unit: 'month' },
  prepaid_breakdown: [{ source: 'promotion' as const, periods: 2, amount: 10 }],
  session_allowance: { per_renewal: 1, renewals: 5, frequency: 'week', cadence: { interval: 1, unit: 'month' } },
  proration: { days: 22, period_days: 31 },
};

/** The text of each note, tags dropped. */
function notes(locale: string, messages: unknown): string[] {
  const html = renderToStaticMarkup(h(NextIntlClientProvider, { locale, messages, timeZone: 'UTC' } as any,
    h(LineItemNotes, { line, style: {} }), h(LineProrationNote, { proration: line.proration, style: {} })));
  return html.replace(/<\/?strong>/g, '').split(/<[^>]+>/).filter(Boolean);
}

describe('the notes of a Billing Event Line', () => {
  it('states every stored fact', () => {
    expect(notes('en', en)).toEqual([
      'Prorated period 10/12/2026 – 31/12/2026: 22 of 31 days · 28.39 €',
      'Starts on 01/02/2027: 40.00 € is collected now',
      '2 months pre-payment',
      '2 prepaid periods at Promotion price (10.00 €)',
      '5 sessions = 1 per week across this monthly billing period',
      'Proration: 22 of 31 days',
    ]);
    expect(notes('es', es)[0]).toBe('Periodo prorrateado 10/12/2026 – 31/12/2026: 22 de 31 días · 28.39 €');
  });
});

// #4916 — a prorated line is stated in both columns, whatever it is and whatever else applies to it.
describe('the Initial Payment table', () => {
  const prorated = { days: 14, period_days: 28, start: '2027-02-15', end: '2027-02-28', amount: 5 };
  const base: InitialPaymentLike['lines'][number] = {
    name: 'Locker Rental', kind: 'product', quantity: 1, unit_price: 10, line_total: 5, discount: 0,
    promotion_name: null, treatment_action: null, treatment_value: null, tax_rate_percent: 21, tax_amount: 0, amount: 0,
  };
  /** The text of the product and the treatments cells of a one-line table. */
  function cells(over: Partial<typeof base>): { product: string; treatments: string } {
    const payment: InitialPaymentLike = {
      lines: [{ ...base, ...over }], total_before_discounts: 0, subtotal_excl_tax: 0, discount_total: 0, taxes: [], tax_total: 0, total: 0,
    };
    const html = renderToStaticMarkup(h(NextIntlClientProvider, { locale: 'en', messages: en, timeZone: 'UTC' } as any,
      h(InitialPaymentSection, { payment })));
    const tds = [...html.slice(html.indexOf('<tbody>')).matchAll(/<td([^>]*)>(.*?)<\/td>/g)]
      .map((m) => ({ attrs: m[1], text: m[2].replace(/<\/?strong>/g, '').replace(/<[^>]+>/g, '|').replace(/\|+/g, '|') }));
    return { product: tds[0].text, treatments: tds.find((c) => c.attrs.includes('data-line-treatments'))!.text };
  }
  const stated = { fee_split: { prorated, prepaid: null }, proration: { days: 14, period_days: 28 } };
  const PERIOD = 'Prorated period 15/02/2027 – 28/02/2027: 14 of 28 days · 5.00 €';

  it.each([['a Product', 'product'], ['a plan', 'membership_fee']])('states the proration of %s in both columns', (_n, kind) => {
    const c = cells({ ...stated, kind });
    expect(c.product).toContain(PERIOD);
    expect(c.treatments).toBe('|Proration: 14 of 28 days|');
  });

  it('keeps a discount beside it', () => {
    const c = cells({ ...stated, reasons: [{ type: 'benefit', source: 'membership_plan', code: null, action: 'percentage_discount', value: 20, name: null }] });
    expect(c.treatments).toContain('20% discount');
    expect(c.treatments).toContain('Proration: 14 of 28 days');
  });

  it('states none where there is none', () => {
    expect(cells({})).toEqual({ product: 'Locker Rental', treatments: '—' });
  });
});
