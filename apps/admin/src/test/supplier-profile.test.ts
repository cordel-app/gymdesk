import { describe, expect, it } from 'vitest';
import {
  emptySupplierForm, offeredCategories, toSupplierForm, toSupplierPayload, type Supplier,
} from '@/app/[locale]/finance/suppliers/supplierProfile';

// #4828 stage 3 — what the Supplier form sends and offers.
const supplier = {
  id: 7, supplier_type: 'individual', name: 'Ana', legal_name: null, tax_id: '1Z', tax_country_code: 'ES', email: null,
  phone: null, website: null, address_line_1: null, address_line_2: null, postal_code: '08001', city: null, region: null,
  country_code: null, category_id: 3, category_name: 'Rent', default_payment_method: 'direct_debit', payment_terms_days: 0, currency_code: 'EUR', notes: null,
  status: 'active', created_at: '', created_by: null, modified_at: null, modified_by: null,
} as Supplier;

describe('supplier form', () => {
  it('sends back what it was opened with, a 0-day term included', () => {
    expect(toSupplierPayload(toSupplierForm(supplier))).toMatchObject({
      supplier_type: 'individual', name: 'Ana', legal_name: null, postal_code: '08001', category_id: 3, payment_terms_days: 0,
    });
  });

  it('clears emptied fields and leaves the status to its own control', () => {
    const payload = toSupplierPayload({ ...toSupplierForm(supplier), tax_id: '  ', payment_terms_days: '', category_id: '' });
    expect(payload).toMatchObject({ tax_id: null, payment_terms_days: null, category_id: null });
    expect(payload).not.toHaveProperty('status');
    expect(toSupplierPayload({ ...emptySupplierForm(), name: 'New' })).toMatchObject({ supplier_type: 'company', name: 'New' });
  });

  it('offers active categories and the inactive one the supplier already has', () => {
    const options = {
      countries: [], currencies: [],
      categories: [{ id: 1, name: 'A', status: 'active' as const }, { id: 2, name: 'B', status: 'inactive' as const }, { id: 3, name: 'Rent', status: 'inactive' as const }],
    };
    expect(offeredCategories(options, null).map((c) => c.id)).toEqual([1]);
    expect(offeredCategories(options, supplier).map((c) => c.id)).toEqual([1, 3]);
    expect(offeredCategories(null, supplier).map((c) => c.id)).toEqual([3]);
  });
});
