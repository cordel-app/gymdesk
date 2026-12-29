import { describe, it, expect } from 'vitest';
import {
  parseCustomerInput, stampText, formatFiscalNumber, invoiceSeries, parseFiscalSeq, taxBreakdown, representationToCreate, invoiceLanguage,
} from '../domain/billingInvoice';
import { generateInvoicePdf } from '../lib/invoice-pdf';
import { autoInvoiceEventTypes, autoInvoiceFromDate, shouldAutoIssueSimplified } from '../domain/billingInvoice';
import { RECEIPTABLE_EVENT_TYPES } from '../domain/billingEventStatus';

describe('#2567 stage 3 invoice rules', () => {
  it('a full invoice needs all three customer fields', () => {
    expect(parseCustomerInput({ customer_name: 'A', customer_tax_id: 'B1', customer_address: ' ' }).ok).toBe(false);
    expect(parseCustomerInput({}).ok).toBe(false);
    const ok = parseCustomerInput({ customer_name: ' Acme ', customer_tax_id: 'B1', customer_address: 'Street 1' });
    expect(ok).toEqual({ ok: true, value: { name: 'Acme', taxId: 'B1', address: 'Street 1' } });
  });
  it('stamp is translated; unknown locale falls back to Spanish', () => {
    expect(stampText('en', 'not-paid')).toBe('NOT PAID');
    expect(stampText(invoiceLanguage('fr'), 'paid')).toBe('PAGADA');
  });
  it('numbers have their own series per type', () => {
    expect(formatFiscalNumber(invoiceSeries('simplified', false), 2026, 7)).toBe('S-2026-0007');
    expect(formatFiscalNumber(invoiceSeries('full', false), 2026, 12)).toBe('F-2026-0012');
    expect(parseFiscalSeq('F-2026-0012')).toBe(12);
  });
  it('already-paid invoices only get the paid representation', () => {
    expect(representationToCreate(true)).toBe('paid');
    expect(representationToCreate(false)).toBe('not-paid');
  });
  it('tax breakdown always totals the event amount', () => {
    const t = taxBreakdown([{ name: 'x', quantity: 1, amount: 121, amountExclTax: null, taxRate: 21 }], 121, 21);
    expect(t).toEqual({ net: 100, tax: 21, total: 121 });
  });
  it('renders a PDF for each state', async () => {
    for (const state of ['paid', 'not-paid'] as const) {
      const pdf = await generateInvoicePdf({
        type: 'full', state, lang: 'ca', number: 'F-2026-0001', issuedAt: new Date(),
        gym: { name: 'G', legalName: null, cif: 'X', fiscalAddress: null, fiscalPhone: null },
        customer: { name: 'Acme', taxId: 'B1', address: 'Carrer 1' },
        lines: [{ name: 'Fee', quantity: 1, amount: 10, amountExclTax: null, taxRate: null, rate: 21, net: 8.26, tax: 1.74 }],
        totals: { net: 8.26, tax: 1.74, total: 10 }, currency: 'EUR',
      });
      expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    }
  });
});

import { parseRectificationReason, negateLines, negateTotals } from '../domain/billingInvoice';

describe('#2567 stage 4 rectifying invoices', () => {
  it('has its own R series', () => {
    expect(formatFiscalNumber(invoiceSeries('simplified', true), 2026, 3)).toBe('SR-2026-0003');
    expect(formatFiscalNumber(invoiceSeries('full', true), 2026, 3)).toBe('FR-2026-0003');
    expect(parseFiscalSeq('SR-2026-0003')).toBe(3);
  });
  it('requires a reason', () => {
    expect(parseRectificationReason({ reason: '  ' }).ok).toBe(false);
    expect(parseRectificationReason({ reason: ' wrong NIF ' })).toEqual({ ok: true, value: 'wrong NIF' });
  });
  it('negates every figure so the pair nets to zero', () => {
    const lines = [{ name: 'x', quantity: 1, amount: 121, amountExclTax: 100, taxRate: 21 }];
    expect(negateLines(lines)[0]).toMatchObject({ amount: -121, amountExclTax: -100, quantity: 1 });
    expect(negateTotals({ net: 100, tax: 21, total: 121 })).toEqual({ net: -100, tax: -21, total: -121 });
  });
  it('renders a rectifying PDF', async () => {
    const pdf = await generateInvoicePdf({
      type: 'full', state: 'not-paid', lang: 'es', number: 'R-2026-0001', issuedAt: new Date(),
      gym: { name: 'G', legalName: null, cif: null, fiscalAddress: null, fiscalPhone: null },
      customer: { name: 'A', taxId: 'B1', address: 'St' },
      lines: negateLines([{ name: 'x', quantity: 1, amount: 121, amountExclTax: null, taxRate: 21, rate: 21, net: 100, tax: 21 }]),
      totals: negateTotals({ net: 100, tax: 21, total: 121 }), currency: 'EUR',
      rectifies: { number: 'F-2026-0001', reason: 'error' },
    });
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
  });
});

// #2648 stage 6 — when the system issues a simplified invoice.

describe('shouldAutoIssueSimplified', () => {
  const types = autoInvoiceEventTypes(RECEIPTABLE_EVENT_TYPES);
  const base = { eventType: 'charge_created', amount: 30, cancelled: false, hasInvoice: false, invoiceableTypes: types };
  it('issues for an unpaid scheduled obligation and for any money-bearing event', () => {
    for (const t of ['charge_created', 'payment_recorded', 'recurring_payment', 'failed_billing', 'product_purchase']) {
      expect(shouldAutoIssueSimplified({ ...base, eventType: t })).toBe(true);
    }
  });
  it('never twice, never for a cancelled event, a zero amount or a non-payment type', () => {
    expect(shouldAutoIssueSimplified({ ...base, hasInvoice: true })).toBe(false);
    expect(shouldAutoIssueSimplified({ ...base, cancelled: true })).toBe(false);
    expect(shouldAutoIssueSimplified({ ...base, amount: 0 })).toBe(false);
    for (const t of ['card_verification', 'waived_billing', 'adjustment', 'status_changed']) {
      expect(shouldAutoIssueSimplified({ ...base, eventType: t })).toBe(false);
    }
  });
  it('looks back a week for a missed run', () => {
    expect(autoInvoiceFromDate('2026-11-15')).toBe('2026-11-08');
    expect(autoInvoiceFromDate('2026-03-03')).toBe('2026-02-24');
  });
});
