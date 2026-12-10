import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  ACTIVE_PLANS_DEFAULT_SORT, PAST_PLANS_DEFAULT_SORT, calendarDayValue, sortAssignedPlans,
  type SortableAssignedPlanRow,
} from '@/components/assignedPlan/assignedPlanSort';
import { nextSort } from '@/lib/listSort';

// #4258 — the Member card's Active Plans and Past Plans: one column layout,
// sortable headers, Past Plans opening on End Date descending.

const SRC = join(__dirname, '..');
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const tableSrc = strip(readFileSync(join(SRC, 'components', 'assignedPlan', 'AssignedPlansTable.tsx'), 'utf-8'));
const sectionSrc = strip(readFileSync(join(SRC, 'app', '[locale]', 'members', 'MemberMembershipPlans.tsx'), 'utf-8'));
const dataTableSrc = strip(readFileSync(join(SRC, 'components', 'DataTable.tsx'), 'utf-8'));

const labels = {
  relationship: (v: 'primary' | 'linked') => (v === 'primary' ? 'Primary' : 'Linked'),
  status: (s: string) => ({ active: 'Active', cancelled: 'Cancelled', expired: 'Expired', paused: 'Paused' }[s] ?? s),
};

function row(id: number, over: Partial<SortableAssignedPlanRow> = {}): SortableAssignedPlanRow {
  return { id, plan_name: `Plan ${id}`, starts_at: null, ends_at: null, lifecycle_status: 'active', ...over };
}

const ids = (rows: SortableAssignedPlanRow[]) => rows.map((r) => r.id);

describe('#4258: sorting the member-scoped plan lists', () => {
  it('Past Plans opens on End Date descending, Active Plans on the API order', () => {
    expect(PAST_PLANS_DEFAULT_SORT).toEqual({ key: 'ends_at', direction: 'desc' });
    const rows = [row(1, { plan_name: 'B' }), row(2, { plan_name: 'A' })];
    expect(ids(sortAssignedPlans(rows, ACTIVE_PLANS_DEFAULT_SORT, labels))).toEqual([1, 2]);
  });

  it('orders End Dates chronologically, newest first, with empty ones last', () => {
    const rows = [
      row(1, { ends_at: '2026-02-28' }),
      row(2, { ends_at: null }),
      row(3, { ends_at: '2026-11-05T00:00:00.000Z' }),
      row(4, { ends_at: '2025-12-31' }),
    ];
    expect(ids(sortAssignedPlans(rows, PAST_PLANS_DEFAULT_SORT, labels))).toEqual([3, 1, 4, 2]);
    // Ascending keeps the empty date last too.
    expect(ids(sortAssignedPlans(rows, { key: 'ends_at', direction: 'asc' }, labels))).toEqual([4, 1, 3, 2]);
  });

  it('compares dates as calendar days, not strings', () => {
    expect(calendarDayValue('2026-09-01')).toBe(20260901);
    expect(calendarDayValue('not a date')).toBeNull();
    // A string compare would put "2026-10-01" before "2026-9-…"-like oddities; malformed is empty.
    const rows = [row(1, { starts_at: '2026-10-01' }), row(2, { starts_at: '2026-02-01' }), row(3, { starts_at: 'garbage' })];
    expect(ids(sortAssignedPlans(rows, { key: 'starts_at', direction: 'asc' }, labels))).toEqual([2, 1, 3]);
  });

  it('sorts a reactivating plan by the open End Date it shows', () => {
    const rows = [row(1, { ends_at: '2026-03-01', lifecycle_status: 'to_be_reactivated' }), row(2, { ends_at: '2026-01-01' })];
    expect(ids(sortAssignedPlans(rows, PAST_PLANS_DEFAULT_SORT, labels))).toEqual([2, 1]);
  });

  it('sorts text columns by the label shown, ties by newest assignment', () => {
    const rows = [
      row(1, { lifecycle_status: 'paused' }),
      row(2, { lifecycle_status: 'active' }),
      row(3, { lifecycle_status: 'cancelled' }),
      row(4, { lifecycle_status: 'active' }),
    ];
    expect(ids(sortAssignedPlans(rows, { key: 'status', direction: 'asc' }, labels))).toEqual([4, 2, 3, 1]);
    expect(ids(sortAssignedPlans(rows, { key: 'status', direction: 'desc' }, labels))).toEqual([1, 3, 4, 2]);
    const named = [row(1, { plan_name: 'zeta' }), row(2, { plan_name: 'Alpha' }), row(3, { plan_name: null })];
    expect(ids(sortAssignedPlans(named, { key: 'plan', direction: 'asc' }, labels))).toEqual([2, 1, 3]);
    const rel = [row(1, { assignment_relationship: 'primary' }), row(2, { assignment_relationship: 'linked' }), row(3)];
    expect(ids(sortAssignedPlans(rel, { key: 'relationship', direction: 'asc' }, labels))).toEqual([2, 1, 3]);
  });

  it('a second click on a header reverses it, another header starts ascending', () => {
    expect(nextSort(PAST_PLANS_DEFAULT_SORT, 'ends_at')).toEqual({ key: 'ends_at', direction: 'asc' });
    expect(nextSort(ACTIVE_PLANS_DEFAULT_SORT, 'plan')).toEqual({ key: 'plan', direction: 'asc' });
  });
});

describe('#4258: one column layout for Active and Past Plans', () => {
  it('the member columns declare their widths from one constant and sort keys on every data column', () => {
    const member = tableSrc.slice(tableSrc.indexOf('const memberColumns'), tableSrc.indexOf('return (\n    <DataTable'));
    for (const key of ['plan', 'relationship', 'starts_at', 'ends_at', 'status']) {
      expect(member).toContain(`sortKey: '${key}'`);
      expect(member).toContain(`MEMBER_PLAN_COLUMN_WIDTHS.${key}`);
    }
    expect(member).toContain('MEMBER_PLAN_COLUMN_WIDTHS.actions');
    // The actions column does not sort.
    expect(member.match(/sortKey:/g)?.length).toBe(5);
  });

  it('lays the member list out from those widths alone', () => {
    expect(tableSrc).toContain("fixedLayout={scope === 'member'}");
    expect(dataTableSrc).toContain("tableLayout: 'fixed'");
  });

  it('the Member card hands Past Plans its End Date descending default', () => {
    expect(sectionSrc).toContain('defaultSort={PAST_PLANS_DEFAULT_SORT}');
  });
});
