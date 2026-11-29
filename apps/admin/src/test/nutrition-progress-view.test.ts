// #3574: how the Nutrition Progress sub-tab shapes the API's answer for its charts.
import { describe, expect, it } from 'vitest';
import {
  AVERAGE_SERIES_ID, dailyBarGroups, mealBars, percentText, percentTick, shortDayMonth, trendAxisLabel, trendMonthGroups, trendSeries, trendYRange,
  type NutritionComplianceDashboard,
} from '@/app/[locale]/members/nutritionProgressView';
import { NUTRITION_SUBTABS, DEFAULT_NUTRITION_SUBTAB } from '@/app/[locale]/members/memberTabs';

const bucket = (month: string, week: number, from = '') => ({ month, week, from, to: '' });
const data: NutritionComplianceDashboard = {
  today: '2026-11-18', current_week_days: [], previous_week_days: [],
  day: { completed: 0, total: 0, percent: null },
  week: { completed: 1, total: 2, percent: 50 }, month: { completed: 0, total: 0, percent: null },
  meals: [
    { key: '1', name: 'Breakfast', value: { completed: 26, total: 30, percent: 87 } },
    { key: '2', name: 'Lunch', value: { completed: 0, total: 0, percent: null } },
  ],
  meals_from: '2026-10-20',
  trend: {
    buckets: [bucket('2026-11', 1), bucket('2026-11', 2)],
    series: [{ key: '1', name: 'Breakfast', values: [95, 98] }, { key: '2', name: 'Lunch', values: [90, null] }],
    average: [93, 98],
  },
};
const n = (x: number) => String(x);
const labels = { average: 'Average', week: (b: { month: string; week: number }) => `${b.month} w${b.week}`, number: n };

describe('nutritionProgressView', () => {
  it('offers Nutrition Plan then Progress, opening on the plan', () => {
    expect(NUTRITION_SUBTABS.map((s) => s.id)).toEqual(['plan', 'progress']);
    expect(DEFAULT_NUTRITION_SUBTAB).toBe('plan');
  });

  it('prints the exact percentage above each bar, and a dash where nothing was scheduled', () => {
    expect(mealBars(data, n)).toEqual([
      { category: 'Breakfast', value: 87, valueLabel: '87 %' },
      { category: 'Lunch', value: null, valueLabel: '—' },
    ]);
    expect(percentText(null, n)).toBe('—');
  });

  it('draws one line per visible meal plus a dashed average, each point naming the meal and its week', () => {
    const all = trendSeries(data, new Set(['1', '2']), labels);
    expect(all.map((s) => s.id)).toEqual(['meal-1', 'meal-2', AVERAGE_SERIES_ID]);
    expect(all[2].dashed).toBe(true);
    expect(all[0].points[1]).toMatchObject({ heading: 'Breakfast', label: '2026-11 w2', valueLabel: '98 %' });
    const onlyLunch = trendSeries(data, new Set(['2']), labels);
    expect(onlyLunch.map((s) => s.id)).toEqual(['meal-2', AVERAGE_SERIES_ID]);
    // A hidden meal keeps its colour, so the remaining lines do not change colour.
    expect(onlyLunch[0].colorIndex).toBe(1);
  });

  it('narrows the value axis when values cluster near 100 %, keeping the top at 100', () => {
    expect(trendYRange(trendSeries(data, new Set(['1', '2']), labels))).toEqual({ min: 80, max: 100 });
    expect(trendYRange([{ id: 'x', points: [{ x: 0, y: 12 }] }])).toEqual({ min: 0, max: 100 });
    expect(trendYRange([])).toEqual({ min: 0, max: 100 });
  });

  it('labels each weekly point with its Monday as a short day/month (#3600)', () => {
    const d = { trend: { ...data.trend, buckets: [bucket('2026-10', 4, '2026-10-26'), bucket('2026-11', 1, '2026-11-02')] } };
    const ddmm = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
    expect(trendAxisLabel(d, 1, ddmm)).toBe('2/11');
    expect(trendAxisLabel(d, 0, ddmm)).toBe('26/10');
    expect(trendAxisLabel(d, 0.5, ddmm)).toBe('');
    expect(shortDayMonth('11-02')).toBe('11-02');
    expect(percentTick(80, n)).toBe('80 %');
  });

  it('centres one month label under the four or five weeks of each month (#3600)', () => {
    const d = { trend: { ...data.trend, buckets: [
      bucket('2026-09', 1), bucket('2026-09', 2), bucket('2026-09', 3), bucket('2026-09', 4),
      bucket('2026-10', 1), bucket('2026-10', 2), bucket('2026-10', 3), bucket('2026-10', 4), bucket('2026-10', 5),
    ] } };
    expect(trendMonthGroups(d, (m) => m)).toEqual([{ label: '2026-09', center: 1.5 }, { label: '2026-10', center: 6 }]);
  });

  it('compares the two weeks day by day as two bar series, the exact value on each bar (#3600)', () => {
    const day = (date: string, percent: number | null, future = false) => ({ date, percent, future });
    const d = { ...data,
      previous_week_days: [day('2026-11-09', 50), day('2026-11-10', null)],
      current_week_days: [day('2026-11-16', 100), day('2026-11-17', null, true)],
    };
    const groups = dailyBarGroups(d, {
      previous: 'Previous week', current: 'This week', weekday: (i) => ['Mon', 'Tue'][i], date: (iso) => iso, number: n,
    });
    expect(groups.map((g) => g.name)).toEqual(['Previous week', 'This week']);
    expect(groups[0].bars[0]).toEqual({ category: 'Mon', value: 50, valueLabel: '50 %', label: 'Mon 2026-11-09' });
    expect(groups[0].bars[1]).toMatchObject({ value: null, valueLabel: '' });
    expect(groups[1].bars[1]).toMatchObject({ value: null, valueLabel: '' });
  });
});
