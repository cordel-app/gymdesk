import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { hasEventDateArrived } from '@/lib/gymZoneTime';

// #4185 — Mark Present / Mark Absent are offered from the event's own date, read in the gym's
// zone, never at a UTC day boundary.

describe('hasEventDateArrived', () => {
  const now = new Date('2026-12-10T10:00:00.000Z'); // 11:00 on 10 Dec in Madrid

  it('is false before the event date', () => {
    expect(hasEventDateArrived('2026-12-11T09:00:00.000Z', 'Europe/Madrid', now)).toBe(false);
  });

  it('is true on the event date, even before the event starts', () => {
    expect(hasEventDateArrived('2026-12-10T18:00:00.000Z', 'Europe/Madrid', now)).toBe(true);
  });

  it('is true after the event date', () => {
    expect(hasEventDateArrived('2026-12-01T18:00:00.000Z', 'Europe/Madrid', now)).toBe(true);
  });

  it('reads the date in the gym zone, not in UTC', () => {
    // 23:30Z on 10 Dec is already 11 Dec in Madrid: not arrived at 11:00 on the 10th.
    expect(hasEventDateArrived('2026-12-10T23:30:00.000Z', 'Europe/Madrid', now)).toBe(false);
    // 23:30 Madrid on 10 Dec is 22:30Z; at 23:45 Madrid (still 10 Dec) it has arrived.
    expect(hasEventDateArrived('2026-12-10T22:30:00.000Z', 'Europe/Madrid', new Date('2026-12-10T22:45:00.000Z'))).toBe(true);
    // In Bogotá at 01:00Z on 11 Dec it is still 10 Dec, so an 11 Dec Bogotá event has not arrived.
    expect(hasEventDateArrived('2026-12-11T15:00:00.000Z', 'America/Bogota', new Date('2026-12-11T01:00:00.000Z'))).toBe(false);
  });

  it('answers false for an unusable instant', () => {
    expect(hasEventDateArrived(null, 'Europe/Madrid', now)).toBe(false);
    expect(hasEventDateArrived('nope', 'Europe/Madrid', now)).toBe(false);
  });
});

describe('the participants section both panels share gates the two attendance actions on it', () => {
  // #4576: attendance moved from the session panel into the shared section.
  const src = readFileSync(join(__dirname, '../app/[locale]/calendar/EventParticipantsSection.tsx'), 'utf8');
  it('wraps Mark Present / Mark Absent and leaves Remove on its own rule', () => {
    expect(src).toContain('hasEventDateArrived(session.starts_at, gymFormat.time_zone)');
    expect(src).toMatch(/canWrite && !isCancelled && attendanceDateArrived && \(\s*<div style=\{\{ display: 'flex', gap: 6 \}\}>\s*\{b\.attendance_status !== 'present'/);
    expect(src).toContain("canWrite && !isCancelled && !hasStarted && (");
  });
});
