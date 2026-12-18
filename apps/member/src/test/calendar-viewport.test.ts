import { describe, expect, it } from 'vitest';
import { durationOf, fitSlotHeight, MIN_FIT_SLOT_PX, timeGridViewport, type GridDay } from '../lib/calendarViewport';

// #4608 stage 2 — the Day and Week grids open on the gym's business hours for
// the displayed day(s) with one hour of breathing room on each side, widened
// to take in any event outside those hours; derived from the issue, not the code.

const H = 3_600_000;
const MON = Date.UTC(2026, 11, 14); // a Monday, UTC-encoded wall time (the Admin grid; the Members App passes its local days the same way)

function day(offset: number): GridDay {
  return { weekday: (1 + offset) % 7, start: MON + offset * 24 * H, end: MON + (offset + 1) * 24 * H };
}
const week = [0, 1, 2, 3, 4, 5, 6].map(day);
const at = (offset: number, hours: number) => MON + offset * 24 * H + hours * H;

const weekly = [
  { weekday: 1, start_time: '07:00:00', end_time: '14:00:00' },
  { weekday: 1, start_time: '16:00:00', end_time: '21:00:00' },
  { weekday: 6, start_time: '09:00:00', end_time: '13:00:00' },
];

describe('timeGridViewport', () => {
  it('opens a Day view on the business hours plus one hour before opening and after closing', () => {
    expect(timeGridViewport(weekly, [day(0)], [])).toEqual({ startMinutes: 6 * 60, endMinutes: 22 * 60 });
  });

  it('uses that weekday\'s hours only', () => {
    expect(timeGridViewport(weekly, [day(5)], [])).toEqual({ startMinutes: 8 * 60, endMinutes: 14 * 60 });
  });

  it('expands for an event outside business hours, keeping the one-hour buffer', () => {
    const early = { start: at(0, 5.5), end: at(0, 6.5) };
    const late = { start: at(0, 21.5), end: at(0, 22.75) };
    expect(timeGridViewport(weekly, [day(0)], [early, late])).toEqual({ startMinutes: 4 * 60 + 30, endMinutes: 24 * 60 });
  });

  it('does not shrink for events inside the hours', () => {
    expect(timeGridViewport(weekly, [day(0)], [{ start: at(0, 10), end: at(0, 11) }])).toEqual({ startMinutes: 6 * 60, endMinutes: 22 * 60 });
  });

  it('covers every displayed day in Week view, events included', () => {
    const sundayEvening = { start: at(6, 22), end: at(6, 23) };
    expect(timeGridViewport(weekly, week, [sundayEvening])).toEqual({ startMinutes: 6 * 60, endMinutes: 24 * 60 });
  });

  it('ignores events on days not displayed', () => {
    expect(timeGridViewport(weekly, [day(0)], [{ start: at(1, 2), end: at(1, 3) }])).toEqual({ startMinutes: 6 * 60, endMinutes: 22 * 60 });
  });

  it('clips an overnight event to each day it crosses, without leaving the day', () => {
    const overnight = { start: at(0, 23), end: at(1, 1.5) };
    expect(timeGridViewport([], [day(0)], [overnight])).toEqual({ startMinutes: 22 * 60, endMinutes: 24 * 60 });
    expect(timeGridViewport([], [day(1)], [overnight])).toEqual({ startMinutes: 0, endMinutes: 2 * 60 + 30 });
  });

  it('reads a shift closing at midnight as the end of the day', () => {
    expect(timeGridViewport([{ weekday: 1, start_time: '08:00', end_time: '00:00' }], [day(0)], [])).toEqual({ startMinutes: 7 * 60, endMinutes: 24 * 60 });
  });

  it('fits events alone when no weekly schedule is configured', () => {
    expect(timeGridViewport([], [day(0)], [{ start: at(0, 10.25), end: at(0, 11) }])).toEqual({ startMinutes: 9 * 60, endMinutes: 12 * 60 });
  });

  it('has no window when there are neither hours nor events', () => {
    expect(timeGridViewport([], week, [])).toBeNull();
    expect(timeGridViewport(weekly, [day(1)], [])).toBeNull(); // a Tuesday with no shift
  });
});

describe('fitSlotHeight', () => {
  it('makes the window fill the scroller', () => {
    // 06:00–22:00 is 32 half-hour slots.
    expect(fitSlotHeight(640, { startMinutes: 360, endMinutes: 1320 })).toBe(20);
  });

  it('never goes below the legible minimum; the rest scrolls', () => {
    expect(fitSlotHeight(200, { startMinutes: 0, endMinutes: 1440 })).toBe(MIN_FIT_SLOT_PX);
  });
});

describe('durationOf', () => {
  it('writes a FullCalendar duration', () => {
    expect(durationOf(270)).toBe('04:30:00');
    expect(durationOf(0)).toBe('00:00:00');
  });
});
