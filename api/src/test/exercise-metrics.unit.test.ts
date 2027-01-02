import { describe, expect, it } from 'vitest';
import { metricValueError, recordedMetrics } from '../domain/exerciseMetrics';
import { sessionEntries, type ProgressLog } from '../domain/exerciseProgress';

// #4898 — which metrics an exercise records, and what a log may hold of them.
describe('recordedMetrics', () => {
  it('is exactly what the exercise is configured with, in display order', () => {
    expect(recordedMetrics(['weight'])).toEqual(['weight']);
    expect(recordedMetrics(['rest_time', 'distance', 'repetitions', 'duration', 'pace', 'speed', 'calories', 'weight', 'rpe']))
      .toEqual(['weight', 'repetitions', 'distance', 'duration', 'pace', 'speed', 'calories', 'rpe', 'rest_time']);
  });
  it('is none for an exercise with nothing configured: the form offers its series alone', () => {
    expect(recordedMetrics([])).toEqual([]);
  });
});

describe('metricValueError', () => {
  it('refuses a value of a metric the exercise does not record, and takes an empty one', () => {
    expect(metricValueError({ sets: [{ weight: 50, reps: 10 }] }, ['weight'])).toContain('repetitions');
    expect(metricValueError({ sets: [{ weight: 50, reps: null }] }, ['weight'])).toBeNull();
    expect(metricValueError({ duration_seconds: 60, sets: [] }, ['weight'])).toContain('duration');
    expect(metricValueError({ sets: [{ weight: 5 }] }, [])).toContain('weight');
  });
  it('makes no metric mandatory', () => {
    expect(metricValueError({ sets: [{ weight: 50 }] }, ['weight', 'repetitions'])).toBeNull();
    expect(metricValueError({ sets: [{ set_count: 3 }] }, ['weight', 'repetitions'])).toBeNull();
    expect(metricValueError({ sets: [{ set_count: 3 }] }, [])).toBeNull();
  });
  it.each([
    ['distance', { distance_meters: -1 }], ['distance', { distance_meters: 1_000_000 }], ['calories', { calories: 1.5 }],
    ['rpe', { rpe: 11 }], ['rpe', { rpe: 0 }], ['pace', { pace_seconds: 'fast' }], ['pace', { pace_seconds: ' ' }], ['weight', { weight: '0x10' }], ['weight', { weight: [] }],
  ])('refuses an out-of-range %s: %j', (slug, set) => {
    expect(metricValueError({ sets: [set] }, [slug])).toMatch(/must be a/);
  });
});

describe('sessionEntries', () => {
  const log = (over: Partial<ProgressLog>): ProgressLog => ({ logged_date: '2026-12-01', duration_seconds: null, skipped: false, sets: [], ...over });
  it('numbers the records of a day and shows a duration once', () => {
    expect(sessionEntries([
      log({ duration_seconds: 90, sets: [{ set_number: 2, weight: 60, reps: 8 }, { set_number: 1, set_count: 3, weight: 50, reps: 10 }] }),
      log({ duration_seconds: 30 }),
      log({}),
    ])).toEqual([
      { set_number: 1, set_count: 3, weight: 50, reps: 10, duration_seconds: 90 },
      { set_number: 4, set_count: 1, weight: 60, reps: 8 },
      { set_number: 5, set_count: 1, weight: null, reps: null, duration_seconds: 30 },
    ]);
  });
});
