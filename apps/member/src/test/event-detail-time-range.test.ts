import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { DEFAULT_GYM_FORMAT, formatGymDateTimeRange, type GymFormatSettings } from '../lib/gymFormat';

// #4625 — the Calendar Event detail shows the event's start and end times,
// the end being the occurrence's configured `ends_at` (the API keeps it at
// start + Duration; Buffer Time is never part of it), formatted by the gym formatter.

const madrid24: GymFormatSettings = { ...DEFAULT_GYM_FORMAT, time_zone: 'Europe/Madrid' };

describe('formatGymDateTimeRange', () => {
  it('shows the date once with the start and end times on the same day', () => {
    expect(formatGymDateTimeRange('2026-12-18T17:00:00Z', '2026-12-18T18:00:00Z', madrid24))
      .toBe('18/12/2026 18:00 – 19:00');
  });

  it('shows the end exactly as given, without adding or recomputing a duration', () => {
    expect(formatGymDateTimeRange('2026-12-18T17:00:00Z', '2026-12-18T17:45:00Z', madrid24))
      .toBe('18/12/2026 18:00 – 18:45');
  });

  it('follows the 12h time format and date format', () => {
    const us: GymFormatSettings = { ...madrid24, date_format: 'MM/DD/YYYY', time_format: '12h' };
    expect(formatGymDateTimeRange('2026-12-18T17:00:00Z', '2026-12-18T18:30:00Z', us))
      .toBe('12/18/2026 06:00 PM – 07:30 PM');
  });

  it('names the end date when the event ends on another gym-local day', () => {
    expect(formatGymDateTimeRange('2026-12-18T22:30:00Z', '2026-12-18T23:30:00Z', madrid24))
      .toBe('18/12/2026 23:30 – 19/12/2026 00:30');
  });

  it('falls back to the start alone when the end is missing or unreadable', () => {
    expect(formatGymDateTimeRange('2026-12-18T17:00:00Z', null, madrid24)).toBe('18/12/2026 18:00');
    expect(formatGymDateTimeRange('2026-12-18T17:00:00Z', 'nope', madrid24)).toBe('18/12/2026 18:00');
  });
});

describe('Calendar Event detail sheet', () => {
  it('formats the selected event as a start–end range from its ends_at', () => {
    const page = readFileSync(join(__dirname, '../app/[locale]/calendar/page.tsx'), 'utf8');
    expect(page).toContain('formatGymDateTimeRange(selected.starts_at, selected.ends_at, eventFormat)');
  });
});
