/**
 * #4730: the workout list of a Training Plan Template while its card is in Edit
 * mode. Every change (add, remove, re-day, reorder) is made on this draft and
 * nothing reaches the API until the card's one Save, which sends the draft with
 * the template's fields; Cancel drops it. Pure, so the gym page, Cordel's Base
 * page and the test read one answer.
 */
import { workoutDayBody } from '@/lib/workoutDay';
import type { HierBlock } from '../workout-templates/summaries';

export interface DraftWorkout {
  /** The stored link's id, or a negative one for a workout added in this session. */
  id: number;
  scheduled_weekday: number | null;
  numbered_day?: number | null;
  workout_template_id: number;
  workout_template_name: string;
  blocks: HierBlock[] | null;
  /** An added workout's blocks are read after it is listed; absent once they are here. */
  blocksState?: 'loading' | 'error';
}

let lastAddedId = 0;

/** A workout added in this session. Its id is never reused, so a late blocks read finds the right one. */
export function newDraftWorkout(workout: { id: number; name: string }, dayValue: string): DraftWorkout {
  lastAddedId -= 1;
  return {
    id: lastAddedId, ...workoutDayBody(dayValue),
    workout_template_id: workout.id, workout_template_name: workout.name,
    blocks: null, blocksState: 'loading',
  };
}

export function setDraftDay(draft: DraftWorkout[], id: number, dayValue: string): DraftWorkout[] {
  return draft.map((w) => (w.id === id ? { ...w, ...workoutDayBody(dayValue) } : w));
}

/** Moves one workout to another's place; unknown ids change nothing. */
export function moveDraftWorkout(draft: DraftWorkout[], id: number, overId: number): DraftWorkout[] {
  const from = draft.findIndex((w) => w.id === id);
  const to = draft.findIndex((w) => w.id === overId);
  if (from < 0 || to < 0 || from === to) return draft;
  const next = [...draft];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** The `workouts` of the PUT: the whole list in order; a stored link the list omits is removed. */
export function draftWorkoutsPayload(draft: DraftWorkout[]) {
  return draft.map((w) => ({
    ...(w.id > 0 ? { id: w.id } : { workout_template_id: w.workout_template_id }),
    scheduled_weekday: w.scheduled_weekday,
    numbered_day: w.numbered_day ?? null,
  }));
}
