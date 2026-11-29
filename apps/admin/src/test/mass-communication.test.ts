// #3562 — the Admin half of Send Mass Communication: when Send is offered and
// what the confirmation lists. The audience itself is the API's.
import { describe, expect, it } from 'vitest';
import {
  EMPTY_MASS_SELECTION, canSend, scopeBullets, selectionKey, toggleCenter,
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
    const s = toggleCenter(toggleCenter({ ...EMPTY_MASS_SELECTION, all_centers: true, online: true }, 2), 1);
    expect(scopeBullets(s, centers)).toEqual([
      { key: 'all_centers' }, { key: 'online' }, { key: 'center', name: 'Centre A' }, { key: 'center', name: 'Centre B' },
    ]);
    expect(toggleCenter(s, 1).center_ids).toEqual([2]);
  });
});
