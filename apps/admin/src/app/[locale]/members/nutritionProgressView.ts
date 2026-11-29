/**
 * #3574 — what the Nutrition **Progress** sub-tab draws, decided from
 * `GET /members/:id/nutrition-progress` and nothing else. Pure: no React, no `t()`.
 * Every percentage is the API's; this module only shapes it for the charts.
 */
import type { ChartSeries, ChartBar, ChartBarGroup } from '@gymdesk/charts';

export interface ComplianceValue { completed: number; total: number; percent: number | null }
export interface ComplianceDay { date: string; percent: number | null; future: boolean }
export interface ComplianceBucket { month: string; week: number; from: string; to: string }
export interface ComplianceItem { key: string; name: string; value: ComplianceValue }
/** The weekly trend, the same shape for meals (#3574) and workouts (#3575). */
export interface ComplianceTrend {
  buckets: ComplianceBucket[];
  series: { key: string; name: string; values: (number | null)[] }[];
  average: (number | null)[];
}
/** What both Progress dashboards share; each adds its own per-item list. */
export interface ComplianceDashboard {
  today: string;
  current_week_days: ComplianceDay[];
  previous_week_days: ComplianceDay[];
  /** Today alone (#3600). */
  day: ComplianceValue;
  week: ComplianceValue;
  month: ComplianceValue;
  trend: ComplianceTrend;
}
export interface NutritionComplianceDashboard extends ComplianceDashboard {
  meals: ComplianceItem[];
  meals_from: string;
}

/** The average's own series id, so it is never mistaken for a meal's. */
export const AVERAGE_SERIES_ID = 'average';

/** The value-axis tick of a percentage chart: `80 %`. */
export function percentTick(value: number, number: (n: number) => string): string {
  return `${number(value)} %`;
}

/** `87 %`, or `—` when nothing was scheduled. */
export function percentText(value: number | null, number: (n: number) => string): string {
  return value === null ? '—' : `${number(value)} %`;
}

/** One bar per item (a meal, a workout), its exact percentage printed above it. */
export function complianceBars(items: ComplianceItem[], number: (n: number) => string): ChartBar[] {
  return items.map((m) => ({ category: m.name, value: m.value.percent, valueLabel: percentText(m.value.percent, number) }));
}

export function mealBars(d: NutritionComplianceDashboard, number: (n: number) => string): ChartBar[] {
  return complianceBars(d.meals, number);
}

/**
 * The weekly trend's series: one per visible meal, then the average — dashed and
 * named, so it stays identifiable whichever meals are shown. Each point's tooltip
 * names the meal (or the average), the week and the exact percentage.
 */
export function trendSeries(
  d: { trend: ComplianceTrend },
  visible: ReadonlySet<string>,
  labels: { average: string; week: (bucket: ComplianceBucket) => string; number: (n: number) => string },
  /** The prefix of an item's series id: `meal` (#3574) or `workout` (#3575). */
  idPrefix = 'meal',
): ChartSeries[] {
  const toPoints = (values: (number | null)[], heading: string) => values.map((y, x) => ({
    x, y, heading, label: labels.week(d.trend.buckets[x]), valueLabel: percentText(y, labels.number),
  }));
  const meals = d.trend.series
    .map((s, index) => ({ s, index }))
    .filter(({ s }) => visible.has(s.key))
    .map(({ s, index }) => ({ id: `${idPrefix}-${s.key}`, name: s.name, colorIndex: index, points: toPoints(s.values, s.name) }));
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

/**
 * #3600 — a short day/month: the gym's day-month order with the leading zeros dropped,
 * so `02/11` reads `2/11` (an ISO-ordered gym keeps `11-02`).
 */
export function shortDayMonth(dayMonth: string): string {
  return /^\d{2}\/\d{2}$/.test(dayMonth) ? dayMonth.split('/').map((p) => String(Number(p))).join('/') : dayMonth;
}

/** #3600 — the x-axis label of a trend point: its week's Monday, `2/11`. */
export function trendAxisLabel(d: { trend: ComplianceTrend }, x: number, dayMonth: (isoDate: string) => string): string {
  const bucket = d.trend.buckets[Math.round(x)];
  if (!bucket || Math.abs(x - Math.round(x)) > 1e-6) return '';
  return shortDayMonth(dayMonth(bucket.from));
}

/**
 * #3600 — the row under the trend's x-axis: one label per month, centred under the four
 * or five weekly points grouped under it (each week belongs to its Monday's month).
 */
export function trendMonthGroups(d: { trend: ComplianceTrend }, month: (yyyyMm: string) => string): { label: string; center: number }[] {
  const groups: { month: string; first: number; last: number }[] = [];
  d.trend.buckets.forEach((b, i) => {
    const last = groups[groups.length - 1];
    if (last && last.month === b.month) last.last = i;
    else groups.push({ month: b.month, first: i, last: i });
  });
  return groups.map((g) => ({ label: month(g.month), center: (g.first + g.last) / 2 }));
}

/**
 * #3600 — Daily Compliance as two bar series, Previous Week then This Week, on the
 * weekdays Monday → Sunday. Each bar prints its exact percentage; a future day or one
 * with nothing scheduled draws no bar.
 */
export function dailyBarGroups(
  d: ComplianceDashboard,
  labels: { previous: string; current: string; weekday: (index: number) => string; date: (isoDate: string) => string; number: (n: number) => string },
): ChartBarGroup[] {
  const bars = (days: ComplianceDay[]): ChartBar[] => days.map((day, i) => ({
    category: labels.weekday(i),
    value: day.future ? null : day.percent,
    valueLabel: day.future || day.percent === null ? '' : percentText(day.percent, labels.number),
    label: `${labels.weekday(i)} ${labels.date(day.date)}`,
  }));
  return [
    { id: 'previous-week', name: labels.previous, colorIndex: 0, bars: bars(d.previous_week_days) },
    { id: 'current-week', name: labels.current, colorIndex: 1, bars: bars(d.current_week_days) },
  ];
}
