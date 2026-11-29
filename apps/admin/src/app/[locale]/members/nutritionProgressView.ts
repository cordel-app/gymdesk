/**
 * #3574 — what the Nutrition **Progress** sub-tab draws, decided from
 * `GET /members/:id/nutrition-progress` and nothing else. Pure: no React, no `t()`.
 * Every percentage is the API's; this module only shapes it for the charts.
 */
import type { ChartSeries, ChartBar } from '@gymdesk/charts';

export interface ComplianceValue { completed: number; total: number; percent: number | null }
export interface ComplianceDay { date: string; percent: number | null; future: boolean }
export interface ComplianceBucket { month: string; week: number; from: string; to: string }
export interface NutritionComplianceDashboard {
  today: string;
  current_week_days: ComplianceDay[];
  previous_week_days: ComplianceDay[];
  week: ComplianceValue;
  month: ComplianceValue;
  meals: { key: string; name: string; value: ComplianceValue }[];
  meals_from: string;
  trend: {
    buckets: ComplianceBucket[];
    series: { key: string; name: string; values: (number | null)[] }[];
    average: (number | null)[];
  };
}

/** The average's own series id, so it is never mistaken for a meal's. */
export const AVERAGE_SERIES_ID = 'average';

/** `87 %`, or `—` when nothing was scheduled. */
export function percentText(value: number | null, number: (n: number) => string): string {
  return value === null ? '—' : `${number(value)} %`;
}

export function mealBars(d: NutritionComplianceDashboard, number: (n: number) => string): ChartBar[] {
  return d.meals.map((m) => ({ category: m.name, value: m.value.percent, valueLabel: percentText(m.value.percent, number) }));
}

/**
 * The weekly trend's series: one per visible meal, then the average — dashed and
 * named, so it stays identifiable whichever meals are shown. Each point's tooltip
 * names the meal (or the average), the week and the exact percentage.
 */
export function trendSeries(
  d: NutritionComplianceDashboard,
  visible: ReadonlySet<string>,
  labels: { average: string; week: (bucket: ComplianceBucket) => string; number: (n: number) => string },
): ChartSeries[] {
  const toPoints = (values: (number | null)[], heading: string) => values.map((y, x) => ({
    x, y, heading, label: labels.week(d.trend.buckets[x]), valueLabel: percentText(y, labels.number),
  }));
  const meals = d.trend.series
    .map((s, index) => ({ s, index }))
    .filter(({ s }) => visible.has(s.key))
    .map(({ s, index }) => ({ id: `meal-${s.key}`, name: s.name, colorIndex: index, points: toPoints(s.values, s.name) }));
  if (d.trend.average.every((v) => v === null)) return meals;
  return [...meals, {
    id: AVERAGE_SERIES_ID, name: labels.average, dashed: true,
    colorIndex: d.trend.series.length, points: toPoints(d.trend.average, labels.average),
  }];
}

/**
 * The value-axis range: values clustered near 100 % get a narrower axis so a change of a
 * few points is visible, floored at a multiple of 10 with at least 20 points of span and
 * never below 0; the top is always 100 %, so the scale never hides what it is.
 */
export function trendYRange(series: ChartSeries[]): { min: number; max: number } {
  const values = series.flatMap((s) => s.points.map((p) => p.y)).filter((v): v is number => v !== null);
  if (values.length === 0) return { min: 0, max: 100 };
  const low = Math.min(...values);
  const min = Math.max(0, Math.min(80, Math.floor((low - 5) / 10) * 10));
  return { min, max: 100 };
}

/** The x-axis label of a trend point: the month's name on its first week, nothing on the others. */
export function trendAxisLabel(d: NutritionComplianceDashboard, x: number, month: (yyyyMm: string) => string): string {
  const bucket = d.trend.buckets[Math.round(x)];
  if (!bucket || bucket.week !== 1) return '';
  return month(bucket.month);
}
