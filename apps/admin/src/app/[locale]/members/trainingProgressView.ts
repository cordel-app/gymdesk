/**
 * #3575 — what the Training Plan **Progress** sub-tab draws, decided from
 * `GET /members/:id/training-progress` and nothing else. Pure: no React, no `t()`.
 * It is #3574's Nutrition shaping over workouts instead of meals: every
 * percentage is the API's, and the trend, its axis and its value range are the
 * very helpers the Nutrition dashboard uses.
 */
import type { ChartBar } from '@gymdesk/charts';
import { complianceBars, type ComplianceDashboard, type ComplianceItem } from './nutritionProgressView';

export interface TrainingComplianceDashboard extends ComplianceDashboard {
  workouts: ComplianceItem[];
  workouts_from: string;
}

/** A workout series' id prefix, so a workout line is never mistaken for the average. */
export const WORKOUT_SERIES_PREFIX = 'workout';

export function workoutBars(d: TrainingComplianceDashboard, number: (n: number) => string): ChartBar[] {
  return complianceBars(d.workouts, number);
}
