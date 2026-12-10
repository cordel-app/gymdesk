/**
 * #4219 — what Organization → General → Dashboard draws. Pure: every figure is
 * the API's (`GET /organization/dashboard/summary`,
 * `api/src/domain/organizationDashboard.ts`); this module only turns them into
 * donut slices and labels in the gym's number format. No `t()`, no counting.
 */

import type { ChartSlice } from '@gymdesk/charts';
import { type GymFormatSettings, formatGymNumber } from '@/lib/gymFormat';

export interface ActivityEvents {
  activity_type_id: number | null;
  /** `null` for a custom event with no Activity. */
  name: string | null;
  events: number;
  attendees: number;
  avg_attendees: number | null;
}

export interface CenterSummary {
  id: number;
  name: string;
  members: number;
  staff: number;
  events: number;
  attendees: number;
  avg_attendees: number | null;
  activities: ActivityEvents[];
}

export interface OrganizationSummary {
  time_zone: string;
  window: { days: number; from: string; to: string };
  families: number;
  centers: CenterSummary[];
}

/** An average for display: `—` when nothing was held, never 0. */
export function averageLabel(avg: number | null, s: GymFormatSettings): string {
  return avg == null ? '—' : formatGymNumber(avg, s, 1);
}

/** Whether any center held an event in the window. */
export function hasEvents(centers: readonly CenterSummary[]): boolean {
  return centers.some((c) => c.events > 0);
}

/** One slice per center that held events; `valueLabel` is the tooltip's line. */
export function centerEventSlices(
  centers: readonly CenterSummary[],
  s: GymFormatSettings,
  valueLabel: (events: string, average: string) => string,
): ChartSlice[] {
  return centers.filter((c) => c.events > 0).map((c) => ({
    id: `center-${c.id}`,
    name: c.name,
    value: c.events,
    valueLabel: valueLabel(formatGymNumber(c.events, s, 0), averageLabel(c.avg_attendees, s)),
  }));
}

/** One slice per Activity the center held; `otherName` names custom events with no Activity. */
export function activityEventSlices(
  center: CenterSummary,
  s: GymFormatSettings,
  otherName: string,
  valueLabel: (events: string, average: string) => string,
): ChartSlice[] {
  return center.activities.filter((a) => a.events > 0).map((a) => ({
    id: `activity-${a.activity_type_id ?? 'other'}`,
    name: a.name ?? otherName,
    value: a.events,
    valueLabel: valueLabel(formatGymNumber(a.events, s, 0), averageLabel(a.avg_attendees, s)),
  }));
}

/** The selected center: the one chosen when it still exists, else the first. */
export function selectedCenter(centers: readonly CenterSummary[], id: number | null): CenterSummary | null {
  return centers.find((c) => c.id === id) ?? centers[0] ?? null;
}
