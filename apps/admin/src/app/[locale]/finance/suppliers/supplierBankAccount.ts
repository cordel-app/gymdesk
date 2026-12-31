/** #4828 stage 4 — a supplier's bank account as the API answers it, and what its form sends. */
import { gymRoles, type AppRole } from '@/config/permissions';

export interface SupplierBankAccount {
  id: number;
  supplier_id: number;
  account_holder: string;
  iban_last4: string;
  bic: string | null;
  notes: string | null;
  is_primary: boolean;
  verification_status: 'not_verified' | 'verified' | 'failed';
  verification_checked_at: string | null;
  verification_checked_by: string | null;
  last_viewed_at: string | null;
  last_viewed_by: string | null;
  created_at: string;
  created_by: string | null;
  modified_at: string | null;
  modified_by: string | null;
}

export const maskedIban = (account: Pick<SupplierBankAccount, 'iban_last4'>): string => `•••• ${account.iban_last4}`;

/** In groups of four, as it is printed. */
export const groupedIban = (iban: string): string => iban.replace(/(.{4})(?=.)/g, '$1 ');

/** Mirrors the API's own check on `POST …/reveal`. */
export function canRevealIban(gym: { role: AppRole; roles?: readonly AppRole[] | null } | null | undefined): boolean {
  return !!gym && gymRoles(gym).some((r) => r === 'admin' || r === 'accountant');
}

export interface BankAccountFormValues {
  account_holder: string;
  iban: string;
  bic: string;
  notes: string;
  is_primary: boolean;
}

/** The IBAN starts empty: the form never receives the stored one. */
export const bankAccountForm = (account: SupplierBankAccount | null, first: boolean): BankAccountFormValues => ({
  account_holder: account?.account_holder ?? '',
  iban: '',
  bic: account?.bic ?? '',
  notes: account?.notes ?? '',
  is_primary: account ? account.is_primary : first,
});

/** The body of the POST and of the PUT. An empty IBAN is left out, which keeps the stored one. */
export function bankAccountPayload(values: BankAccountFormValues): Record<string, unknown> {
  const iban = values.iban.trim();
  return {
    account_holder: values.account_holder.trim(),
    bic: values.bic.trim() || null,
    notes: values.notes.trim() || null,
    is_primary: values.is_primary,
    ...(iban ? { iban } : null),
  };
}
