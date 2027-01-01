import { describe, expect, it } from 'vitest';
import {
  axisDay, defaultWeightIndex, sessionChartPoints, sessionRange, viewPoints, type ExerciseAnalysis,
} from '../../../apps/member/src/lib/exerciseAnalysis';
import {
  daysNewestFirst, formatBestResult, resultUnitKey,
} from '../../../apps/member/src/lib/memberProgress';

// #1224 — My Progress (Members App). The figures are the API's; this pins what
// the app decides: `—` for no data, the unit key, and which sessions a view draws (#4914).
describe('Members App progress (#1224)', () => {
  it('reads no best result as — and never 0', () => {
    expect(formatBestResult(null, 'kg')).toBe('—');
    expect(formatBestResult({ slug: 'weight', value: 80 }, 'kg')).toContain('80');
  });

  it('maps only measured result types to a unit', () => {
    expect(resultUnitKey('weight')).toBe('progress.unit_kg');
    expect(resultUnitKey('pace')).toBeNull();
  });

  it('lists the newest day first', () => {
    const day = (logged_date: string) => ({ logged_date, max_weight: null, value: null, duration_seconds: null, sets: [] });
    expect(daysNewestFirst([day('2026-10-01'), day('2026-10-05')])[0].logged_date).toBe('2026-10-05');
  });
});

describe('Members App exercise analysis (#4914)', () => {
  const p = (logged_date: string, value: number) => ({ logged_date, value });
  const analysis: ExerciseAnalysis = {
    views: ['weight', 'reps', 'volume'],
    weight: [p('2026-10-01', 70), p('2026-10-05', 60)],
    reps_by_weight: [
      { weight: 70, points: [p('2026-10-01', 5)] },
      { weight: 60, points: [p('2026-10-01', 10), p('2026-10-05', 12)] },
    ],
    volume: [{ ...p('2026-10-01', 1250.5), incomplete: true }],
    duration: [],
    sets_without_volume: 1,
    records: { max_weight: null, reps_by_weight: [], max_session_volume: null },
  };

  it('draws the reps of one weight only, opening on the one with most sessions', () => {
    const index = defaultWeightIndex(analysis.reps_by_weight);
    expect(analysis.reps_by_weight[index].weight).toBe(60);
    expect(viewPoints(analysis, 'reps', index).map((x) => x.value)).toEqual([10, 12]);
    expect(viewPoints(analysis, 'reps', 0).map((x) => x.value)).toEqual([5]);
    expect(defaultWeightIndex([])).toBe(0);
  });

  it('labels a point with its full date and value, and says when sets are left out', () => {
    const [point] = sessionChartPoints(analysis.volume, 'kg', 'Partial');
    expect(point).toMatchObject({ y: 1250.5, label: '01/10/2026', valueLabel: '1.250,5 kg', detailLines: ['Partial'] });
    expect(axisDay(point.x)).toBe('01/10');
    expect(sessionChartPoints(analysis.weight, 'kg', 'Partial')[0].detailLines).toBeUndefined();
  });

  it('leaves a day around a single session', () => {
    const range = sessionRange(analysis.volume)!;
    expect([axisDay(range.min), axisDay(range.max)]).toEqual(['30/09', '02/10']);
    expect(sessionRange([])).toBeNull();
  });
});
