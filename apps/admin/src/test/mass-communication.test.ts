// #3562 — the Admin half of Send Mass Communication: when Send is offered and
// what the confirmation lists. The audience itself is the API's.
import { describe, expect, it } from 'vitest';
import {
  EMPTY_MASS_SELECTION, canSend, disabledControls, scopeBullets, selectionKey, toRequestScopes,
  toggleAllCenters, toggleAllMembers, toggleCenter, toggleOnline, toggleSpecificCenters,
} from '../lib/massCommunication';

const centers = [{ id: 1, name: 'Centre A' }, { id: 2, name: 'Centre B' }];

describe('canSend', () => {
  const sel = { ...EMPTY_MASS_SELECTION, online: true };
  const base = { selection: sel, count: 3, countFor: selectionKey(sel), title: 'Hi', message: 'Body' };
  it('needs a current, non-zero count and a subject and message', () => {
    expect(canSend(base)).toBe(true);
    expect(canSend({ ...base, count: 0 })).toBe(false);
    expect(canSend({ ...base, count: null })).toBe(false);
    expect(canSend({ ...base, countFor: selectionKey(EMPTY_MASS_SELECTION) })).toBe(false); // stale
    expect(canSend({ ...base, title: '  ' })).toBe(false);
    expect(canSend({ ...base, message: '' })).toBe(false);
    expect(canSend({ ...base, selection: EMPTY_MASS_SELECTION, countFor: selectionKey(EMPTY_MASS_SELECTION) })).toBe(false);
  });
});

describe('scopeBullets', () => {
  it('lists every selected scope once, centres by name', () => {
    const s = toggleCenter(toggleCenter(toggleOnline(toggleSpecificCenters(EMPTY_MASS_SELECTION)), 2), 1);
    expect(scopeBullets(s, centers)).toEqual([
      { key: 'online' }, { key: 'center', name: 'Centre A' }, { key: 'center', name: 'Centre B' },
    ]);
    expect(toggleCenter(s, 1).center_ids).toEqual([2]);
  });
});

describe('#3619 mutually exclusive targeting', () => {
  it('All members disables every other control and is sent alone', () => {
    const s = toggleAllMembers(toggleCenter(toggleOnline(toggleSpecificCenters(EMPTY_MASS_SELECTION)), 1));
    expect(disabledControls(s)).toEqual({ others: true, centers: true });
    expect(toRequestScopes(s)).toEqual({ all_members: true, all_centers: false, online: false, center_ids: [] });
    const back = toggleAllMembers(s); // unchecking re-enables, keeping the earlier choices
    expect(disabledControls(back)).toEqual({ others: false, centers: false });
    expect(toRequestScopes(back)).toEqual({ all_members: false, all_centers: false, online: true, center_ids: [1] });
  });
  it('All centers unchecks Specific centers and clears its centers', () => {
    const s = toggleAllCenters(toggleCenter(toggleSpecificCenters(EMPTY_MASS_SELECTION), 2));
    expect(s.specific_centers).toBe(false);
    expect(s.center_ids).toEqual([]);
    expect(disabledControls(s).centers).toBe(true);
  });
  it('Specific centers unchecks All centers and allows several centers', () => {
    const s = toggleCenter(toggleCenter(toggleSpecificCenters(toggleAllCenters(EMPTY_MASS_SELECTION)), 1), 2);
    expect(s.all_centers).toBe(false);
    expect(toRequestScopes(s).center_ids).toEqual([1, 2]);
  });
  it('Specific centers needs at least one centre to send', () => {
    const s = toggleOnline(toggleSpecificCenters(EMPTY_MASS_SELECTION));
    expect(canSend({ selection: s, count: 3, countFor: selectionKey(s), title: 'Hi', message: 'Body' })).toBe(false);
  });
  it('Online combines with either centre choice', () => {
    expect(toRequestScopes(toggleOnline(toggleAllCenters(EMPTY_MASS_SELECTION))))
      .toEqual({ all_members: false, all_centers: true, online: true, center_ids: [] });
  });
});
