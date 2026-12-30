// #4853 — the notes a document prints under a line are the Admin's own messages, and they never cost
// the document a line or its totals.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { invoiceLineTaxes } from '../domain/billingInvoice';
import type { LineReason } from '../domain/billingEventLines';
import { documentLineNotes, LINE_NOTE_TEXT, type LineNotes } from '../domain/lineNotes';
import { generateInvoicePdf } from '../lib/invoice-pdf';
import { generateReceiptPdf } from '../lib/receipt-pdf';

const settings = { time_zone: 'Europe/Madrid', date_format: 'DD/MM/YYYY', number_format: 'comma_decimal', currency: 'EUR' };
const none: LineNotes = {
  fee_split: null, effective_date: null, scheduled_amount: null, prepaid: false, waived: false,
  prepaid_periods: null, prepaid_cadence: null, prepaid_breakdown: null, session_allowance: null, proration: null,
};
const words = (notes: Partial<LineNotes> | null, o: { reasons?: LineReason[]; lang?: 'en' | 'es' | 'ca'; quantity?: number; settings?: typeof settings } = {}) =>
  documentLineNotes({
    notes: notes && { ...none, ...notes }, reasons: o.reasons ?? [], quantity: o.quantity ?? 1, lang: o.lang ?? 'en', settings: o.settings ?? settings,
  });

describe('the documents word a note as the Admin does', () => {
  it.each(['en', 'es', 'ca'] as const)('every %s message is the Admin locale file\'s', (lang) => {
    const admin = JSON.parse(readFileSync(join(__dirname, `../../../apps/admin/locales/base/${lang}.json`), 'utf8'));
    for (const [key, text] of Object.entries(LINE_NOTE_TEXT[lang])) {
      expect([key, text]).toEqual([key, admin.members[key] ?? admin.billing_frequency[key] ?? admin.billing_events_page[key]]);
    }
    expect(Object.keys(LINE_NOTE_TEXT[lang])).toEqual(Object.keys(LINE_NOTE_TEXT.en));
  });

  it('states what a Membership Fee collects', () => {
    expect(words({
      fee_split: {
        prorated: { days: 22, period_days: 31, start: '2026-12-10', end: '2026-12-31', amount: 28.39 },
        prepaid: { periods: 2, start: '2027-01-01', end: '2027-02-28', amount: 80 },
      },
      prepaid_periods: 2, prepaid_cadence: { interval: 1, unit: 'month' },
      prepaid_breakdown: [{ source: 'plan_waiver', periods: 1, amount: 0 }, { source: 'promotion', periods: 2, amount: 10 }],
      proration: { days: 22, period_days: 31 },
    })).toEqual([
      'Prorated period 10/12/2026 – 31/12/2026: 22 of 31 days · 28.39 €',
      'Full prepaid periods (2) 01/01/2027 – 28/02/2027, separate from the prorated period · 80.00 €',
      '2 months pre-payment',
      '1 free Plan period + 2 prepaid periods at Promotion price (10.00 €)',
      'Proration: 22 of 31 days',
    ]);
  });

  it('states a future start as collected now or waived', () => {
    const future = { effective_date: '2027-02-01', scheduled_amount: 40 };
    expect(words({ ...future, prepaid: true })).toEqual(['Starts on 01/02/2027: 40.00 € is collected now']);
    expect(words({ ...future, waived: true }, { lang: 'ca' })).toEqual(["Comença el 01/02/2027: s'eximeixen els 40.00 € d'aquella data"]);
  });

  it('explains a renewing Session Benefit and a legacy cadence, singular and plural', () => {
    expect(words({ session_allowance: { per_renewal: 1, renewals: 5, frequency: 'week', cadence: { interval: 1, unit: 'month' } } }, { quantity: 5 }))
      .toEqual(['5 sessions = 1 per week across this monthly billing period']);
    expect(words({ prepaid_periods: 1, prepaid_cadence: { interval: 2, unit: 'month' } }, { lang: 'es' })).toEqual(['Prepago de 1 periodo']);
    expect(words({ prepaid_periods: 3, prepaid_cadence: { interval: 4, unit: 'week' } }, { lang: 'es' })).toEqual(['Prepago de 3 × 4 semanas']);
  });

  it('states what an initial payment already collected of a future one, on the gym\'s day', () => {
    const prepayment = { at: new Date('2026-06-30T22:30:00Z'), amount: 40, eventId: 7 };
    const of = (timeZone: string, eventId: number | null = 7) => documentLineNotes({
      notes: null, reasons: [], prepayment: { ...prepayment, eventId }, quantity: 1, lang: 'en', settings: { ...settings, time_zone: timeZone },
    });
    expect(of('Europe/Madrid')).toEqual(['Pre-paid on 01/07/2026: 40.00 EUR (Billing Event #7)']);
    expect(of('UTC', null)).toEqual(['Pre-paid on 30/06/2026: 40.00 EUR (Billing Event #—)']);
  });

  it('states every kind of treatment, in the order applied, in the gym\'s format', () => {
    const reason = (r: Partial<LineReason>): LineReason => ({ type: 'benefit', source: 'membership_plan', code: null, action: 'waive', value: null, name: null, ...r });
    expect(words(null, {
      settings: { ...settings, number_format: 'comma_decimal' },
      reasons: [
        reason({}),
        reason({ action: 'percentage_discount', value: 20 }),
        reason({ type: 'discount', source: 'promotion', action: 'percentage_discount', value: 50, name: 'Black Friday', duration: { count: 3, unit: 'month' } }),
        reason({ type: 'discount', source: 'promotion', action: 'percentage_discount', value: 100, name: 'Camiseta' }),
        reason({ type: 'manual_adjustment', source: 'personal', code: 'direct_discount', action: 'fixed_discount', value: 8.26, gross_value: 1010 }),
        reason({ type: 'manual_adjustment', source: 'personal', code: 'initial_payment_waive' }),
      ],
    })).toEqual([
      'Benefit waive',
      'Benefit 20% discount',
      'Promotion Black Friday — 50% discount (3 months)',
      'Promotion Camiseta — Free (once)',
      'Manual adjustment: 1.010,00 € fixed discount',
      'Initial payment: waived',
    ]);
  });
});

/** Each page's drawn text (pdf-lib writes strings as WinAnsi hex) with the lowest baseline used on it. */
function pages(pdf: Buffer): { text: string; lowest: number }[] {
  const raw = pdf.toString('latin1');
  const out: { text: string; lowest: number }[] = [];
  const re = /stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const start = m.index + m[0].length;
    let body: string;
    try { body = inflateSync(pdf.subarray(start, raw.indexOf('endstream', start))).toString('latin1'); } catch { continue; }
    if (!body.includes(' Tm')) continue;
    out.push({
      text: body.replace(/<([0-9A-F]+)>/g, (_, h) => new TextDecoder('windows-1252').decode(Buffer.from(h, 'hex'))),
      lowest: Math.min(...[...body.matchAll(/ (-?[\d.]+) Tm/g)].map((x) => Number(x[1]))),
    });
  }
  return out;
}

const gym = { name: 'G', legalName: null, cif: null, fiscalAddress: null, fiscalPhone: null };
const figures = (count: number, notes?: string[]) => invoiceLineTaxes(
  Array.from({ length: count }, (_, i) => ({ name: `Item ${i + 1}`, quantity: 1, amount: 10, amountExclTax: null, taxRate: 21, ...(notes ? { notes } : {}) })), count * 10, 21);
const invoice = (count: number, notes?: string[]) => generateInvoicePdf({
  type: 'simplified', state: 'paid', lang: 'en', number: 'S-2026-0001', issuedAt: new Date('2026-12-30'), gym,
  customer: { name: 'M', taxId: null, address: null }, ...figures(count, notes), currency: 'EUR',
});
const receipt = (count: number, notes?: string[]) => generateReceiptPdf({
  receiptNumber: '2026-0001', issuedAt: new Date('2026-12-30'), gym, memberName: 'M', ...figures(count, notes),
  currency: 'EUR', lang: 'en', paymentMethod: 'cash',
});

describe.each([['invoice', invoice], ['receipt', receipt]] as const)('the notes on a %s', (_name, render) => {
  it('prints each note with its line, dashes and euro sign included', async () => {
    const [page] = pages(await render(1, ['Prorated period 10/12 – 31/12 · 28.39 €', 'Promotion X — Free (once)']));
    expect(page.text).toContain('Prorated period 10/12 – 31/12 · 28.39 €');
    expect(page.text).toContain('Promotion X — Free (once)');
    expect(page.text.indexOf('Item 1')).toBeLessThan(page.text.indexOf('Prorated period'));
  });

  it('continues on a new page rather than losing a line, a note or the total', async () => {
    const all = pages(await render(20, ['First note', 'Second note', 'Third note']));
    expect(all.length).toBeGreaterThan(1);
    for (const p of all) expect(p.lowest).toBeGreaterThanOrEqual(24);
    const text = all.map((p) => p.text).join('\n');
    expect(text.match(/Third note/g)).toHaveLength(20);
    expect(text).toContain('Item 20');
    expect(text).toContain('200.00 EUR');
  });

  it('keeps a document with no notes on its one page', async () => {
    expect(pages(await render(20))).toHaveLength(1);
  });

  it('wraps a long note inside the margins', async () => {
    const [page] = pages(await render(1, [Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ')]));
    expect(page.text).toContain('word59');
    expect(page.text).not.toContain(Array.from({ length: 60 }, (_, i) => `word${i}`).join(' '));
  });
});
