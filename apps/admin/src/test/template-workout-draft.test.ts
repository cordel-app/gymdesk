import { describe, expect, it } from 'vitest';
import {
  draftWorkoutsPayload, moveDraftWorkout, newDraftWorkout, setDraftDay, type DraftWorkout,
} from '@/app/[locale]/training-plan-templates/templateWorkoutDraft';

// #4730 — the edit session's workout list is a draft: every change makes a new
// list, so Cancel has the stored one to go back to, and Save sends the whole of it.

const stored: readonly DraftWorkout[] = Object.freeze([
  { id: 11, scheduled_weekday: 0, numbered_day: null, workout_template_id: 1, workout_template_name: 'A', blocks: [] },
  { id: 12, scheduled_weekday: null, numbered_day: 2, workout_template_id: 2, workout_template_name: 'B', blocks: [] },
  { id: 13, scheduled_weekday: null, workout_template_id: 3, workout_template_name: 'C', blocks: [] },
].map((w) => Object.freeze(w)));
const draft = stored as DraftWorkout[];
const ids = (d: DraftWorkout[]) => d.map((w) => w.id);

describe('the template workout draft (#4730)', () => {
  it('sends stored links by id and added workouts by their Workout Template, in order', () => {
    const added = newDraftWorkout({ id: 9, name: 'New' }, 'n4');
    expect(draftWorkoutsPayload([added, ...draft])).toEqual([
      { workout_template_id: 9, scheduled_weekday: null, numbered_day: 4 },
      { id: 11, scheduled_weekday: 0, numbered_day: null },
      { id: 12, scheduled_weekday: null, numbered_day: 2 },
      { id: 13, scheduled_weekday: null, numbered_day: null },
    ]);
  });

  it('gives every added workout an id of its own, the same workout twice included', () => {
    const [x, y] = [newDraftWorkout({ id: 9, name: 'New' }, ''), newDraftWorkout({ id: 9, name: 'New' }, '')];
    expect(x.id).toBeLessThan(0);
    expect(x.id).not.toBe(y.id);
  });

  it('moves a workout in both directions, and ignores a place that is not there', () => {
    expect(ids(moveDraftWorkout(draft, 11, 13))).toEqual([12, 13, 11]);
    expect(ids(moveDraftWorkout(draft, 13, 11))).toEqual([13, 11, 12]);
    expect(moveDraftWorkout(draft, 11, 99)).toBe(draft);
  });

  it('changes a day without touching the stored list', () => {
    expect(draftWorkoutsPayload(setDraftDay(draft, 11, 'n7'))[0]).toEqual({ id: 11, scheduled_weekday: null, numbered_day: 7 });
    expect(draft[0].scheduled_weekday).toBe(0);
  });
});
