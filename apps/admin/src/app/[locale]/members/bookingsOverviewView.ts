/**
 * #4217 stage 2 — what the Member card's Bookings tab overview draws. Pure: the
 * weekly totals and the Top 10 ranking are the API's
 * (`GET /members/:id/bookings/analytics`, `domain/memberBookingAnalytics.ts`);
 * this module only labels them in the gym's formats and finds the Today week.
 * No `t()`, no counting.
 */

import type { ChartBar, ChartBarLine, ChartSlice } from '@gymdesk/charts';
import { type GymFormatSettings, formatGymDateOnly, formatGymNumber } from '@/lib/gymFormat';

export interface WeeklyBookingPoint {
  week_start: string;
  booked: number;
  attended: number;
}

export interface TopActivity {
  activity_type_id: number;
  name: string;
  attended: number;
  /** Share of the Top 10's combined attendance, 0..100. */
  share: number;
}

export interface MemberBookingAnalytics {
  today: string;
  time_zone: string;
  first_day_of_week: number;
  weeks: WeeklyBookingPoint[];
  top_activities: TopActivity[];
  top_activities_total: number;
}

/** The week label on the axis: the week's first day in the gym's date format. */
export function weekLabel(weekStart: string, s: GymFormatSettings): string {
  return formatGymDateOnly(weekStart, s);
}

/** The index of the week containing `today` (weeks are ascending and contiguous), else -1. */
export function todayWeekIndex(weeks: WeeklyBookingPoint[], today: string): number {
  let at = -1;
  weeks.forEach((w, i) => { if (w.week_start <= today) at = i; });
  if (at === weeks.length - 1 && weeks.length > 0) {
    // Past the last week's seven days is outside the chart.
    const last = new Date(`${weeks[at].week_start}T00:00:00Z`);
    last.setUTCDate(last.getUTCDate() + 7);
    if (today >= last.toISOString().slice(0, 10)) return -1;
  }
  return at;
}

/** Whether there is anything to draw: a week with a booking. */
export function hasWeeklyBookings(weeks: WeeklyBookingPoint[]): boolean {
  return weeks.some((w) => w.booked > 0);
}

/** One bar per week: the booked total (Pre-booked included, the API's). */
export function weeklyBookedBars(weeks: WeeklyBookingPoint[], s: GymFormatSettings): ChartBar[] {
  return weeks.map((w) => {
    const category = weekLabel(w.week_start, s);
    return { category, value: w.booked, valueLabel: formatGymNumber(w.booked, s), label: category };
  });
}

/** The attended line over the bars; a week with bookings and nobody present reads 0. */
export function weeklyAttendedLine(weeks: WeeklyBookingPoint[], s: GymFormatSettings, name: string): ChartBarLine {
  return {
    id: 'attended',
    name,
    colorIndex: 2,
    points: weeks.map((w) => ({
      value: w.attended,
      valueLabel: formatGymNumber(w.attended, s),
      label: weekLabel(w.week_start, s),
    })),
  };
}

/** A share as the gym writes numbers, one decimal at most: `33,3 %`. */
export function shareLabel(share: number, s: GymFormatSettings): string {
  return `${formatGymNumber(share, s, 1)} %`;
}

/** The donut's slices: the same Top 10 the cards list, each its share of the ten. */
export function topActivitySlices(activities: TopActivity[], s: GymFormatSettings): ChartSlice[] {
  return activities.map((a) => ({
    id: String(a.activity_type_id),
    name: a.name,
    value: a.attended,
    valueLabel: `${formatGymNumber(a.attended, s)} (${shareLabel(a.share, s)})`,
  }));
}
