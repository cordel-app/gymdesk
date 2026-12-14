// #4309 / #4405: who may set a family member's Viewer role.
import { describe, expect, it } from 'vitest';
import { viewerChangeRefusal } from '../domain/familyViewer';

describe('viewerChangeRefusal', () => {
  const family = [1, 2, 3];
  it('lets only the Family Owner change it from the Members App', () => {
    expect(viewerChangeRefusal(1, 1, family, 2)).toBeNull();
    expect(viewerChangeRefusal(2, 1, family, 3)?.code).toBe('family_owner_only');
  });
  it('lets staff change it for any non-owner member of the family (#4405)', () => {
    expect(viewerChangeRefusal(null, 1, family, 3, { staff: true })).toBeNull();
    expect(viewerChangeRefusal(null, 1, family, 1, { staff: true })?.code).toBe('owner_cannot_be_viewer');
    expect(viewerChangeRefusal(null, 1, family, 9, { staff: true })?.code).toBe('family_member_not_found');
  });
});
