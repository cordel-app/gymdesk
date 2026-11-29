// #3575: how the Training Plan Progress sub-tab shapes the API's answer for its charts.
import { describe, expect, it } from 'vitest';
import { WORKOUT_SERIES_PREFIX, workoutBars, type TrainingComplianceDashboard } from '@/app/[locale]/members/trainingProgressView';
import { AVERAGE_SERIES_ID, trendSeries } from '@/app/[locale]/members/nutritionProgressView';
import { DEFAULT_TRAINING_SUBTAB, TRAINING_SUBTABS } from '@/app/[locale]/members/memberTabs';

const bucket = (month: string, week: number) => ({ month, week, from: '', to: '' });
const data: TrainingComplianceDashboard = {
  today: '2026-11-29', current_week_days: [], previous_week_days: [],
  day: { completed: 0, total: 0, percent: null },
  week: { completed: 1, total: 2, percent: 50 }, month: { completed: 0, total: 0, percent: null },
  workouts: [
    { key: 'legs', name: 'Legs', value: { completed: 3, total: 4, percent: 75 } },
    { key: 'push', name: 'Push', value: { completed: 0, total: 0, percent: null } },
  ],
  workouts_from: '2026-10-31',
  trend: {
    buckets: [bucket('2026-11', 1), bucket('2026-11', 2)],
    series: [{ key: 'legs', name: 'Legs', values: [100, 50] }, { key: 'push', name: 'Push', values: [null, 100] }],
    average: [100, 75],
  },
};
const n = (x: number) => String(x);
const labels = { average: 'Average', week: (b: { month: string; week: number }) => `${b.month} w${b.week}`, number: n };

describe('trainingProgressView', () => {
  it('offers Training Plan then Progress, opening on the plan', () => {
    expect(TRAINING_SUBTABS.map((s) => s.id)).toEqual(['plan', 'progress']);
    expect(DEFAULT_TRAINING_SUBTAB).toBe('plan');
  });

  it('prints the exact percentage above each workout bar', () => {
    expect(workoutBars(data, n)).toEqual([
      { category: 'Legs', value: 75, valueLabel: '75 %' },
      { category: 'Push', value: null, valueLabel: '—' },
    ]);
  });

  it('draws one line per visible workout plus the dashed average', () => {
    const lines = trendSeries(data, new Set(['push']), labels, WORKOUT_SERIES_PREFIX);
    expect(lines.map((s) => s.id)).toEqual(['workout-push', AVERAGE_SERIES_ID]);
    expect(lines[0]).toMatchObject({ colorIndex: 1 });
    expect(lines[1].dashed).toBe(true);
    expect(lines[0].points[1]).toMatchObject({ heading: 'Push', label: '2026-11 w2', valueLabel: '100 %' });
  });
});
