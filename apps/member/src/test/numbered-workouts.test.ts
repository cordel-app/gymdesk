import { describe, expect, it } from 'vitest';
import { withoutUnselected, workoutNameById } from '../lib/numberedWorkouts';

// #4719 — a numbered workout is on no date until the member selects it.
describe('numbered workouts in My Training (#4719)', () => {
  const workouts = [{ id: 1, name: 'Monday' }, { id: 2, name: 'Push', numbered_day: 1 }, { id: 3, name: 'Pull', numbered_day: 2 }];
  const selections = [{ training_plan_id: 9, workout_id: 2, date: '2026-12-21' }];

  it('lists a numbered workout only on the date it is selected for', () => {
    expect(withoutUnselected(workouts, '2026-12-21', selections).map((w) => w.id)).toEqual([1, 2]);
    expect(withoutUnselected(workouts, '2026-12-22', selections).map((w) => w.id)).toEqual([1]);
  });

  it('names a workout from the plans loaded, or not at all', () => {
    expect(workoutNameById([{ workouts: null }, { workouts }], 3)).toBe('Pull');
    expect(workoutNameById([{ workouts }], 99)).toBeNull();
  });
});
