// #611: a role sees a module's menu group exactly when the matrix gives it any admin-route
// access (anything but NONE / R_OWN) — read-only roles included. Flags all on.

import { describe, expect, it } from 'vitest';
import { navigationGroups, filterNavGroups } from '@/config/navigationGroups';
import { canAccessModule, AppRole } from '@/config/permissions';

const ROLES: AppRole[] = ['admin', 'trainer_performance', 'front_desk', 'accountant', 'nutritionist'];
// A group whose sections have no page yet is shown to nobody (#4828).
const moduleGroups = navigationGroups.filter((g) => g.module && g.requiredRole !== 'superadmin' && g.items.some((i) => !i.planned));

describe('menu groups follow the permission matrix', () => {
  for (const role of ROLES) {
    it(role, () => {
      const visible = new Set(filterNavGroups(navigationGroups, role, {}).map((g) => g.labelKey));
      for (const g of moduleGroups) {
        expect(visible.has(g.labelKey), `${role} → ${g.labelKey}`).toBe(canAccessModule(role, g.module!));
      }
    });
  }

  it('read-only roles now see the modules they can read (#611)', () => {
    const groups = (role: AppRole) => filterNavGroups(navigationGroups, role, {}).map((g) => g.labelKey);
    expect(groups('trainer_performance')).toContain('nav.groups.general');
    expect(groups('nutritionist')).toEqual(expect.arrayContaining(['nav.groups.general', 'nav.groups.training']));
    expect(groups('front_desk')).toContain('nav.groups.financials');
    expect(groups('front_desk')).toContain('nav.groups.training');
    expect(groups('front_desk')).not.toContain('nav.groups.nutrition'); // #4785
    expect(groups('accountant')).not.toContain('nav.groups.membership');
  });
});

// #4060: a person with several profiles sees the union of their roles' menus.
describe('several profiles see the union of their roles\' menus', () => {
  it('a Personal Trainer who is also a Nutritionist sees what either one sees', () => {
    const both = new Set(filterNavGroups(navigationGroups, ['trainer_performance', 'nutritionist'], {}).map((g) => g.labelKey));
    for (const g of moduleGroups) {
      const either = canAccessModule('trainer_performance', g.module!) || canAccessModule('nutritionist', g.module!);
      expect(both.has(g.labelKey), g.labelKey).toBe(either);
    }
  });
});

