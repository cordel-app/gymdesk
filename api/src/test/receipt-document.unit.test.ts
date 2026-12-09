// #4151 — a receipt is titled as a receipt in the member's language and names
// the method of the Payment Transaction that collected the money.
import { describe, expect, it } from 'vitest';
import { receiptLabels, receiptPaymentMethod } from '../domain/receiptDocument';

describe('receiptPaymentMethod', () => {
  it.each([
    [{ method: 'cash', source: 'admin' }, 'cash'],
    [{ method: 'card_terminal', source: 'admin' }, 'card_terminal'],
    [{ method: 'provider', source: 'billing_run' }, 'card_automatic'],
    [{ method: 'provider', source: 'retry' }, 'card_automatic'],
    [{ method: 'provider', source: 'customer' }, 'card_online'],
    [{ method: 'provider', source: 'admin' }, 'card_online'],
    [{ method: null, source: 'admin' }, 'unknown'],
    [null, 'unknown'],
  ] as const)('%o -> %s', (attempt, expected) => {
    expect(receiptPaymentMethod(attempt)).toBe(expected);
  });

  it('never assumes cash for an unknown method', () => {
    for (const lang of ['en', 'es', 'ca'] as const) {
      expect(receiptLabels(lang).method.unknown).not.toMatch(/cash|efectiv/i);
    }
  });
});

describe('receiptLabels', () => {
  it('titles the document as a receipt, never a simplified invoice', () => {
    expect([receiptLabels('en').title, receiptLabels('es').title, receiptLabels('ca').title])
      .toEqual(['RECEIPT', 'RECIBO', 'REBUT']);
    for (const lang of ['en', 'es', 'ca'] as const) {
      expect(receiptLabels(lang).title).not.toMatch(/FACTURA|INVOICE/);
    }
  });
});
