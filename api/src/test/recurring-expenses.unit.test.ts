// Unit tests for the schedule of domain/recurringExpenses.ts (#4833 stage 4): which dates a
// recurring expense falls on. The API around it is covered by recurring-expenses.test.ts.
import { describe, expect, it } from 'vitest';
import {
  addDays, isOccurrence, occurrenceAfter, occurrenceAt, occurrenceFrom,
  type RecurringExpenseFrequency, type RecurringSchedule,
} from '../domain/recurringExpenses';

const schedule = (start_date: string, frequency: RecurringExpenseFrequency, interval_count = 1): RecurringSchedule =>
  ({ start_date, frequency, interval_count });

/** The start date and the ones that follow it, each worked out from the one before, as generating does. */
function chain(s: RecurringSchedule, length: number): string[] {
  const dates = [s.start_date];
  while (dates.length < length) dates.push(occurrenceAfter(s, dates[dates.length - 1]));
  return dates;
}

describe('the dates of a schedule', () => {
  it.each<[string, RecurringSchedule, string[]]>([
    ['every week, across a month', schedule('2026-01-26', 'weekly'), ['2026-01-26', '2026-02-02', '2026-02-09']],
    ['every 2 weeks, across a year', schedule('2026-12-21', 'weekly', 2), ['2026-12-21', '2027-01-04', '2027-01-18']],
    ['every month from the 31st', schedule('2026-01-31', 'monthly'), ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31']],
    ['every month from the 30th, in a leap year', schedule('2028-01-30', 'monthly'), ['2028-01-30', '2028-02-29', '2028-03-30']],
    ['every 3 months from the 30th', schedule('2026-11-30', 'monthly', 3), ['2026-11-30', '2027-02-28', '2027-05-30', '2027-08-30']],
    ['every year from 29 February', schedule('2024-02-29', 'yearly'), ['2024-02-29', '2025-02-28', '2026-02-28', '2027-02-28', '2028-02-29']],
    ['every 4 years, over the leap day 2100 does not have', schedule('2096-02-29', 'yearly', 4), ['2096-02-29', '2100-02-28', '2104-02-29']],
    ['the largest interval', schedule('2026-05-10', 'yearly', 99), ['2026-05-10', '2125-05-10']],
  ])('%s', (_case, s, expected) => {
    expect(chain(s, expected.length)).toEqual(expected);
    expect(expected.map((_, n) => occurrenceAt(s, n))).toEqual(expected);
  });
});

describe('occurrenceFrom', () => {
  it.each([
    ['before the start', '2025-06-01', '2026-01-31'],
    ['on an occurrence', '2026-02-28', '2026-02-28'],
    ['the day after one', '2026-03-01', '2026-03-31'],
    ['between two', '2026-04-15', '2026-04-30'],
  ])('is the first one on the date or after it: %s', (_case, date, expected) => {
    expect(occurrenceFrom(schedule('2026-01-31', 'monthly'), date)).toBe(expected);
  });

  it.each([
    schedule('2026-01-31', 'weekly', 5), schedule('2026-08-31', 'monthly', 7), schedule('2024-02-29', 'yearly', 3),
  ])('skips no occurrence, whatever day it is asked from ($frequency, every $interval_count)', (s) => {
    const dates = Array.from({ length: 100 }, (_, n) => occurrenceAt(s, n));
    for (let date = s.start_date; date < addDays(s.start_date, 2500); date = addDays(date, 1)) {
      expect(occurrenceFrom(s, date), date).toBe(dates.find((d) => d >= date));
    }
  });
});

it.each([
  ['2026-02-28', true], // the last day stands for the 31st
  ['2026-03-31', true],
  ['2026-03-28', false],
  ['2026-03-30', false],
  ['2025-12-31', false], // before the start
])('isOccurrence: %s in a schedule from 2026-01-31 every month is %s', (date, expected) => {
  expect(isOccurrence(schedule('2026-01-31', 'monthly'), date)).toBe(expected);
});

it.each([
  ['2026-01-31', 0, '2026-01-31'],
  ['2026-01-31', 30, '2026-03-02'],
  ['2027-12-31', 60, '2028-02-29'],
])('addDays: %s plus %i days is %s', (date, days, expected) => {
  expect(addDays(date, days)).toBe(expected);
});
