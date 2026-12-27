/**
 * How late a system job ran, which jobs are late right now, and whether the API's own clock
 * (`api/job-timer.ts`) must start one. Pure: everything is derived
 * from the job's declared schedule (`SYSTEM_JOBS`) and the starts its history already keeps,
 * so nothing is stored.
 *
 * Two kinds of schedule, because lateness means something different in each:
 *   - every N minutes → a run is due N minutes after the previous one started, so a gap left
 *     by starts that never happened shows as the delay of the run that ended it.
 *   - fixed UTC times, daily or weekly → the runs of one cycle (a day or a week, counted from
 *     its first time) take that cycle's times in order. A run that starts before the next
 *     free time is an extra one, such as a manual start, and has no expected time.
 * The history does not say which ordinary runs were started by hand, so a manual start made
 * after a due time counts as that time's run.
 */
import type { SystemJob } from './systemJobs';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** 1970-01-01 was a Thursday. */
const EPOCH_WEEKDAY = 4;

/** A job is reported as overdue only once it is this late. */
export const OVERDUE_GRACE_MINUTES = 5;
/** A run this close to its interval is the scheduled one, not an extra. */
const INTERVAL_TOLERANCE_MS = MINUTE;

export type JobTiming =
  | { kind: 'interval'; everyMs: number }
  | { kind: 'cycle'; periodMs: number; offsetsMs: number[] };

/** The timing of a job; `null` when it has no schedule, or one this module does not read. */
export function jobTiming(job: Pick<SystemJob, 'schedule' | 'oncePerDay'>): JobTiming | null {
  const crons = job.schedule.map((c) => c.trim().split(/\s+/));
  if (crons.length === 0 || crons.some((f) => f.length !== 5)) return null;
  const every = crons.length === 1 && crons[0].slice(1).every((f) => f === '*')
    ? /^\*\/([1-9]\d*)$/.exec(crons[0][0]) : null;
  if (every) return { kind: 'interval', everyMs: Number(every[1]) * MINUTE };

  const weekly = crons[0][4] !== '*';
  const offsets: number[] = [];
  for (const [m, h, dayOfMonth, month, weekday] of crons) {
    if (!/^\d+$/.test(m) || !/^\d+$/.test(h) || dayOfMonth !== '*' || month !== '*') return null;
    if (weekly ? !/^[0-7]$/.test(weekday) : weekday !== '*') return null;
    const day = weekly ? (Number(weekday) - EPOCH_WEEKDAY + 7) % 7 : 0;
    offsets.push(day * DAY + (Number(h) * 60 + Number(m)) * MINUTE);
  }
  offsets.sort((a, b) => a - b);
  return {
    kind: 'cycle',
    periodMs: weekly ? 7 * DAY : DAY,
    offsetsMs: job.oncePerDay ? offsets.slice(0, 1) : offsets,
  };
}

type Cycle = Extract<JobTiming, { kind: 'cycle' }>;

function cycleStart(timing: Cycle, at: number): number {
  const first = timing.offsetsMs[0];
  return Math.floor((at - first) / timing.periodMs) * timing.periodMs + first;
}

const slotAt = (timing: Cycle, cycle: number, slot: number) =>
  cycle + timing.offsetsMs[slot] - timing.offsetsMs[0];

/** How far before a run its history must be read for `expectedStarts()` to place it. */
export function historyStart(timing: JobTiming, at: number): number {
  return timing.kind === 'interval' ? at - 8 * DAY : cycleStart(timing, at) - 14 * timing.periodMs;
}

/**
 * The time each run was due, for one job's starts in ascending order; `null` where it cannot
 * be told (an extra run, or the first one known of an interval job).
 */
export function expectedStarts(timing: JobTiming, starts: readonly number[]): Array<number | null> {
  if (timing.kind === 'interval') {
    return starts.map((at, i) => {
      if (i === 0) return null;
      const due = starts[i - 1] + timing.everyMs;
      return at >= due - INTERVAL_TOLERANCE_MS ? due : null;
    });
  }
  let cycle: number | null = null;
  let slot = 0;
  return starts.map((at) => {
    const own = cycleStart(timing, at);
    if (own !== cycle) {
      // Whole cycles with no run: this one has been due since the first of them.
      const due = cycle !== null && own - cycle > timing.periodMs ? cycle + timing.periodMs : own;
      cycle = own;
      slot = 1;
      return due;
    }
    if (slot >= timing.offsetsMs.length || slotAt(timing, own, slot) > at) return null;
    return slotAt(timing, own, slot++);
  });
}

/** Whole minutes late, never negative. */
export function delayMinutes(expected: number, actual: number): number {
  return Math.max(0, Math.floor((actual - expected) / MINUTE));
}

/**
 * The time a job should already have started and has not, or `null` when it is on time. A job
 * with no known run answers `null`: there is nothing to be late against.
 */
export function overdueSince(timing: JobTiming, starts: readonly number[], now: number): number | null {
  if (starts.length === 0) return null;
  const last = starts[starts.length - 1];
  let due: number | null;
  if (timing.kind === 'interval') {
    due = last + timing.everyMs;
  } else {
    const current = cycleStart(timing, now);
    const lastCycle = cycleStart(timing, last);
    if (lastCycle < current) {
      due = lastCycle + timing.periodMs;
    } else {
      const inCycle = starts.filter((s) => s >= current);
      const served = expectedStarts(timing, inCycle).filter((e) => e !== null).length;
      due = served < timing.offsetsMs.length ? slotAt(timing, current, served) : null;
    }
  }
  return due !== null && now - due > OVERDUE_GRACE_MINUTES * MINUTE ? due : null;
}

/** Half a tick early, so a clock that ticks every minute does not slip from 15 minutes to 16. */
const TIMER_LEAD_MS = MINUTE / 2;

/** How far back the starts matter to decide whether a job is due. */
export function dueWindowStart(timing: JobTiming, now: number): number {
  return timing.kind === 'interval' ? now - timing.everyMs + TIMER_LEAD_MS + 1000 : cycleStart(timing, now);
}

/**
 * Whether a job must start now, from its starts since `dueWindowStart()`. A time already past
 * is due until some run takes it, so an API that was down catches up; a cycle that ended without
 * a run is not made up for, because the current one does the same work.
 */
export function isDue(timing: JobTiming, startsInWindow: readonly number[], now: number): boolean {
  if (timing.kind === 'interval') return startsInWindow.length === 0;
  const served = expectedStarts(timing, startsInWindow).filter((e) => e !== null).length;
  return served < timing.offsetsMs.length && slotAt(timing, cycleStart(timing, now), served) <= now;
}
