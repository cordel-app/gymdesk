// #3895 stage 3 — the `+ Add Schedule Rule` search-and-select picker's pure half.
import { describe, expect, it } from 'vitest';
import { ruleSearchBody, ruleSearchColumns, ruleSearchEnabled } from '../app/[locale]/members/scheduleEntriesView';

const slot = (weekday: number, start: string) => ({
  weekday, start_time: start, end_time: '23:00', activity_type_id: 1, professional_service_id: 2,
  center_id: null, professional_service_name: 'PT', activity_type_name: 'Act', center_name: null,
});

describe('rule search picker', () => {
  it('enables Search only when the members meet the participant requirement', () => {
    expect(ruleSearchEnabled({ booking_type: 'open_group', min_participants: 3 }, 0)).toBe(false);
    expect(ruleSearchEnabled({ booking_type: 'open_group', min_participants: 3 }, 1)).toBe(true);
    expect(ruleSearchEnabled({ booking_type: 'family_only', min_participants: 2 }, 1)).toBe(false);
    expect(ruleSearchEnabled({ booking_type: 'family_only', min_participants: 2 }, 2)).toBe(true);
    expect(ruleSearchEnabled({ booking_type: 'family_only', min_participants: null }, 1)).toBe(true);
    expect(ruleSearchEnabled(undefined, 1)).toBe(true);
  });

  it('draws seven weekday columns, Monday first, empty before a search and where the API sent none', () => {
    expect(ruleSearchColumns(null).map((c) => [c.weekday, c.slots.length])).toEqual([[1, 0], [2, 0], [3, 0], [4, 0], [5, 0], [6, 0], [7, 0]]);
    const cols = ruleSearchColumns({ days: [{ weekday: 3, slots: [slot(3, '10:00')] }], offered: true });
    expect(cols).toHaveLength(7);
    expect(cols[2].slots.map((s) => s.start_time)).toEqual(['10:00']);
    expect(cols.filter((c) => c.slots.length === 0)).toHaveLength(6);
  });

  it('builds the search body', () => {
    expect(ruleSearchBody(4, [1, 2])).toEqual({ professional_service_id: 4, member_ids: [1, 2] });
  });
});
