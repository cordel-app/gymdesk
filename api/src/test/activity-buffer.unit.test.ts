// #4152: an Activity's Buffer Time and the Total Reserved Time derived from it.
import { describe, expect, it } from 'vitest';
import {
  MAX_BUFFER_MINUTES, parseBufferMinutesInput, reservedEnd, reservedEndSql, toBufferMinutes, totalReservedMinutes,
} from '../domain/activityBuffer';
import { computeSlotSegments, rulesOverlap, type RuleWindowConfig } from '../domain/scheduleEngine';

describe('parseBufferMinutesInput', () => {
  it('keeps the stored value when the field is absent', () => {
    expect(parseBufferMinutesInput({})).toEqual({ value: undefined });
    expect(parseBufferMinutesInput({ buffer_minutes: undefined })).toEqual({ value: undefined });
  });

  it('accepts a non-negative whole number, as a number or a numeric string', () => {
    expect(parseBufferMinutesInput({ buffer_minutes: 0 })).toEqual({ value: 0 });
    expect(parseBufferMinutesInput({ buffer_minutes: 10 })).toEqual({ value: 10 });
    expect(parseBufferMinutesInput({ buffer_minutes: '15' })).toEqual({ value: 15 });
    expect(parseBufferMinutesInput({ buffer_minutes: MAX_BUFFER_MINUTES })).toEqual({ value: MAX_BUFFER_MINUTES });
  });

  it.each([-1, 2.5, '', ' ', 'ten', null, true, MAX_BUFFER_MINUTES + 1, '-5', '1.5'])(
    'refuses %p rather than coercing it', (v) => {
      expect(parseBufferMinutesInput({ buffer_minutes: v })).toHaveProperty('error');
    },
  );
});

describe('Total Reserved Time', () => {
  it('is Duration + Buffer Time', () => {
    expect(totalReservedMinutes(50, 10)).toBe(60);
    expect(totalReservedMinutes(45, 0)).toBe(45);
    expect(totalReservedMinutes(45, null)).toBe(45);
  });

  it('is not computable without a Duration', () => {
    expect(totalReservedMinutes(null, 10)).toBeNull();
    expect(totalReservedMinutes(0, 10)).toBeNull();
  });

  it('reads a missing or junk stored buffer as 0', () => {
    expect(toBufferMinutes(null)).toBe(0);
    expect(toBufferMinutes(-3)).toBe(0);
    expect(toBufferMinutes('7')).toBe(7);
  });

  it('reserves the buffer after the end, never before', () => {
    const end = new Date('2026-12-10T10:50:00Z');
    expect(reservedEnd(end, 10).toISOString()).toBe('2026-12-10T11:00:00.000Z');
    expect(reservedEnd(end, 0).toISOString()).toBe(end.toISOString());
    expect(reservedEndSql('ce', 'at')).toBe('DATE_ADD(ce.ends_at, INTERVAL COALESCE(at.buffer_minutes, 0) MINUTE)');
  });
});

describe('computeSlotSegments with a Buffer Time', () => {
  it('starts consecutive 50-minute classes on the hour with a 10-minute buffer', () => {
    expect(computeSlotSegments('10:00', '13:00', 50, 10)).toEqual([
      { start: '10:00', end: '10:50' },
      { start: '11:00', end: '11:50' },
      { start: '12:00', end: '12:50' },
    ]);
  });

  it('starts them every 50 minutes without one (the pre-#4152 behaviour)', () => {
    expect(computeSlotSegments('10:00', '13:00', 50)).toEqual([
      { start: '10:00', end: '10:50' },
      { start: '10:50', end: '11:40' },
      { start: '11:40', end: '12:30' },
    ]);
    expect(computeSlotSegments('10:00', '13:00', 50, 0)).toEqual(computeSlotSegments('10:00', '13:00', 50));
  });

  it('generates a slot only when its whole reserved interval fits the window', () => {
    // 12:00 + 50 + 10 = 13:00 > 12:50: the third class would reserve past the window.
    expect(computeSlotSegments('10:00', '12:50', 50, 10)).toEqual([
      { start: '10:00', end: '10:50' },
      { start: '11:00', end: '11:50' },
    ]);
  });
});

describe('rulesOverlap with a Buffer Time', () => {
  const oneOff = (start: string, end: string, buffer = 0): RuleWindowConfig => ({
    type: 'one_off', start_date: '2026-12-14', end_date: null, weekday: null, weekdays: null, ordinal: null,
    start_time: start, end_time: end, buffer_minutes: buffer,
  });

  it('counts the buffer after a one-off occurrence as reserved', () => {
    expect(rulesOverlap(oneOff('10:00', '10:50'), oneOff('10:50', '11:40'))).toBe(false);
    expect(rulesOverlap(oneOff('10:00', '10:50', 10), oneOff('10:50', '11:40'))).toBe(true);
    expect(rulesOverlap(oneOff('10:00', '10:50', 10), oneOff('11:00', '11:50'))).toBe(false);
  });
});
