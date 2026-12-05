import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  allDayDate, gymInputValue, gymWallIso, toWallDate, wallInputValue, wallIso, wallToInstant, wallToLocalDate,
} from '@/lib/gymZoneTime';

// #3951 stage 2 — the Admin Calendar shows and sends the gym's local time whatever the
// browser's zone. The conversions are `Intl`-based and name the zone explicitly, so these
// assertions hold on any host.

describe('an instant in the gym\'s zone', () => {
  it('Madrid: 12:00Z is 13:00 in winter, 11:00Z is 13:00 in summer', () => {
    expect(gymWallIso('2026-12-10T12:00:00.000Z', 'Europe/Madrid')).toBe('2026-12-10T13:00:00');
    expect(gymWallIso('2026-07-10T11:00:00.000Z', 'Europe/Madrid')).toBe('2026-07-10T13:00:00');
  });

  it('the same instant is another wall time in the Canaries and in Colombia', () => {
    expect(gymWallIso('2026-12-10T12:00:00.000Z', 'Atlantic/Canary')).toBe('2026-12-10T12:00:00');
    expect(gymWallIso('2026-12-10T12:00:00.000Z', 'America/Bogota')).toBe('2026-12-10T07:00:00');
  });

  it('crosses the date line of the zone, and midnight reads 00, never 24', () => {
    expect(gymWallIso('2026-12-10T23:30:00.000Z', 'Europe/Madrid')).toBe('2026-12-11T00:30:00');
    expect(gymWallIso('2026-12-10T02:00:00.000Z', 'America/Bogota')).toBe('2026-12-09T21:00:00');
  });

  it('gives the form its datetime-local value', () => {
    expect(gymInputValue('2026-12-10T12:00:00.000Z', 'Europe/Madrid')).toBe('2026-12-10T13:00');
  });

  it('answers empty for an unusable value or zone, never a wrong time', () => {
    expect(gymWallIso('nope', 'Europe/Madrid')).toBe('');
    expect(gymWallIso(null, 'Europe/Madrid')).toBe('');
    expect(gymWallIso('2026-12-10T12:00:00.000Z', 'Not/AZone')).toBe('');
  });
});

describe('wall dates (what the grid is fed and hands back)', () => {
  it('carry the gym\'s time in their UTC fields, and read back as the same wall time', () => {
    const wall = toWallDate('2026-12-10T12:00:00.000Z', 'Europe/Madrid');
    expect(wall.toISOString()).toBe('2026-12-10T13:00:00.000Z');
    expect(wallIso(wall)).toBe('2026-12-10T13:00:00');
    expect(wallInputValue(wall)).toBe('2026-12-10T13:00');
    expect(wallInputValue(wall, true)).toBe('2026-12-10');
  });

  it('a dropped event is sent as the offset-less gym time the API resolves (stage 1)', () => {
    // Dropped on 16:30 of the grid: FullCalendar hands back 16:30 in the UTC fields.
    expect(wallIso(new Date('2026-12-10T16:30:00.000Z'))).toBe('2026-12-10T16:30:00');
  });

  it('a helper written with local getters reads the gym\'s day from the converted date', () => {
    const local = wallToLocalDate(new Date('2026-12-13T00:00:00.000Z')); // a Sunday on the grid
    expect([local.getFullYear(), local.getMonth() + 1, local.getDate(), local.getDay()]).toEqual([2026, 12, 13, 0]);
  });
});

describe('the fetched range', () => {
  it('turns the visible gym-local range into instants', () => {
    expect(wallToInstant(new Date('2026-12-07T00:00:00.000Z'), 'Europe/Madrid').toISOString()).toBe('2026-12-06T23:00:00.000Z');
    expect(wallToInstant(new Date('2026-07-06T00:00:00.000Z'), 'Europe/Madrid').toISOString()).toBe('2026-07-05T22:00:00.000Z');
    expect(wallToInstant(new Date('2026-12-07T00:00:00.000Z'), 'America/Bogota').toISOString()).toBe('2026-12-07T05:00:00.000Z');
  });

  it('round-trips an instant through the gym\'s wall time', () => {
    for (const zone of ['Europe/Madrid', 'Atlantic/Canary', 'America/Bogota']) {
      const instant = new Date('2026-12-10T12:00:00.000Z');
      expect(wallToInstant(toWallDate(instant, zone), zone).toISOString()).toBe(instant.toISOString());
    }
  });
});

describe('an all-day event is a date', () => {
  it('is read as stored, never moved through a zone', () => {
    expect(allDayDate('2026-12-15T00:00:00.000Z')).toBe('2026-12-15');
    expect(allDayDate('2026-12-15T23:59:59.000Z')).toBe('2026-12-15');
    expect(allDayDate('2026-12-15')).toBe('2026-12-15');
    expect(allDayDate(null)).toBe('');
  });
});

describe('the Calendar page uses the gym\'s zone, never the browser\'s', () => {
  const dir = join(__dirname, '..', 'app', '[locale]', 'calendar');
  const page = readFileSync(join(dir, 'page.tsx'), 'utf-8');
  const sessionPanel = readFileSync(join(dir, 'ClassSessionDetailPanel.tsx'), 'utf-8');

  it('runs the grid in UTC mode fed with gym wall times, with the gym\'s own "now"', () => {
    expect(page).toContain('timeZone="UTC"');
    expect(page).toContain('now={() => gymWallIso(new Date(), gymZone)}');
    expect(page).toContain('start: gymWallIso(s.starts_at, gymZone)');
    expect(page).toContain('start: e.all_day ? e.starts_at : gymWallIso(e.starts_at, gymZone)');
    expect(page).not.toContain('resolvedOptions().timeZone');
  });

  it('fetches the visible range as instants', () => {
    expect(page).toContain('from: wallToInstant(info.start, gymZone).toISOString()');
    expect(page).not.toContain('from: info.startStr');
  });

  it('fills the forms with gym-local values and sends gym-local times on drag and resize', () => {
    expect(page).toContain('gymInputValue(e.starts_at, gymZone)');
    expect(page).toContain('starts_at: info.event.allDay ? info.event.startStr : wallIso(info.event.start)');
    expect(page).not.toMatch(/toDateTimeLocal\(|toDateLocal\(/);
    expect(sessionPanel).toContain('setNewStartsAt(gymInputValue(session.starts_at, gymFormat.time_zone))');
    expect(sessionPanel).not.toContain('toDateTimeLocal');
    // The session form still sends its typed values as they are: offset-less gym-local times.
    expect(sessionPanel).toContain('body: JSON.stringify({ starts_at: newStartsAt, ends_at: newEndsAt })');
  });
});
