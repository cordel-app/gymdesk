import { describe, expect, it } from 'vitest';
import { accountDeletionErrorKey, isDeletionConfirmed, offersAccountDeletion } from '../lib/accountDeletion';

describe('account deletion (#4342)', () => {
  it('is offered to the member only, never in impersonation or Support mode', () => {
    expect(offersAccountDeletion({ isImpersonating: false, supportMode: false })).toBe(true);
    expect(offersAccountDeletion({ isImpersonating: true, supportMode: false })).toBe(false);
    expect(offersAccountDeletion({ isImpersonating: false, supportMode: true })).toBe(false);
  });
  it('confirms on the localized word, case and spaces ignored', () => {
    expect(isDeletionConfirmed(' eliminar ', 'ELIMINAR')).toBe(true);
    expect(isDeletionConfirmed('DELET', 'DELETE')).toBe(false);
    expect(isDeletionConfirmed('', '')).toBe(false);
  });
  it('explains a staff login refusal with its own key', () => {
    expect(accountDeletionErrorKey({ status: 409, code: 'staff_login' })).toBe('delete_account_error_staff');
    expect(accountDeletionErrorKey({ status: 502 })).toBe('delete_account_error');
  });
});
