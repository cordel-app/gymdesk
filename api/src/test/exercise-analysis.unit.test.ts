import { describe, expect, it } from 'vitest';
import { analyzeExercise, summarizeForMember } from '../domain/exerciseAnalysis';
import type { ProgressLog } from '../domain/exerciseProgress';

// #4914 — the combinations of metrics, weights and missing values My Progress analyses.
const log = (logged_date: string, sets: Array<[number | null, number | null, number?]>, extra: Partial<ProgressLog> = {}): ProgressLog => ({
  logged_date, duration_seconds: null, skipped: false,
  sets: sets.map(([weight, reps, set_count = 1], i) => ({ set_number: i + 1, set_count, weight, reps })), ...extra,
});
const types = (...slugs: string[]) => slugs.map((slug, i) => ({ id: i + 1, slug }));
const STRENGTH = types('weight', 'repetitions');

describe('exercise analysis (#4914)', () => {
  it('never turns a missing weight or rep count into a volume of 0', () => {
    const a = analyzeExercise([log('2026-10-01', [[60, null]]), log('2026-10-02', [[null, 10]])], STRENGTH);
    expect(a.views).toEqual(['weight', 'reps']);
    expect(a.volume).toEqual([]);
    expect(a.sets_without_volume).toBe(2);
    expect(a.records.max_session_volume).toBeNull();
    expect(summarizeForMember([log('2026-10-01', [[60, null]])], STRENGTH).total_volume).toBeNull();
  });

  it('never makes the volume record a session with sets left out', () => {
    const a = analyzeExercise([log('2026-10-01', [[50, 10]]), log('2026-10-02', [[100, 10], [100, null]])], STRENGTH);
    expect(a.records.max_session_volume).toEqual({ logged_date: '2026-10-01', value: 500 });
  });

  it('keeps the reps of different weights apart, and claims no record for an unknown weight', () => {
    const a = analyzeExercise([log('2026-10-01', [[60, 10], [60, 8], [80, 3], [null, 30]])], STRENGTH);
    expect(a.reps_by_weight.map((r) => [r.weight, r.points.map((p) => p.value)])).toEqual([[80, [3]], [60, [10]], [null, [30]]]);
    expect(a.records.reps_by_weight.map((r) => r.weight)).toEqual([80, 60]);
  });

  it('dates a record by the first time it was reached', () => {
    const a = analyzeExercise([log('2026-10-08', [[80, 5]]), log('2026-10-01', [[80, 5]])], STRENGTH);
    expect(a.records.max_weight).toEqual({ logged_date: '2026-10-01', value: 80 });
    expect(a.records.reps_by_weight[0].logged_date).toBe('2026-10-01');
  });

  it('compares every rep of an exercise that does not record weight', () => {
    const a = analyzeExercise([log('2026-10-01', [[20, 15]]), log('2026-10-02', [[null, 18]])], types('repetitions'));
    expect(a.views).toEqual(['reps']);
    expect(a.reps_by_weight).toHaveLength(1);
    expect(a.records.reps_by_weight).toEqual([{ weight: null, logged_date: '2026-10-02', value: 18 }]);
  });

  it('keeps a chart for timed exercises and none for the metrics it does not draw', () => {
    const timed = [log('2026-10-01', [], { duration_seconds: 90 }), log('2026-10-01', [], { duration_seconds: 60 })];
    expect(analyzeExercise(timed, types('duration'))).toMatchObject({ views: ['duration'], duration: [{ value: 90 }] });
    expect(analyzeExercise(timed, types('distance')).views).toEqual([]);
  });

  it('judges an exercise with nothing configured by its data, and ignores skipped logs', () => {
    const logs = [log('2026-10-01', [[40, 10]]), log('2026-10-02', [[200, 1]], { skipped: true })];
    expect(analyzeExercise(logs, []).views).toEqual(['weight', 'reps', 'volume']);
    expect(summarizeForMember(logs, [])).toMatchObject({ max_weight: 40, total_volume: 400 });
  });

  it('adds decimals without floating-point residue', () => {
    expect(analyzeExercise([log('2026-10-01', [[0.1, 1], [0.2, 1]])], STRENGTH).volume[0].value).toBe(0.3);
  });
});
