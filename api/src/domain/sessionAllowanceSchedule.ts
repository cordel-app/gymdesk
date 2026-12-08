/**
 * #4132 — which Product Set schedule a plan's Session Benefit line bills on.
 *
 * The engine projects a renewing Session Benefit (#918) as a stream of charges summarised onto
 * billing dates: the plan's own dates (`buildSessionAllowanceStream()`), or the gym's 28-day grid
 * for an aligned 4-weekly allowance (#3687). Those charges are obligations of a schedule like any
 * other recurring line, so the Product Set planner must file them under one: otherwise every
 * projected renewal is an unscheduled one-off, outside the billing window, and Billing Window
 * Maintenance persists dozens of them at once.
 *
 * This module is the one place that decides it (pure):
 * - a `once` (or unset) allowance is a one-off charge and has no schedule (`null`);
 * - a renewing allowance on the plan's dates takes the plan's schedule;
 * - a 4-week-grid allowance takes the plan's schedule when the plan bills every 4 weeks (its
 *   schedule is anchored on the same grid), else a 4-week schedule of the owner that bills on the
 *   grid, else none (`null`, the pre-#4132 behaviour) until one is allocated
 *   (`allocateItemSchedules()` opens it for a new plan).
 */
import { alignsToFourWeekGrid, isRenewingSessionFrequency, SessionBenefitFrequency } from './sessionBenefitFrequency';
import { isOnCalendarGrid } from './calendarSchedule';

export const FOUR_WEEK_GRID_CADENCE = { interval: 4, unit: 'week' } as const;

export interface SessionScheduleCandidate {
  key: string;
  anchorDate: string;
  cadence: { interval: number; unit: string };
}

/** A cadence of exactly 4 weeks (`4 week`, or its `28 day` spelling). */
export function isFourWeekCadence(interval: number | string | null | undefined, unit: string | null | undefined): boolean {
  const n = Number(interval);
  return (unit === 'week' && n === 4) || (unit === 'day' && n === 28);
}

/** The owner's schedule that bills on the 4-week grid, if any (the lowest key first, deterministic). */
export function fourWeekGridScheduleKey(schedules: readonly SessionScheduleCandidate[]): string | null {
  const grid = schedules
    .filter((s) => isFourWeekCadence(s.cadence.interval, s.cadence.unit)
      && isOnCalendarGrid(FOUR_WEEK_GRID_CADENCE, s.anchorDate))
    .map((s) => s.key)
    .sort();
  return grid[0] ?? null;
}

export function sessionLineScheduleKey(input: {
  /** The Session Benefit's renewal Frequency. */
  frequency: SessionBenefitFrequency | null;
  /** The plan's start date (decides whether a 4-weekly allowance follows the grid). */
  planStartsAt: string;
  /** The plan's billing cadence; `null` when it has none (no schedule to bill on). */
  planCadence: { interval: number; unit: string } | null;
  /** The schedule the plan's own charges are filed under. */
  planScheduleKey: string;
  /** Every schedule of the owner, for the 4-week grid case. */
  schedules: readonly SessionScheduleCandidate[];
}): string | null {
  if (!isRenewingSessionFrequency(input.frequency)) return null;
  if (alignsToFourWeekGrid(input.planStartsAt, input.frequency)) {
    if (input.planCadence && isFourWeekCadence(input.planCadence.interval, input.planCadence.unit)) {
      return input.planScheduleKey;
    }
    return fourWeekGridScheduleKey(input.schedules);
  }
  return input.planCadence ? input.planScheduleKey : null;
}
