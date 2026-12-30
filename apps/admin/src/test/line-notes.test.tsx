// #4853 — a line's stored notes read as the Initial Payment Summary's, in every language.
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement as h } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { DEFAULT_GYM_FORMAT } from '@/lib/gymFormat';
import { LineItemNotes, LineProrationNote } from '@/app/[locale]/members/LineNotes';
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
