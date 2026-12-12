import { describe, expect, it } from 'vitest';
import { accountDeletionRefusal } from '../domain/memberAccountDeletion';

describe('accountDeletionRefusal (#4342)', () => {
  const base = { impersonating: false, isSuperadmin: false, staffGymCount: 0 };
  it('a plain member login may be deleted', () => expect(accountDeletionRefusal(base)).toBeNull());
  it('refused while impersonating, before anything else', () =>
    expect(accountDeletionRefusal({ ...base, impersonating: true, isSuperadmin: true })).toBe('impersonating'));
  it('refused for a superadmin login', () => expect(accountDeletionRefusal({ ...base, isSuperadmin: true })).toBe('staff_login'));
  it('refused for a login that is staff in some gym', () => expect(accountDeletionRefusal({ ...base, staffGymCount: 1 })).toBe('staff_login'));
});
