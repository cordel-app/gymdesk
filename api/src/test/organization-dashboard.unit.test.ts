// #4219: the Organization dashboard's pure rules — the 90-day window in the
// gym's zone, the average that never divides by zero, and members per center.

import { describe, expect, it } from 'vitest';
import { DateTime } from 'luxon';
import { averageAttendees, eventWindow, membersPerCenter } from '../domain/organizationDashboard';

describe('eventWindow', () => {
  it('covers 90 gym-local days, today included, from the local midnight', () => {
    const now = DateTime.fromISO('2026-12-10T23:30:00Z');
    const w = eventWindow('Europe/Madrid', now);
    // 00:30 on the 11th in Madrid: today is the 11th there.
    expect(w.to_date).toBe('2026-12-11');
    expect(w.from_date).toBe('2026-09-13');
    expect(w.from).toBe('2026-09-12 22:00:00');
    expect(w.to).toBe('2026-12-10 23:30:00');
  });
});

describe('averageAttendees', () => {
  it('is attended ÷ held to one decimal, and null when nothing was held', () => {
    expect(averageAttendees(7, 3)).toBe(2.3);
    expect(averageAttendees(0, 4)).toBe(0);
    expect(averageAttendees(0, 0)).toBeNull();
  });
});

describe('membersPerCenter', () => {
  it('counts an All Centers access once for every center and a specific one only where it applies', () => {
    const counts = membersPerCenter([1, 2], [
      { all: true, centerIds: new Set(), online: false },
      { all: false, centerIds: new Set([1]), online: false },
      { all: false, centerIds: new Set(), online: true },
    ]);
    expect(Object.fromEntries(counts)).toEqual({ 1: 2, 2: 1 });
  });
});
