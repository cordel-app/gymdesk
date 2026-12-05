// #3951 stage 1 — an event time received from a client names one UTC instant: an offset-less
// value is the gym's local time, converted with the zone's own rules for that date; a value with
// an offset is that instant. Pure: no DB, no HTTP, and no dependency on the host's time zone.

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveEventInstant, resolveEventTimes } from '../domain/eventTime';

const iso = (value: unknown, zone: string) => {
  const r = resolveEventInstant(value, zone);
  return r.ok ? r.instant.toISOString() : r.code;
};

describe('an offset-less time is the gym\'s local time', () => {
  it('Madrid: winter is UTC+1, summer is UTC+2', () => {
    expect(iso('2026-12-10T13:00', 'Europe/Madrid')).toBe('2026-12-10T12:00:00.000Z');
    expect(iso('2026-07-10T13:00', 'Europe/Madrid')).toBe('2026-07-10T11:00:00.000Z');
  });

  it('the Canary Islands: winter is UTC, summer is UTC+1', () => {
    expect(iso('2026-12-10T13:00', 'Atlantic/Canary')).toBe('2026-12-10T13:00:00.000Z');
    expect(iso('2026-07-10T13:00', 'Atlantic/Canary')).toBe('2026-07-10T12:00:00.000Z');
  });

  it('Colombia has no daylight saving: UTC-5 all year', () => {
    expect(iso('2026-12-10T13:00', 'America/Bogota')).toBe('2026-12-10T18:00:00.000Z');
    expect(iso('2026-07-10T13:00', 'America/Bogota')).toBe('2026-07-10T18:00:00.000Z');
  });

  it('the issue\'s example: 13:00 in Madrid is 12:00 in the Canaries and 07:00 in Colombia', () => {
    const instant = iso('2026-12-10T13:00', 'Europe/Madrid');
    expect(instant).toBe(iso('2026-12-10T12:00', 'Atlantic/Canary'));
    expect(instant).toBe(iso('2026-12-10T07:00', 'America/Bogota'));
  });

  it('accepts seconds, a space separator and a date alone (local midnight)', () => {
    expect(iso('2026-12-10 13:00:30', 'Europe/Madrid')).toBe('2026-12-10T12:00:30.000Z');
    expect(iso('2026-12-10', 'Europe/Madrid')).toBe('2026-12-09T23:00:00.000Z');
  });
});

describe('a value with an offset is that instant, whatever the gym\'s zone', () => {
  it('keeps the instant as written', () => {
    expect(iso('2026-12-10T12:00:00.000Z', 'Europe/Madrid')).toBe('2026-12-10T12:00:00.000Z');
    expect(iso('2026-12-10T13:00:00+01:00', 'America/Bogota')).toBe('2026-12-10T12:00:00.000Z');
    expect(iso('2026-12-10T07:00:00-05:00', 'Europe/Madrid')).toBe('2026-12-10T12:00:00.000Z');
    expect(iso(new Date('2026-12-10T12:00:00Z'), 'Europe/Madrid')).toBe('2026-12-10T12:00:00.000Z');
  });
});

describe('daylight-saving transitions are explicit', () => {
  it('refuses a local time the clocks skip (Madrid, last Sunday of March)', () => {
    expect(iso('2027-03-28T02:30', 'Europe/Madrid')).toBe('nonexistent_local_time');
    // The times around the gap exist.
    expect(iso('2027-03-28T01:59', 'Europe/Madrid')).toBe('2027-03-28T00:59:00.000Z');
    expect(iso('2027-03-28T03:00', 'Europe/Madrid')).toBe('2027-03-28T01:00:00.000Z');
  });

  it('refuses a local time that happens twice (Madrid, last Sunday of October)', () => {
    expect(iso('2026-10-25T02:30', 'Europe/Madrid')).toBe('ambiguous_local_time');
    expect(iso('2026-10-25T01:59', 'Europe/Madrid')).toBe('2026-10-24T23:59:00.000Z');
    expect(iso('2026-10-25T03:00', 'Europe/Madrid')).toBe('2026-10-25T02:00:00.000Z');
  });

  it('an offset names either of the two instants deliberately', () => {
    expect(iso('2026-10-25T02:30:00+02:00', 'Europe/Madrid')).toBe('2026-10-25T00:30:00.000Z');
    expect(iso('2026-10-25T02:30:00+01:00', 'Europe/Madrid')).toBe('2026-10-25T01:30:00.000Z');
  });

  it('a zone with no transitions has neither', () => {
    expect(iso('2027-03-28T02:30', 'America/Bogota')).toBe('2027-03-28T07:30:00.000Z');
  });
});

describe('what is not a date and time is refused, never coerced', () => {
  it.each([['garbage'], ['2026-02-31T10:00'], ['2026-12-10T25:00'], [''], [null], [42], [new Date('nope')]])('%s', (value) => {
    expect(iso(value, 'Europe/Madrid')).toBe('invalid_datetime');
  });
});

describe('resolveEventTimes()', () => {
  it('resolves both fields and leaves an absent one undefined (an edit is partial)', () => {
    const both = resolveEventTimes({ starts_at: '2026-12-10T13:00', ends_at: '2026-12-10T14:00' }, 'Europe/Madrid');
    expect(both).toMatchObject({ ok: true });
    if (both.ok) {
      expect(both.startsAt?.toISOString()).toBe('2026-12-10T12:00:00.000Z');
      expect(both.endsAt?.toISOString()).toBe('2026-12-10T13:00:00.000Z');
      // The duration is the same instant arithmetic whatever the zone.
      expect(both.endsAt!.getTime() - both.startsAt!.getTime()).toBe(3_600_000);
    }
    const onlyEnd = resolveEventTimes({ ends_at: '2026-12-10T14:00' }, 'Europe/Madrid');
    expect(onlyEnd.ok && onlyEnd.startsAt).toBeUndefined();
  });

  it('names the field and the code of a refusal', () => {
    expect(resolveEventTimes({ starts_at: '2026-12-10T13:00', ends_at: '2027-03-28T02:30' }, 'Europe/Madrid'))
      .toMatchObject({ ok: false, field: 'ends_at', code: 'nonexistent_local_time' });
  });

  it('an all-day event stays a date: its values are kept as written, in no zone', () => {
    const allDay = resolveEventTimes({ starts_at: '2026-12-10T00:00:00', ends_at: '2026-12-10T23:59:59' }, 'Europe/Madrid', { allDay: true });
    expect(allDay.ok && allDay.startsAt?.toISOString()).toBe('2026-12-10T00:00:00.000Z');
    expect(allDay.ok && allDay.endsAt?.toISOString()).toBe('2026-12-10T23:59:59.000Z');
  });
});

// The routes that take an event time from a client all go through the rule; none parses an
// offset-less value with the host's own time zone any more.
describe('every create and edit of an event time uses the rule', () => {
  const router = readFileSync(join(__dirname, '..', 'api', 'calendar-events.ts'), 'utf8');

  it('the four handlers call resolveRequestEventTimes()', () => {
    expect(router.match(/await resolveRequestEventTimes\(gymId, req\.body/g)?.length).toBe(4);
  });

  it('no handler builds a Date from the request\'s raw value', () => {
    expect(router).not.toMatch(/new Date\((starts_at|ends_at)\)/);
    expect(router).not.toMatch(/new Date\(req\.body\.(starts_at|ends_at)\)/);
  });

  it('the rule itself never reads the host\'s zone', () => {
    const rule = readFileSync(join(__dirname, '..', 'domain', 'eventTime.ts'), 'utf8').replace(/\/\/.*$/gm, '');
    expect(rule).not.toMatch(/new Date\(\s*(value|text)\s*\)/);
    expect(rule).not.toContain('DateTime.local');
    expect(rule).not.toContain('process.env');
  });
});
