import { describe, expect, it } from 'vitest';
import { blockingNoAdminAccess } from '@/lib/adminAccess';

const base = { signedIn: true, isSuperadmin: false, loaded: true, loading: false, gymCount: 0 };

describe('blockingNoAdminAccess (#4108)', () => {
  it('blocks a signed-in person whose gym list came back empty', () => {
    expect(blockingNoAdminAccess(base)).toBe(true);
  });
  it('does not block while loading, after a failed read, signed out, for a superadmin, or with a gym', () => {
    expect(blockingNoAdminAccess({ ...base, loading: true })).toBe(false);
    expect(blockingNoAdminAccess({ ...base, loaded: false })).toBe(false);
    expect(blockingNoAdminAccess({ ...base, signedIn: false })).toBe(false);
    expect(blockingNoAdminAccess({ ...base, isSuperadmin: true })).toBe(false);
    expect(blockingNoAdminAccess({ ...base, gymCount: 1 })).toBe(false);
  });
});
