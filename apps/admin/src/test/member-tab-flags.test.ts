import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { MEMBER_TABS, resolveMemberTab, visibleMemberTabs as visibleTabsFor } from '../app/[locale]/members/memberTabs';
import { navigationGroups } from '../config/navigationGroups';
import { featureFlagLabelKey, compareFeatureFlagSiblings } from '../lib/featureFlagLabels';

const SRC = join(__dirname, '..');
const read = (...p: string[]) => readFileSync(join(SRC, ...p), 'utf8');
const ids = (tabs: { id: string }[]) => tabs.map((tab) => tab.id);
const all = MEMBER_TABS.map((tab) => tab.id);
type Opts = Parameters<typeof visibleTabsFor>[0];
/** A role that reads everything, in a gym with Only their Members, unless the case says otherwise. */
const visibleMemberTabs = (opts: Omit<Opts, 'canReadNutrition' | 'canReadPersonalGoals' | 'membersLimited'> & Partial<Opts>) =>
  visibleTabsFor({ canReadNutrition: true, canReadPersonalGoals: true, membersLimited: true, ...opts });

describe('#3731 stage 2 — Member card tab flags', () => {
  it('every tab is its own child flag of membership.members', () => {
    for (const tab of MEMBER_TABS) expect(tab.featureKey).toBe(`membership.members.${tab.id}`);
  });

  it('shows every tab while no flag is off', () => {
    expect(ids(visibleMemberTabs({ flags: {}, allFlagsOn: false, canReadPayments: true }))).toEqual(all);
  });

  it('tabs are independent of each other', () => {
    const visible = ids(visibleMemberTabs({ flags: { 'membership.members.bookings': false }, allFlagsOn: false, canReadPayments: true }));
    expect(visible).toEqual(all.filter((id) => id !== 'bookings'));
  });

  it('a disabled Members item hides every tab, and an enabled one does not override a disabled tab', () => {
    expect(visibleMemberTabs({ flags: { 'membership.members': false }, allFlagsOn: false, canReadPayments: true })).toEqual([]);
    expect(visibleMemberTabs({ flags: { membership: false }, allFlagsOn: false, canReadPayments: true })).toEqual([]);
    const visible = ids(visibleMemberTabs({
      flags: { 'membership.members': true, 'membership.members.progress': false },
      allFlagsOn: false,
      canReadPayments: true,
    }));
    expect(visible).not.toContain('progress');
  });

  it('keeps Payments and Purchases behind PAYMENTS read access, whatever the flags', () => {
    const visible = ids(visibleMemberTabs({ flags: {}, allFlagsOn: true, canReadPayments: false }));
    expect(visible).not.toContain('payments');
    expect(visible).not.toContain('purchases');
  });

  it('hides Nutrition and Personal Goals, each on its own, from a role that cannot read them (#4785)', () => {
    const base = { flags: {}, allFlagsOn: false, canReadPayments: true };
    expect(ids(visibleMemberTabs({ ...base, canReadNutrition: false, canReadPersonalGoals: false })))
      .toEqual(all.filter((id) => id !== 'nutrition' && id !== 'personal_goals'));
    expect(ids(visibleMemberTabs({ ...base, canReadNutrition: false }))).toEqual(all.filter((id) => id !== 'nutrition'));
    // A saved link to a hidden tab opens the first one the role sees.
    expect(resolveMemberTab('nutrition', visibleMemberTabs({ ...base, canReadNutrition: false }))).toBe('profile');
  });

  it('has Assigned Staff only while the gym shows its trainers Only their Members, a superadmin included (#4840)', () => {
    const base = { flags: {}, canReadPayments: true, membersLimited: false };
    for (const allFlagsOn of [false, true]) {
      const visible = visibleMemberTabs({ ...base, allFlagsOn });
      expect(ids(visible)).toEqual(all.filter((id) => id !== 'assigned_staff'));
      expect(resolveMemberTab('assigned_staff', visible)).toBe('profile');
    }
    expect(ids(visibleMemberTabs({ ...base, allFlagsOn: false, membersLimited: true, flags: { 'membership.members.assigned_staff': false } })))
      .not.toContain('assigned_staff');
  });

  it('a superadmin acting as themselves sees every tab', () => {
    expect(ids(visibleMemberTabs({ flags: { 'membership.members.profile': false }, allFlagsOn: true, canReadPayments: true }))).toEqual(all);
  });

  it('a hidden selected tab falls back to the first visible one, and none to null', () => {
    const visible = visibleMemberTabs({ flags: { 'membership.members.profile': false }, allFlagsOn: false, canReadPayments: true });
    expect(resolveMemberTab('profile', visible)).toBe('family');
    expect(resolveMemberTab('nutrition', visible)).toBe('nutrition');
    expect(resolveMemberTab('profile', [])).toBeNull();
  });

  it('the Feature Flags page names and orders each tab flag from the declaration', () => {
    const members = navigationGroups.flatMap((g) => g.items).find((item) => item.featureKey === 'membership.members')!;
    expect(members.cardTabs!.map((tab) => tab.featureKey)).toEqual(MEMBER_TABS.map((tab) => tab.featureKey));
    for (const tab of MEMBER_TABS) expect(featureFlagLabelKey(tab.featureKey)).toBe(`members.${tab.labelKey}`);
    const keys = MEMBER_TABS.map((tab) => tab.featureKey);
    expect([...keys].reverse().sort(compareFeatureFlagSiblings)).toEqual(keys);
  });

  it('the Members page draws only the visible tabs and mounts no section when every tab is off', () => {
    const page = read('app', '[locale]', 'members', 'page.tsx');
    expect(page).toContain('tabs={visibleTabs}');
    expect(page).toContain('resolveMemberTab(tabFor(m.id), visibleTabs)');
    expect(page).toContain("{isExpanded && activeTab && (");
  });
});
