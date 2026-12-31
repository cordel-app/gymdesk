import { describe, expect, it } from 'vitest';
import {
  bankAccountForm, bankAccountPayload, canRevealIban, groupedIban, type SupplierBankAccount,
} from '@/app/[locale]/finance/suppliers/supplierBankAccount';

// #4828 stage 4 — what the bank account form sends, and who is offered the full IBAN.
const account = { id: 1, account_holder: 'Iron SL', iban_last4: '1332', bic: 'CAIXESBB', is_primary: false } as SupplierBankAccount;

describe('supplier bank account form', () => {
  it('keeps the stored IBAN unless a new one is typed', () => {
    const form = bankAccountForm(account, false);
    expect(form.iban).toBe('');
    expect(bankAccountPayload(form)).toEqual({ account_holder: 'Iron SL', bic: 'CAIXESBB', notes: null, is_primary: false });
    expect(bankAccountPayload({ ...form, iban: ' ES91 ', bic: ' ' })).toMatchObject({ iban: 'ES91', bic: null });
  });

  it('starts the first account as the primary one', () => {
    expect(bankAccountForm(null, true).is_primary).toBe(true);
    expect(bankAccountForm(null, false).is_primary).toBe(false);
  });

  it('prints an IBAN in groups of four', () => {
    expect(groupedIban('ES9121000418450200051332')).toBe('ES91 2100 0418 4502 0005 1332');
  });
});

describe('canRevealIban', () => {
  it('is for an Admin or an Accountant, by any of their roles', () => {
    expect(canRevealIban({ role: 'admin' })).toBe(true);
    expect(canRevealIban({ role: 'front_desk', roles: ['front_desk', 'accountant'] })).toBe(true);
    expect(canRevealIban({ role: 'front_desk' })).toBe(false);
    expect(canRevealIban(null)).toBe(false);
  });
});
