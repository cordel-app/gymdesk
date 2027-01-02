// #4914 — what My Progress shows of one exercise's analysis, with no JSX. Every figure, which
// views exist and what counts as a record are the API's (`api/src/domain/exerciseAnalysis.ts`);
// this module only picks the points to draw and writes their labels.
import type { ChartPoint } from '@gymdesk/charts';
import { DEFAULT_GYM_FORMAT, formatGymDateOnly, formatGymDayMonth, formatGymNumber, type GymFormatSettings } from './gymFormat';

export type ProgressView = 'weight' | 'reps' | 'volume' | 'duration';
export interface SessionPoint { logged_date: string; value: number; incomplete?: boolean }
export interface RepsAtWeight { weight: number | null; points: SessionPoint[] }
export type RepsRecord = SessionPoint & { weight: number | null };

export interface ExerciseAnalysis {
  views: ProgressView[];
  weight: SessionPoint[];
  reps_by_weight: RepsAtWeight[];
  volume: SessionPoint[];
  duration: SessionPoint[];
  sets_without_volume: number;
  records: {
    max_weight: SessionPoint | null;
    reps_by_weight: RepsRecord[];
    max_session_volume: SessionPoint | null;
  };
}

export const VIEW_UNIT_KEYS: Record<ProgressView, string> = {
  weight: 'progress.unit_kg', reps: 'progress.unit_reps', volume: 'progress.unit_kg', duration: 'progress.unit_seconds',
};

/** The weight the Reps view opens on: the one with most sessions, the heaviest of a tie. */
export function defaultWeightIndex(groups: RepsAtWeight[]): number {
  return groups.reduce((best, g, i) => (g.points.length > groups[best].points.length ? i : best), 0);
}

/** A view's sessions, oldest first; the Reps view's are those at one weight only. */
export function viewPoints(analysis: ExerciseAnalysis, view: ProgressView, weightIndex: number): SessionPoint[] {
  return view === 'reps' ? analysis.reps_by_weight[weightIndex]?.points ?? [] : analysis[view];
}

export function valueText(value: number, unit: string, gym: GymFormatSettings = DEFAULT_GYM_FORMAT): string {
  return `${formatGymNumber(value, gym)} ${unit}`;
}

/** A calendar date's place on the time axis: the browser's midnight, where the axis puts its day ticks. */
function dayStart(date: string, offset = 0): number {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d + offset).getTime();
}

export function axisDay(ms: number, gym: GymFormatSettings = DEFAULT_GYM_FORMAT): string {
  const d = new Date(ms);
  const two = (n: number) => String(n).padStart(2, '0');
  return formatGymDayMonth(`${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`, gym);
}

/** One chart point per session, its tooltip naming the full date and the value. */
export function sessionChartPoints(
  points: SessionPoint[], unit: string, incompleteNote: string, gym: GymFormatSettings = DEFAULT_GYM_FORMAT,
): ChartPoint[] {
  return points.map((p) => ({
    x: dayStart(p.logged_date),
    y: p.value,
    label: formatGymDateOnly(p.logged_date, gym),
    valueLabel: valueText(p.value, unit, gym),
    ...(p.incomplete ? { detailLines: [incompleteNote] } : {}),
  }));
}

/** A day of room on each side, so a single session has an axis and no point sits on the edge. */
export function sessionRange(points: SessionPoint[]): { min: number; max: number } | null {
  if (points.length === 0) return null;
  return { min: dayStart(points[0].logged_date, -1), max: dayStart(points[points.length - 1].logged_date, 1) };
}
