// #3739: a Staff member's Assigned Centers in the mass communication picker's shape.
import { describe, expect, it } from 'vitest';
import { toggleAllCenters, toggleCenter, toggleOnline, toggleSpecificCenters } from '../lib/massCommunication';
import {
  missingDefaultCenter, nextDefaultCenter, staffLocationLabels, staffLocationChanged, staffSelectionFrom, toStaffLocationPayload,
} from '../lib/staffLocations';

describe('staffSelectionFrom', () => {
  it('shows a saved All centers assignment with no specific centers', () => {
    const s = staffSelectionFrom(1, 0, [3]);
    expect(s).toMatchObject({ all_centers: true, specific_centers: false, online: false, center_ids: [] });
  });
  it('shows saved specific centers under Specific centres, and Online', () => {
    expect(staffSelectionFrom(0, 1, [5, 2])).toMatchObject({
      all_centers: false, specific_centers: true, online: true, center_ids: [2, 5],
    });
  });
  it('shows nothing selected for a staff member with no locations', () => {
    expect(staffSelectionFrom(false, false, [])).toMatchObject({ all_centers: false, specific_centers: false, online: false });
  });
});

describe('switching modes', () => {
  it('All centres drops the specific centers from the payload, leaving no stale selection', () => {
    const specific = staffSelectionFrom(false, false, [1, 2]);
    const all = toggleAllCenters(specific);
    expect(toStaffLocationPayload(all, 1)).toEqual({ all_centers: true, online_access: false, center_ids: [], default_center_id: null });
  });
  it('unchecking Specific centres clears its centers; Online is kept', () => {
    const s = toggleSpecificCenters(toggleOnline(staffSelectionFrom(false, false, [1])));
    expect(toStaffLocationPayload(s, 1)).toEqual({ all_centers: false, online_access: true, center_ids: [], default_center_id: null });
  });
  it('keeps the default only while it is held, and picks the only one held', () => {
    const s = staffSelectionFrom(false, false, [1, 2]);
    expect(nextDefaultCenter(s, 2)).toBe(2);
    expect(nextDefaultCenter(toggleCenter(s, 2), 2)).toBe(1);
    expect(nextDefaultCenter(staffSelectionFrom(false, false, [1, 2, 3]), 9)).toBeNull();
  });
  it('several specific centers need a default', () => {
    const s = staffSelectionFrom(false, false, [1, 2]);
    expect(missingDefaultCenter(s, null)).toBe(true);
    expect(missingDefaultCenter(s, 2)).toBe(false);
    expect(missingDefaultCenter(toggleAllCenters(s), null)).toBe(false);
  });
});

describe('staffLocationLabels', () => {
  it('lists All centres or the centers, then Online', () => {
    expect(staffLocationLabels(1, 1, [{ name: 'A' }])).toEqual([{ key: 'all_centers' }, { key: 'online' }]);
    expect(staffLocationLabels(0, 0, [{ name: 'A' }, { name: 'B' }])).toEqual([{ key: 'center', name: 'A' }, { key: 'center', name: 'B' }]);
    expect(staffLocationLabels(0, 0, [])).toEqual([]);
  });
});

// #4133: the Staff form writes its centers only when the picker changed them.
describe('staffLocationChanged', () => {
  const initial = toStaffLocationPayload(staffSelectionFrom(false, false, [1]), 1);
  it('an untouched assignment is not a change', () => {
    expect(staffLocationChanged(initial, staffSelectionFrom(false, false, [1]), 1)).toBe(false);
  });
  it('a staff member with no centers assigned to the one active center is a change', () => {
    const none = toStaffLocationPayload(staffSelectionFrom(false, false, []), null);
    const sel = toggleCenter(toggleSpecificCenters(staffSelectionFrom(false, false, [])), 7);
    expect(staffLocationChanged(none, sel, null)).toBe(true);
    expect(toStaffLocationPayload(sel, null)).toEqual({ all_centers: false, online_access: false, center_ids: [7], default_center_id: 7 });
  });
  it('a different default, Online or All centres is a change', () => {
    const two = toStaffLocationPayload(staffSelectionFrom(false, false, [1, 2]), 1);
    expect(staffLocationChanged(two, staffSelectionFrom(false, false, [1, 2]), 2)).toBe(true);
    expect(staffLocationChanged(initial, toggleOnline(staffSelectionFrom(false, false, [1])), 1)).toBe(true);
    expect(staffLocationChanged(initial, toggleAllCenters(staffSelectionFrom(false, false, [1])), 1)).toBe(true);
  });
});
