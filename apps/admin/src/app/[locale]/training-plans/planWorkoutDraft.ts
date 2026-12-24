/**
 * #4731: the workouts of an Assigned Training Plan while its card is in Edit mode. Every change
 * to a workout, a block or an exercise is made on this draft and nothing reaches the API until
 * the card's one Save, which sends the draft with the plan's fields; Cancel drops it. Pure.
 *
 * A stored row keeps its id. One added in this session has a negative id, never reused, which
 * the payload leaves out so the API creates it.
 */
import { workoutDayBody } from '@/lib/workoutDay';
import type { ExerciseOption, WorkoutBlockStore } from '../workout-templates/blockStore';
import type { HierBlock, HierExercise } from '../workout-templates/summaries';

export interface Workout {
  id: number; position: number; name: string; description: string | null;
  scheduled_weekday: number | null; numbered_day?: number | null; blocks: HierBlock[] | null;
  /** #3604 stage 4/5: the name and description in the request locale, and every stored language. */
  display_name?: string | null;
  display_description?: string | null;
  translations?: Record<string, string> | null;
  description_translations?: Record<string, { description?: string | null }> | null;
  /** The Workout Template a workout added in this session was copied from. */
  workout_template_id?: number | null;
}

/** `GET /workout-templates/:id`, as far as a copy needs it. */
export interface WorkoutTemplateDetail {
  id: number; name: string; description: string | null;
  translations?: Workout['translations'];
  description_translations?: Workout['description_translations'];
  blocks: HierBlock[] | null;
}

export type DraftChange = (draft: Workout[]) => Workout[];

/** The columns of `workouts.name` / `workout_blocks.name` hold this many characters. */
const NAME_LIMIT = 200;
const copyName = (name: string) => `${name} (copy)`.slice(0, NAME_LIMIT);

let lastId = 0;
const newId = () => { lastId -= 1; return lastId; };

const newExercise = (ex: HierExercise): HierExercise => ({ ...ex, id: newId() });
const newBlock = (b: HierBlock): HierBlock => ({ ...b, id: newId(), exercises: (b.exercises ?? []).map(newExercise) });

/** A tree's own reads come sorted; a Workout Template's may not (`JSON_ARRAYAGG` promises no order). */
const byPosition = <T extends { position: number }>(items: T[] | null): T[] =>
  [...(items ?? [])].sort((a, b) => a.position - b.position);

/** The workout a Workout Template gives a plan: its texts in every language and its whole structure. */
export function workoutFromTemplate(template: WorkoutTemplateDetail, dayValue: string): Workout {
  return {
    id: newId(), position: 0, workout_template_id: template.id,
    name: template.name, description: template.description,
    translations: template.translations ?? {}, description_translations: template.description_translations ?? {},
    ...workoutDayBody(dayValue),
    blocks: byPosition(template.blocks).map((b) => newBlock({ ...b, exercises: byPosition(b.exercises) })),
  };
}

function moveTo<T extends { id: number }>(items: T[], id: number, overId: number): T[] {
  const from = items.findIndex((x) => x.id === id);
  const to = items.findIndex((x) => x.id === overId);
  if (from < 0 || to < 0 || from === to) return items;
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** `items` in the order of `order`; one it does not name keeps its place at the end. */
function inOrder<T extends { id: number }>(items: T[], order: number[]): T[] {
  const rank = (x: T) => { const i = order.indexOf(x.id); return i < 0 ? order.length : i; };
  return [...items].sort((a, b) => rank(a) - rank(b));
}

export const updateWorkout = (id: number, patch: Partial<Workout>): DraftChange =>
  (draft) => draft.map((w) => (w.id === id ? { ...w, ...patch } : w));
export const removeWorkout = (id: number): DraftChange => (draft) => draft.filter((w) => w.id !== id);
export const moveWorkout = (id: number, overId: number): DraftChange => (draft) => moveTo(draft, id, overId);
export const duplicateWorkout = (id: number): DraftChange => (draft) => {
  const source = draft.find((w) => w.id === id);
  if (!source) return draft;
  return [...draft, {
    ...source, id: newId(), name: copyName(source.name), blocks: (source.blocks ?? []).map(newBlock),
  }];
};

/** What a row shows of a newly picked exercise; the rest of its media comes with the next read. */
const pickedFields = (o: ExerciseOption): Partial<HierExercise> => ({
  exercise_name: o.display_name || o.name,
  exercise_image_url: o.image_url ?? null, exercise_image_thumbnail_url: o.image_thumbnail_url ?? null,
  exercise_image_male_url: o.image_male_url ?? null, exercise_image_male_thumbnail_url: o.image_male_thumbnail_url ?? null,
  exercise_image_female_url: o.image_female_url ?? null, exercise_image_female_thumbnail_url: o.image_female_thumbnail_url ?? null,
  exercise_video_url: null, exercise_video_thumbnail_url: null,
});

const EMPTY_BLOCK: Omit<HierBlock, 'id'> = {
  position: 0, name: null, description: null, type: 'Standard', rounds: null, duration_seconds: null,
  work_seconds: null, rest_seconds: null, is_optional: false, notes: null, result_unit: null, exercises: [],
};
const EMPTY_EXERCISE: Omit<HierExercise, 'id' | 'exercise_id'> = {
  position: 0, exercise_name: '', exercise_image_url: null, exercise_video_url: null,
  min_reps: null, max_reps: null, sets: null, rest_seconds: null, tempo: null,
  result_type_id: null, result_type_slug: null, result_type_name: null,
  target_value: null, min_value: null, max_value: null, unit: null,
};

/** The block builder's changes to one workout, made on the draft instead of the block routes. */
export function draftBlockStore(workoutId: number, change: (change: DraftChange) => void): WorkoutBlockStore {
  const blocks = async (next: (blocks: HierBlock[]) => HierBlock[]) =>
    change((draft) => draft.map((w) => (w.id === workoutId ? { ...w, blocks: next(w.blocks ?? []) } : w)));
  const exercises = (blockId: number, next: (exercises: HierExercise[]) => HierExercise[]) =>
    blocks((all) => all.map((b) => (b.id === blockId ? { ...b, exercises: next(b.exercises ?? []) } : b)));
  return {
    addBlock: () => blocks((all) => [...all, { ...EMPTY_BLOCK, id: newId() }]),
    updateBlock: (block, patch) => blocks((all) => all.map((b) => (b.id === block.id ? { ...b, ...patch } : b))),
    duplicateBlock: (id) => blocks((all) => {
      const source = all.find((b) => b.id === id);
      return source ? [...all, newBlock({ ...source, name: source.name && copyName(source.name) })] : all;
    }),
    deleteBlock: (id) => blocks((all) => all.filter((b) => b.id !== id)),
    reorderBlocks: (order) => blocks((all) => inOrder(all, order)),
    addExercise: (blockId, values, picked) => exercises(blockId, (all) => [
      ...all, { ...EMPTY_EXERCISE, ...pickedFields(picked), ...values, id: newId() }]),
    updateExercise: (blockId, id, values, picked) => exercises(blockId, (all) => all.map((ex) => (
      ex.id === id ? { ...ex, ...(picked && pickedFields(picked)), ...values } : ex))),
    duplicateExercise: (blockId, id) => exercises(blockId, (all) => {
      const source = all.find((ex) => ex.id === id);
      return source ? [...all, newExercise(source)] : all;
    }),
    deleteExercise: (blockId, id) => exercises(blockId, (all) => all.filter((ex) => ex.id !== id)),
    reorderExercises: (blockId, order) => exercises(blockId, (all) => inOrder(all, order)),
    moveExercise: (blockId, id, targetId) => blocks((all) => {
      const moved = all.find((b) => b.id === blockId)?.exercises?.find((ex) => ex.id === id);
      if (!moved || !all.some((b) => b.id === targetId)) return all;
      return all.map((b) => {
        if (b.id === blockId) return { ...b, exercises: (b.exercises ?? []).filter((ex) => ex.id !== id) };
        return b.id === targetId ? { ...b, exercises: [...(b.exercises ?? []), moved] } : b;
      });
    }),
  };
}

/** `id` for a stored row only, and no `null`: the API reads an absent field as empty. */
function compact(id: number, fields: Record<string, unknown>) {
  return Object.fromEntries(Object.entries({ ...(id > 0 ? { id } : {}), ...fields }).filter(([, v]) => v != null));
}

/** The `workouts` of the PUT: the whole tree in order; a stored row the tree omits is removed. */
export function draftWorkoutsPayload(draft: Workout[]) {
  return draft.map((w) => compact(w.id, {
    workout_template_id: w.id > 0 ? null : w.workout_template_id,
    name: w.name.trim(), description: w.description,
    translations: w.translations ?? {}, description_translations: w.description_translations ?? {},
    scheduled_weekday: w.scheduled_weekday, numbered_day: w.numbered_day,
    blocks: (w.blocks ?? []).map((b) => compact(b.id, {
      name: b.name, description: b.description, type: b.type,
      rounds: b.rounds, duration_seconds: b.duration_seconds, work_seconds: b.work_seconds, rest_seconds: b.rest_seconds,
      is_optional: Boolean(b.is_optional), notes: b.notes, result_unit: b.result_unit,
      exercises: (b.exercises ?? []).map((ex) => compact(ex.id, {
        exercise_id: ex.exercise_id, sets: ex.sets, min_reps: ex.min_reps, max_reps: ex.max_reps,
        rest_seconds: ex.rest_seconds, tempo: ex.tempo, notes: ex.notes,
        result_type_id: ex.result_type_id, target_value: ex.target_value,
        min_value: ex.min_value, max_value: ex.max_value, unit: ex.unit,
      })),
    })),
  }));
}
