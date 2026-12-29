import { describe, expect, it } from 'vitest';
import {
  buildBillingDocumentKey, canonicalKeyFor, identifyBillingObject, invoiceKeyColumn, isKeyableDocumentNumber,
  type BillingDocument,
} from '../domain/billingDocumentKeys';
import { getMissingPrivateStorageConfigKeys } from '../infra/private-storage';

const key = (doc: BillingDocument) => buildBillingDocumentKey('g1', 'Cordel Gym!', doc);
const DOCUMENTS: [BillingDocument, string][] = [
  [{ kind: 'invoice', type: 'simplified', number: 'S-2026-0003', state: 'not-paid', refund: 'none' }, 'invoices/S-2026-0003-simplified-not-paid.pdf'],
  [{ kind: 'invoice', type: 'simplified', number: 'S-2026-0003', state: 'paid', refund: 'none' }, 'invoices/S-2026-0003-simplified-paid.pdf'],
  [{ kind: 'invoice', type: 'simplified', number: 'S-2026-0003', state: 'paid', refund: 'partial' }, 'invoices/S-2026-0003-simplified-partial-refund.pdf'],
  [{ kind: 'invoice', type: 'simplified', number: 'S-2026-0003', state: 'paid', refund: 'full' }, 'invoices/S-2026-0003-simplified-refunded.pdf'],
  [{ kind: 'rectifying_invoice', type: 'simplified', number: 'SR-2026-0001' }, 'invoices/SR-2026-0001-rectifying-simplified-invoice.pdf'],
  [{ kind: 'invoice', type: 'full', number: 'F-2026-0001', state: 'paid', refund: 'none' }, 'invoices/F-2026-0001-full-paid.pdf'],
  [{ kind: 'rectifying_invoice', type: 'full', number: 'FR-2026-0001' }, 'invoices/FR-2026-0001-rectifying-full-invoice.pdf'],
  [{ kind: 'receipt', number: 'R-2026-0003', refund: 'none' }, 'receipts/R-2026-0003-receipt.pdf'],
  [{ kind: 'receipt', number: 'R-2026-0003', refund: 'partial' }, 'receipts/R-2026-0003-receipt-partial-refund.pdf'],
  [{ kind: 'receipt', number: 'R-2026-0003', refund: 'full' }, 'receipts/R-2026-0003-receipt-refunded.pdf'],
  [{ kind: 'refund_receipt', number: 'RR-2026-0001' }, 'receipts/RR-2026-0001-refund-receipt.pdf'],
];

describe('billing document keys (#2567, #4830)', () => {
  it.each(DOCUMENTS)('names %o', (doc, file) => {
    expect(key(doc)).toBe(`gyms/g1-CordelGym/${file}`);
  });
  it('never gives two types that share a number the same key', () => {
    const keys = DOCUMENTS.map(([doc]) => key({ ...doc, number: 'R-2026-0001' }));
    expect(new Set(keys).size).toBe(DOCUMENTS.length);
  });
  it('reads back from a name the number and type it was built from', () => {
    for (const [doc] of DOCUMENTS) {
      const who = identifyBillingObject(key(doc));
      expect(who).toMatchObject({ by: 'number', number: doc.number });
      expect(who?.table).toBe({
        invoice: 'invoices', rectifying_invoice: 'invoices', receipt: 'receipt_documents', refund_receipt: 'refund_receipts',
      }[doc.kind]);
    }
  });
  it('reads the names used before #4830 as row ids, and nothing else', () => {
    expect(identifyBillingObject('gyms/g/invoices/7-full-paid.pdf')).toMatchObject({ table: 'invoices', by: 'id', id: 7, type: 'full', state: 'paid' });
    expect(identifyBillingObject('gyms/g/receipts/3.pdf')).toEqual({ table: 'receipt_documents', by: 'id', id: 3 });
    expect(identifyBillingObject('gyms/g/refund_receipts/4.pdf')).toEqual({ table: 'refund_receipts', by: 'id', id: 4 });
    for (const other of ['gyms/g/receipts/copy.pdf', 'gyms/g/refund_receipts/', 'gyms/g/compliance/credentials/x.bin', 'invoices/7-full-paid.pdf']) {
      expect(identifyBillingObject(other)).toBeNull();
    }
  });
  it('keeps a renamed document in the gym folder it is in', () => {
    expect(canonicalKeyFor('gyms/g1-OldName/refund_receipts/4.pdf', { kind: 'refund_receipt', number: 'R-2026-0001' }))
      .toBe('gyms/g1-OldName/receipts/R-2026-0001-refund-receipt.pdf');
    expect(canonicalKeyFor('gyms/g1/other/4.pdf', { kind: 'refund_receipt', number: 'R-2026-0001' })).toBeNull();
  });
  it('refuses a number that is not a file name', () => {
    for (const bad of [null, '', '../x', 'A/1', 'A 1', '-1']) expect(isKeyableDocumentNumber(bad)).toBe(false);
    expect(() => key({ kind: 'refund_receipt', number: '../x' })).toThrow();
  });
  it('maps a representation to its column', () => {
    expect(invoiceKeyColumn('full', 'not-paid')).toBe('full_not_paid_pdf_key');
    expect(invoiceKeyColumn('simplified', 'paid')).toBe('simplified_paid_pdf_key');
  });
  it('names the dedicated private variables when unset', () => {
    const saved = { ...process.env };
    for (const k of Object.keys(process.env)) if (k.startsWith('CLOUDFLARE_R2_PRIVATE')) delete process.env[k];
    try {
      expect(getMissingPrivateStorageConfigKeys()).toEqual([
        'CLOUDFLARE_R2_PRIVATE_ENDPOINT', 'CLOUDFLARE_R2_PRIVATE_ACCESS_KEY_ID',
        'CLOUDFLARE_R2_PRIVATE_SECRET_ACCESS_KEY', 'CLOUDFLARE_R2_PRIVATE_BUCKET']);
    } finally { Object.assign(process.env, saved); }
  });
});
