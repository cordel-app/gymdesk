import { describe, expect, it } from 'vitest';
import { assignedOnOtherDates, withoutUnselected, workoutNameById } from '../lib/numberedWorkouts';

// #4719 — a numbered workout is on no date until the member selects it.
describe('numbered workouts in My Training (#4719)', () => {
  const workouts = [{ id: 1, name: 'Monday' }, { id: 2, name: 'Push', numbered_day: 1 }, { id: 3, name: 'Pull', numbered_day: 2 }];
  const selections = [{ training_plan_id: 9, workout_id: 2, date: '2026-12-21' }];

  it('lists a numbered workout only on the date it is selected for', () => {
    expect(withoutUnselected(workouts, '2026-12-21', selections).map((w) => w.id)).toEqual([1, 2]);
    expect(withoutUnselected(workouts, '2026-12-22', selections).map((w) => w.id)).toEqual([1]);
  });

  // #4744
  it('flags a workout saved for another date of the week, not the date on screen nor another plan', () => {
    const week = [...selections, { training_plan_id: 9, workout_id: 3, date: '2026-12-22' }, { training_plan_id: 8, workout_id: 4, date: '2026-12-21' }];
    expect([...assignedOnOtherDates(week, 9, '2026-12-22')]).toEqual([2]);
    expect([...assignedOnOtherDates(week, 9, '2026-12-21')]).toEqual([3]);
    expect([...assignedOnOtherDates(week, 9, '2026-12-23')]).toEqual([2, 3]);
    // Repeated: today's own choice is flagged too when another day holds it.
    expect([...assignedOnOtherDates([...week, { training_plan_id: 9, workout_id: 2, date: '2026-12-22' }], 9, '2026-12-22')]).toEqual([2]);
  });

  it('names a workout from the plans loaded, or not at all', () => {
    expect(workoutNameById([{ workouts: null }, { workouts }], 3)).toBe('Pull');
    expect(workoutNameById([{ workouts }], 99)).toBeNull();
  });
});
