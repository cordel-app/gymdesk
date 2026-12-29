// #4840: the Assigned Staff and Assigned Members tabs, and what the views show of an assignment.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { allNavTabs, filterNavGroups, navigationGroups, visibleNavTabs } from '@/config/navigationGroups';
import { assignableOptions, filterAssignmentRows, relationMark, type Relation } from '@/lib/staffAssignments';

const tabsOf = (href: string) => navigationGroups.flatMap((g) => g.items).find((i) => i.href === href)!.tabs!;
const members = tabsOf('/{{locale}}/members');
const staff = tabsOf('/{{locale}}/staff');
const ids = (...args: Parameters<typeof visibleNavTabs>) => visibleNavTabs(...args).map((t) => t.id);
const relation = (over: Partial<Relation>): Relation =>
  ({ id: 1, name: 'Ana', is_permanent: false, assigned: true, from_sessions: false, ...over });

describe('the two tabs follow the gym setting', () => {
  it.each(['admin', 'front_desk', 'trainer_performance', 'nutritionist', 'superadmin'] as const)('%s', (role) => {
    expect(ids(members, role, {}, { membersLimited: true })).toEqual(['members', 'assigned_staff']);
    expect(ids(staff, role, {}, { membersLimited: true })).toEqual(['staff', 'assigned_members']);
    expect(ids(members, role, {}, { membersLimited: false })).toEqual(['members']);
    expect(ids(staff, role, {})).toEqual(['staff']);
  });

  it('hides a tab whose own flag is off, and never makes it the sidebar link', () => {
    expect(ids(members, 'admin', { 'membership.members.assigned_staff': false }, { membersLimited: true })).toEqual(['members']);
    expect(filterNavGroups(navigationGroups, 'admin', { 'membership.members': false }).some((g) => g.id === 'membership')).toBe(false);
  });

  it('guards each route with its flag', () => {
    for (const tab of allNavTabs().filter((t) => t.onlyWhenMembersLimited)) {
      const layout = join(__dirname, '..', 'app', '[locale]', ...tab.href.split('/').slice(2), 'layout.tsx');
      expect(readFileSync(layout, 'utf8')).toContain(`featureKey="${tab.featureKey}"`);
    }
  });
});

describe('what a row shows', () => {
  it('marks a Permanent assignment, and a relation only sessions hold', () => {
    expect(relationMark(relation({}))).toBeNull();
    expect(relationMark(relation({ from_sessions: true }))).toBeNull();
    expect(relationMark(relation({ is_permanent: true, from_sessions: true }))).toBe('permanent');
    expect(relationMark(relation({ assigned: false, from_sessions: true }))).toBe('from_sessions');
  });

  it('searches both sides, ignoring case and accents', () => {
    const rows = [{ id: 1, name: 'José', related: [relation({})] }, { id: 2, name: 'Mara', related: [] }];
    expect(filterAssignmentRows(rows, 'jose').map((r) => r.id)).toEqual([1]);
    expect(filterAssignmentRows(rows, 'ANA').map((r) => r.id)).toEqual([1]);
    expect(filterAssignmentRows(rows, ' ')).toHaveLength(2);
  });

  it('offers whoever has no stored assignment, sessions or not', () => {
    const options = [{ id: 1 }, { id: 2 }, { id: 3 }];
    expect(assignableOptions(options, [relation({ id: 1 }), relation({ id: 2, assigned: false, from_sessions: true })])).toEqual([{ id: 2 }, { id: 3 }]);
  });
});
