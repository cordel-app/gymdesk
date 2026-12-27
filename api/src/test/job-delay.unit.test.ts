// How late each system job ran, and which are late now, from its schedule and its starts.
import { describe, expect, it } from 'vitest';
import { delayMinutes, dueWindowStart, expectedStarts, isDue, jobTiming, overdueSince } from '../domain/jobDelay';
import { SYSTEM_JOBS } from '../domain/systemJobs';

const at = (s: string) => Date.parse(`${s.replace(' ', 'T')}:00Z`);
const timing = (schedule: string[], oncePerDay?: true) => jobTiming({ schedule, oncePerDay })!;
const due = (schedule: string[], starts: string[], oncePerDay?: true) =>
  expectedStarts(timing(schedule, oncePerDay), starts.map(at))
    .map((e) => (e === null ? null : new Date(e).toISOString().slice(0, 16).replace('T', ' ')));
const late = (schedule: string[], starts: string[], now: string, oncePerDay?: true) => {
  const since = overdueSince(timing(schedule, oncePerDay), starts.map(at), at(now));
  return since === null ? null : delayMinutes(since, at(now));
};

const TWICE = ['0 6 * * *', '0 10 * * *'];
const SUNDAY = ['0 23 * * 0'];
const QUARTER = ['*/15 * * * *'];

describe('when a run was due', () => {
  it('gives the runs of a day that day\'s times, in order', () => {
    expect(due(TWICE, ['2026-12-25 13:29', '2026-12-25 17:05', '2026-12-26 12:48', '2026-12-26 16:02'])).toEqual([
      '2026-12-25 06:00', '2026-12-25 10:00', '2026-12-26 06:00', '2026-12-26 10:00',
    ]);
    expect(delayMinutes(at('2026-12-26 06:00'), at('2026-12-26 12:48'))).toBe(408);
  });

  it('gives no time to an extra run, and keeps the next time for the run that takes it', () => {
    expect(due(TWICE, ['2026-12-26 06:01', '2026-12-26 08:00', '2026-12-26 10:20', '2026-12-26 11:00']))
      .toEqual(['2026-12-26 06:00', null, '2026-12-26 10:00', null]);
  });

  it('counts a run after midnight against the time it was late for', () => {
    // Sunday 20 December, 23:00.
    expect(due(SUNDAY, ['2026-12-21 01:41'])).toEqual(['2026-12-20 23:00']);
    expect(due(['13 1 * * *'], ['2026-12-26 00:30'])).toEqual(['2026-12-25 01:13']);
  });

  it('counts days with no run at all in the delay of the next one', () => {
    expect(due(['0 3 * * *'], ['2026-12-20 03:00', '2026-12-23 04:00'])).toEqual(['2026-12-20 03:00', '2026-12-21 03:00']);
  });

  it('is one interval after the previous run for a job that repeats', () => {
    expect(due(QUARTER, ['2026-12-26 02:56', '2026-12-26 09:03', '2026-12-26 09:18', '2026-12-26 09:20']))
      .toEqual([null, '2026-12-26 03:11', '2026-12-26 09:18', null]);
  });
});

describe('which jobs are overdue', () => {
  it('waits for the grace period', () => {
    expect(late(TWICE, ['2026-12-25 06:00', '2026-12-25 10:00'], '2026-12-26 06:05')).toBeNull();
    expect(late(TWICE, ['2026-12-25 06:00', '2026-12-25 10:00'], '2026-12-26 08:15')).toBe(135);
  });

  it('is on time once the run happened, however late, until its next time', () => {
    expect(late(TWICE, ['2026-12-26 08:20'], '2026-12-26 09:00')).toBeNull();
    expect(late(TWICE, ['2026-12-26 08:20'], '2026-12-26 11:00')).toBe(60);
    expect(late(TWICE, ['2026-12-26 08:20', '2026-12-26 11:00'], '2026-12-26 23:00')).toBeNull();
  });

  it('counts from the first run missed', () => {
    expect(late(QUARTER, ['2026-12-26 06:00'], '2026-12-26 09:15')).toBe(180);
    expect(late(SUNDAY, ['2026-12-13 23:10'], '2026-12-27 23:00')).toBe(7 * 24 * 60);
  });

  it('does not expect the second time of a job that runs once a day', () => {
    expect(late(TWICE, ['2026-12-26 06:10'], '2026-12-26 18:00', true)).toBeNull();
  });

  it('says nothing about a job that never ran', () => {
    expect(late(TWICE, [], '2026-12-26 18:00')).toBeNull();
  });
});

describe('when the API starts a job by itself', () => {
  const starts = (schedule: string[], ran: string[], now: string) => {
    const t = timing(schedule);
    return isDue(t, ran.map(at).filter((r) => r >= dueWindowStart(t, at(now))), at(now));
  };

  it('starts it at its time, once, and again at its next time', () => {
    const yesterday = ['2026-12-25 06:00', '2026-12-25 10:00'];
    expect(starts(TWICE, yesterday, '2026-12-26 05:59')).toBe(false);
    expect(starts(TWICE, yesterday, '2026-12-26 06:00')).toBe(true);
    expect(starts(TWICE, [...yesterday, '2026-12-26 06:00'], '2026-12-26 06:01')).toBe(false);
    expect(starts(TWICE, [...yesterday, '2026-12-26 06:00'], '2026-12-26 10:00')).toBe(true);
    expect(starts(TWICE, [...yesterday, '2026-12-26 06:00', '2026-12-26 10:00'], '2026-12-26 23:59')).toBe(false);
  });

  it('catches up when it was down at that time, and with a job that never ran', () => {
    expect(starts(SUNDAY, ['2026-12-13 23:00'], '2026-12-22 09:00')).toBe(true);
    expect(starts(SUNDAY, [], '2026-12-22 09:00')).toBe(true);
  });

  it('is not put off by an extra run before the time', () => {
    expect(starts(TWICE, ['2026-12-26 06:00', '2026-12-26 08:00'], '2026-12-26 10:00')).toBe(true);
    expect(starts(['0 3 * * *'], ['2026-12-26 02:30'], '2026-12-26 03:00')).toBe(true);
  });

  it('starts a repeating job one interval after its last run, whoever started it', () => {
    expect(starts(QUARTER, ['2026-12-26 09:00'], '2026-12-26 09:14')).toBe(false);
    expect(starts(QUARTER, ['2026-12-26 09:00'], '2026-12-26 09:15')).toBe(true);
    expect(starts(QUARTER, [], '2026-12-26 09:15')).toBe(true);
  });
});

it('reads the schedule of every registered job', () => {
  for (const j of SYSTEM_JOBS) expect(jobTiming(j), j.job).not.toBeNull();
  expect(jobTiming({ schedule: ['0 6 1 * *'] })).toBeNull();
  expect(jobTiming({ schedule: [] })).toBeNull();
});
