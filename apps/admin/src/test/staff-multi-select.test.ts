// #4759 — choosing specific staff members from a searchable checkbox dropdown.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { filterStaffOptions, staffSelectionText, toggleStaffId } from '@/lib/staffMultiSelect';

const staff = [{ id: 1, name: 'Ana López' }, { id: 2, name: 'Toni Vidal' }, { id: 3, name: 'Àlex Roca' }];

describe('staff member selector', () => {
  it('searches by name, ignoring case, accents and outer spaces', () => {
    expect(filterStaffOptions(staff, ' lopez ').map((s) => s.id)).toEqual([1]);
    expect(filterStaffOptions(staff, 'alex').map((s) => s.id)).toEqual([3]);
    expect(filterStaffOptions(staff, '  ')).toEqual(staff);
    // A person is searched by name, never by an id nobody sees.
    expect(filterStaffOptions(staff, '2')).toEqual([]);
  });
  it('ticks and unticks one person and leaves everyone else as they were', () => {
    expect(toggleStaffId([1, 9], 3)).toEqual([1, 9, 3]);
    expect(toggleStaffId([1, 9, 3], 9)).toEqual([1, 3]);
  });
  it('reads as a prompt, as names, or as a count', () => {
    const text = (ids: number[]) => staffSelectionText(staff, ids, (k, v) => (v ? `${k}:${v.count}` : k));
    expect(text([])).toBe('placeholder');
    expect(text([2, 1])).toBe('Toni Vidal, Ana López');
    expect(text([1, 2, 3])).toBe('count:3');
  });
  it('is worded in every language', () => {
    for (const l of ['en', 'es', 'ca']) {
      const copy = JSON.parse(readFileSync(join(__dirname, '..', '..', 'locales', 'base', `${l}.json`), 'utf-8')).staff_select;
      expect(Object.keys(copy).sort()).toEqual(['count', 'no_match', 'placeholder', 'search']);
      expect(copy.count).toContain('{count}');
    }
  });
});
