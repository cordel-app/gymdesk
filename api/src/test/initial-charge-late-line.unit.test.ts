import { describe, it, expect } from 'vitest';
import { firstCycleEvents, initialPeriodEnd } from '../api/product-set-checkout';

const ev = (date: string, scheduleKey: string | null) => ({ date, scheduleKey });

describe('firstCycleEvents (#3046)', () => {
  it('keeps events on the start date', () => {
    expect(firstCycleEvents([ev('2026-11-10', 'plan')], '2026-11-10', '2026-11-19')).toHaveLength(1);
  });
  it('includes a yearly line added after the Draft was created (due today)', () => {
    const r = firstCycleEvents([ev('2026-11-19', 'year'), ev('2027-11-19', 'year')], '2026-11-10', '2026-11-19');
    expect(r.map((e) => e.date)).toEqual(['2026-11-19']);
  });
  it('does not include a future event', () => {
    expect(firstCycleEvents([ev('2026-12-01', 'month')], '2026-11-10', '2026-11-19')).toEqual([]);
  });
});

describe('firstCycleEvents on a back-dated start (#3762)', () => {
  it('includes every period of the schedule that elapsed before today', () => {
    const r = firstCycleEvents(
      [ev('2026-10-15', 'plan'), ev('2026-11-01', 'plan'), ev('2026-12-01', 'plan'), ev('2027-01-01', 'plan')],
      '2026-10-15', '2026-12-02');
    expect(r.map((e) => e.date)).toEqual(['2026-10-15', '2026-11-01', '2026-12-01']);
  });
  it('leaves a period starting today to the regular obligations', () => {
    const r = firstCycleEvents(
      [ev('2026-10-15', 'plan'), ev('2026-11-01', 'plan'), ev('2026-12-01', 'plan')], '2026-10-15', '2026-12-01');
    expect(r.map((e) => e.date)).toEqual(['2026-10-15', '2026-11-01']);
  });
});

describe('initialPeriodEnd (#3762)', () => {
  const plan = (date: string, periodEnd: string | null = null) => ({ date, scheduleKey: 'plan', periodEnd, lines: [] });
  it('runs to the day before the next plan date after the last period paid', () => {
    const start = plan('2026-10-15');
    const covered = [start, plan('2026-11-01'), plan('2026-12-01')];
    expect(initialPeriodEnd(start, covered, [...covered, plan('2027-01-01')])).toBe('2026-12-31');
  });
  it('keeps the first period’s own end when only the start is paid', () => {
    const start = plan('2026-11-01', '2026-11-30');
    expect(initialPeriodEnd(start, [start], [start, plan('2026-12-01')])).toBe('2026-11-30');
  });
});
