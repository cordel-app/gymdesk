import { describe, it, expect } from 'vitest';
import { activeMembersOn, isActiveOn, membershipTrendMonths } from '../domain/membershipTrends';
import { memberLeaveDate } from '../domain/memberLeaveDate';
import { recentDaysWindow } from '../domain/homeDashboard';

describe('#4281 — a member is active on a day', () => {
  it('from the day they registered until their leave date, both inclusive', () => {
    const span = { registered_on: '2026-03-10', leave_date: '2026-05-31' };
    expect(isActiveOn(span, '2026-03-09')).toBe(false);
    expect(isActiveOn(span, '2026-03-10')).toBe(true);
    expect(isActiveOn(span, '2026-05-31')).toBe(true);
    expect(isActiveOn(span, '2026-06-01')).toBe(false);
  });

  it('for ever when they never left', () => {
    expect(isActiveOn({ registered_on: '2025-01-01', leave_date: null }, '2030-01-01')).toBe(true);
  });

  it('counts the members active on that day', () => {
    const spans = [
      { registered_on: '2026-01-05', leave_date: null },
      { registered_on: '2026-01-20', leave_date: '2026-02-10' },
      { registered_on: '2026-02-15', leave_date: null },
    ];
    expect(activeMembersOn(spans, '2026-01-31')).toBe(2);
    expect(activeMembersOn(spans, '2026-02-11')).toBe(1);
    expect(activeMembersOn(spans, '2026-02-28')).toBe(2);
  });
});

describe('#4281 — the leave date', () => {
  it('is the earlier of the plan leave date and the deletion day', () => {
    expect(memberLeaveDate(null, null)).toBeNull();
    expect(memberLeaveDate('2026-04-30', null)).toBe('2026-04-30');
    expect(memberLeaveDate(null, '2026-04-02')).toBe('2026-04-02');
    expect(memberLeaveDate('2026-04-30', '2026-04-02')).toBe('2026-04-02');
    expect(memberLeaveDate('2026-03-31', '2026-04-02')).toBe('2026-03-31');
  });
});

describe('#4281 — the monthly trend', () => {
  const spans = [
    { registered_on: '2026-10-03', leave_date: null },
    { registered_on: '2026-11-12', leave_date: '2026-11-30' },
    { registered_on: '2026-12-01', leave_date: '2026-12-31' }, // cancels at the end of the current month
    { registered_on: '2026-12-02', leave_date: '2026-12-05' },
  ];
  const months = membershipTrendMonths(spans, '2026-12-11', 3);

  it('lists the months ending with the current one, oldest first', () => {
    expect(months.map((m) => m.month)).toEqual(['2026-10', '2026-11', '2026-12']);
  });

  it('counts registrations and only departures that have happened', () => {
    expect(months.map((m) => m.registrations)).toEqual([1, 1, 2]);
    // December's 2026-12-31 has not happened yet; 2026-12-05 has.
    expect(months.map((m) => m.departures)).toEqual([0, 1, 1]);
  });

  it('takes the active count on the month\'s last day, and on today for the current month', () => {
    expect(months.map((m) => m.active_on)).toEqual(['2026-10-31', '2026-11-30', '2026-12-11']);
    expect(months.map((m) => m.active_members)).toEqual([1, 2, 2]);
  });
});

describe('#4281 — the latest 30 days window', () => {
  it('spans 30 gym-local days ending with today', () => {
    expect(recentDaysWindow('2026-12-11', 'Europe/Madrid', 30)).toEqual({
      from: '2026-11-11 23:00:00',
      to: '2026-12-11 23:00:00',
    });
  });
});
