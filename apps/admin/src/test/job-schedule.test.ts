// #3652 — the Jobs tab's Schedule column reads the API's UTC crons, never a run's time.
import { describe, expect, it } from 'vitest';
import { joinScheduleTimes, scheduleLabel, schedulePhrases } from '@/lib/jobRuns';

const t = (k: string, v?: any) => {
  const m: Record<string, string> = {
    schedule_manual_only: 'Manual only',
    schedule_daily_at: 'Daily at {times} UTC',
    schedule_every_minutes: 'Every {minutes} minutes',
    schedule_cron: 'Cron {expression} (UTC)',
    schedule_and: 'and',
    schedule_weekly_at: 'Every {day} at {times} UTC',
    schedule_day_0: 'Sunday',
    schedule_day_1: 'Monday',
  };
  return (m[k] ?? k).replace(/\{(\w+)\}/g, (_, n) => String(v?.[n]));
};

describe('job schedule (#3652)', () => {
  it('reads a job with no cron as manual only', () => {
    expect(scheduleLabel([], t)).toBe('Manual only');
    expect(scheduleLabel(undefined, t)).toBe('Manual only');
  });

  it('lists every daily time in order, with the time zone', () => {
    expect(scheduleLabel(['0 3 * * *'], t)).toBe('Daily at 03:00 UTC');
    expect(scheduleLabel(['0 10 * * *', '0 6 * * *'], t)).toBe('Daily at 06:00 and 10:00 UTC');
    expect(scheduleLabel(['23 5 * * *'], t)).toBe('Daily at 05:23 UTC');
  });

  it('reads a minute interval', () => {
    expect(scheduleLabel(['*/15 * * * *'], t)).toBe('Every 15 minutes');
  });

  // #4569: Alerts Retention and Calendar event cleanup run weekly.
  it('reads a weekly cron as its day and time', () => {
    expect(scheduleLabel(['0 22 * * 0'], t)).toBe('Every Sunday at 22:00 UTC');
    expect(scheduleLabel(['0 23 * * 7'], t)).toBe('Every Sunday at 23:00 UTC');
    expect(scheduleLabel(['30 8 * * 1', '0 6 * * 1'], t)).toBe('Every Monday at 06:00 and 08:30 UTC');
  });

  it('shows any other expression as it is configured', () => {
    expect(schedulePhrases(['0 8 1 * *'])).toEqual([{ key: 'schedule_cron', expression: '0 8 1 * *' }]);
    expect(scheduleLabel(['0 8 * * 1-5'], t)).toBe('Cron 0 8 * * 1-5 (UTC)');
  });

  it('joins three times with commas and the locale word', () => {
    expect(joinScheduleTimes(['03:00', '06:00', '10:00'], 'y')).toBe('03:00, 06:00 y 10:00');
  });
});
