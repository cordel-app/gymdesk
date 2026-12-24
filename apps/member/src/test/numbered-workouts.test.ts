import { describe, expect, it } from 'vitest';
import { createTranslator } from 'next-intl';
import ca from '../../locales/base/ca.json';
import en from '../../locales/base/en.json';
import es from '../../locales/base/es.json';
import { otherAssignedDates, joinedList, withoutUnselected, workoutNameById } from '../lib/numberedWorkouts';

// #4719 — a numbered workout is on no date until the member selects it.
describe('numbered workouts in My Training (#4719)', () => {
  const workouts = [{ id: 1, name: 'Monday' }, { id: 2, name: 'Push', numbered_day: 1 }, { id: 3, name: 'Pull', numbered_day: 2 }];
  const selections = [{ training_plan_id: 9, workout_id: 2, date: '2026-12-21' }];

  it('lists a numbered workout only on the date it is selected for', () => {
    expect(withoutUnselected(workouts, '2026-12-21', selections).map((w) => w.id)).toEqual([1, 2]);
    expect(withoutUnselected(workouts, '2026-12-22', selections).map((w) => w.id)).toEqual([1]);
  });

  // #4744
  it('lists the other dates of the week a workout is saved for, not the date on screen nor another plan', () => {
    const week = [
      { training_plan_id: 9, workout_id: 2, date: '2026-12-23' },
      { training_plan_id: 9, workout_id: 2, date: '2026-12-21' },
      { training_plan_id: 8, workout_id: 2, date: '2026-12-24' },
    ];
    expect(otherAssignedDates(week, 9, 2, '2026-12-22')).toEqual(['2026-12-21', '2026-12-23']);
    expect(otherAssignedDates(week, 9, 2, '2026-12-21')).toEqual(['2026-12-23']);
    expect(otherAssignedDates(week, 9, 3, '2026-12-22')).toEqual([]);
  });

  it('names the weekdays the workout is assigned on, in each language', () => {
    const label = (locale: 'en' | 'es' | 'ca', days: string[]) =>
      createTranslator({ locale, messages: { en, es, ca }[locale] })('training.numbered_assigned_on', { days: joinedList(days, locale) });
    expect(label('en', ['Monday'])).toBe('Assigned on Monday');
    expect(label('es', ['lunes'])).toBe('Asignado el lunes');
    expect(label('ca', ['dilluns'])).toBe('Assignat dilluns');
    expect(label('en', ['Monday', 'Wednesday'])).toBe('Assigned on Monday and Wednesday');
    expect(label('ca', ['dilluns', 'dimecres'])).toBe('Assignat dilluns i dimecres');
  });

  it('names a workout from the plans loaded, or not at all', () => {
    expect(workoutNameById([{ workouts: null }, { workouts }], 3)).toBe('Pull');
    expect(workoutNameById([{ workouts }], 99)).toBeNull();
  });
});
