// #4731 — an Assigned Training Plan is edited in one session: every change to a workout, a block
// or an exercise is made on a draft in the browser, one Save sends the whole tree with the plan's
// fields, and Cancel sends nothing.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  draftBlockStore, draftWorkoutsPayload, duplicateWorkout, moveWorkout, removeWorkout, updateWorkout, workoutFromTemplate,
  type DraftChange, type Workout,
} from '@/app/[locale]/training-plans/planWorkoutDraft';

const exercise = (id: number, exerciseId: number, extra = {}) => ({
  id, position: 1, exercise_id: exerciseId, exercise_name: `E${exerciseId}`, exercise_image_url: null, exercise_video_url: null,
  min_reps: 8, max_reps: 10, sets: 3, rest_seconds: 60, tempo: '3010', notes: 'Slow', result_type_id: 2,
  result_type_slug: 'weight', result_type_name: 'Weight', target_value: 20, min_value: 10, max_value: 30, unit: 'kg', ...extra,
});
const block = (id: number, exercises: any[], extra = {}) => ({
  id, position: 1, name: null, description: null, type: 'Circuit', rounds: 4, duration_seconds: null,
  work_seconds: 20, rest_seconds: 10, is_optional: 1, notes: 'Note', result_unit: 'reps', exercises, ...extra,
});
const workout = (id: number, name: string, blocks: any[] = []): Workout => ({
  id, position: id, name, description: null, scheduled_weekday: 0, numbered_day: null,
  translations: { es: `${name} es` }, description_translations: {}, blocks,
});
const stored = () => [workout(1, 'Push', [block(10, [exercise(100, 7), exercise(101, 8)]), block(11, [])]), workout(2, 'Pull')];
const option = (id: number) => ({
  id, name: `Name ${id}`, display_name: `Nombre ${id}`, image_url: 'full.png', image_thumbnail_url: 'thumb.png',
  min_reps_default: null, max_reps_default: null, sets_default: null, rest_default_seconds: null,
});

/** Runs changes on a draft the way the page's session does. */
function editing(initial: Workout[]) {
  let draft = initial;
  const change = (next: DraftChange) => { draft = next(draft); };
  return { change, store: (workoutId: number) => draftBlockStore(workoutId, change), get draft() { return draft; } };
}

describe('the payload of the one Save', () => {
  it('sends every stored row with its id, in order, and loses no field the editor does not show', () => {
    expect(draftWorkoutsPayload(stored())[0]).toEqual({
      id: 1, name: 'Push', scheduled_weekday: 0, translations: { es: 'Push es' }, description_translations: {},
      blocks: [
        {
          id: 10, type: 'Circuit', rounds: 4, work_seconds: 20, rest_seconds: 10, is_optional: true, notes: 'Note', result_unit: 'reps',
          exercises: [
            {
              id: 100, exercise_id: 7, sets: 3, min_reps: 8, max_reps: 10, rest_seconds: 60, tempo: '3010', notes: 'Slow',
              result_type_id: 2, target_value: 20, min_value: 10, max_value: 30, unit: 'kg',
            },
            expect.objectContaining({ id: 101, exercise_id: 8 }),
          ],
        },
        expect.objectContaining({ id: 11, exercises: [] }),
      ],
    });
  });

  it('sends an added workout with its template and whole structure, and none of the template\'s row ids', () => {
    const added = workoutFromTemplate({
      id: 55, name: 'Legs', description: 'Heavy', translations: { es: 'Piernas' }, description_translations: {},
      blocks: [block(900, [exercise(901, 9, { position: 2 }), exercise(902, 7, { position: 1 })], { position: 2, name: 'Second' }), block(910, [], { name: 'First' })],
    }, 'n3');
    const [payload] = draftWorkoutsPayload([added]) as any[];
    expect(payload).toMatchObject({ workout_template_id: 55, name: 'Legs', description: 'Heavy', translations: { es: 'Piernas' }, numbered_day: 3 });
    expect(payload).not.toHaveProperty('scheduled_weekday');
    expect(payload.blocks.map((b: any) => b.name)).toEqual(['First', 'Second']);
    expect(payload.blocks[1].exercises.map((e: any) => e.exercise_id)).toEqual([7, 9]);
    expect(JSON.stringify(payload)).not.toMatch(/"id":/);
  });
});

describe('editing the draft', () => {
  it('renames, re-days, reorders, duplicates and removes workouts without touching what was read', () => {
    const read = stored();
    const session = editing(read);
    session.change(updateWorkout(2, { name: 'Pull heavy', scheduled_weekday: null, numbered_day: 2 }));
    session.change(moveWorkout(2, 1));
    session.change(duplicateWorkout(1));
    session.change(removeWorkout(1));
    const [pull, copy] = draftWorkoutsPayload(session.draft) as any[];
    expect(session.draft).toHaveLength(2);
    expect(pull).toMatchObject({ id: 2, name: 'Pull heavy', numbered_day: 2 });
    expect(copy.name).toBe('Push (copy)');
    expect(copy.blocks[0].exercises[0]).toMatchObject({ exercise_id: 7, notes: 'Slow' });
    expect(JSON.stringify(copy)).not.toMatch(/"id":/);
    // Cancel drops the draft: what was read is still what Edit found.
    expect(read).toEqual(stored());
  });

  it('makes the block builder\'s changes to blocks and exercises', async () => {
    const session = editing(stored());
    const store = session.store(1);
    await store.updateBlock(session.draft[0].blocks![0], { rounds: 6 });
    await store.updateExercise(10, 100, { exercise_id: 7, sets: 5 });
    await store.addExercise(11, { exercise_id: 12, sets: 2 }, option(12));
    await store.moveExercise(10, 101, 11);
    await store.duplicateExercise(10, 100);
    await store.addBlock();
    await store.reorderBlocks([11, 10]);
    const { blocks } = session.draft[0];
    expect(blocks!.map((b) => b.id > 0 ? b.id : 'new')).toEqual([11, 10, 'new']);
    expect(blocks![0].exercises!.map((e) => [e.exercise_id, e.exercise_name])).toEqual([[12, 'Nombre 12'], [8, 'E8']]);
    expect(blocks![0].exercises![0].exercise_image_thumbnail_url).toBe('thumb.png');
    expect(blocks![1]).toMatchObject({ rounds: 6, notes: 'Note' });
    expect(blocks![1].exercises!.map((e) => [e.exercise_id, e.sets, e.notes])).toEqual([[7, 5, 'Slow'], [7, 5, 'Slow']]);
    expect(blocks![1].exercises![1].id).toBeLessThan(0);
    await store.reorderExercises(11, [101]);
    await store.deleteExercise(10, 100);
    await store.duplicateBlock(11);
    await store.deleteBlock(11);
    expect(session.draft[0].blocks!.map((b) => (b.exercises ?? []).map((e) => e.exercise_id))).toEqual([[7], [], [8, 12]]);
    expect(session.draft[1]).toEqual(stored()[1]);
  });

  it('takes the picked exercise\'s name and image when a row changes its exercise', async () => {
    const session = editing(stored());
    await session.store(1).updateExercise(10, 100, { exercise_id: 12, sets: null }, option(12));
    expect(session.draft[0].blocks![0].exercises![0]).toMatchObject({
      id: 100, exercise_id: 12, exercise_name: 'Nombre 12', exercise_image_url: 'full.png', sets: null,
    });
  });
});

describe('the Assigned Training Plan card', () => {
  const read = (file: string) => readFileSync(resolve(__dirname, '../app/[locale]/training-plans', file), 'utf8');
  const page = read('page.tsx');
  const tree = read('PlanWorkoutTree.tsx');

  it('has one Save and one Cancel in the card, after the workouts', () => {
    const card = page.slice(page.indexOf('function PlanCard('), page.indexOf('function DetailsDialog('));
    expect(card.match(/onClick=\{onSave\}/g)).toHaveLength(1);
    expect(card.match(/onClick=\{onCancel\}/g)).toHaveLength(1);
    expect(card.indexOf('onClick={onSave}')).toBeGreaterThan(card.indexOf('<PlanWorkoutTree'));
    expect(tree).not.toContain('save_changes');
  });

  it('writes nothing from the tree, and hands it its controls only in Edit mode', () => {
    expect(tree).not.toMatch(/method: '(POST|PUT|DELETE)'/);
    expect(tree).not.toContain('blocksUrl');
    expect(page).toContain('edit={canWrite && editing && !isCompleted ? treeEdit : null}');
  });

  it('offers the Workout Templates the Training Plan Templates selector offers', () => {
    expect(tree).toContain("'/workout-templates?status=active'");
  });

  it('marks Edit mode by the outline only, on the card\'s own background', () => {
    expect(page).toMatch(/editing \? \{ outline: `1\.5px solid \$\{inputFocusBorderColor\}`/);
    expect(page).not.toContain('listExpandedStyle');
  });

  it('gives the Name the card\'s whole width, able to shrink', () => {
    expect(page).toMatch(/editFieldsStyle: React\.CSSProperties = \{\s*display: 'grid', gridTemplateColumns: 'minmax\(0, 1fr\)'/);
  });

  it('has every message in every language', () => {
    for (const l of ['en', 'es', 'ca']) {
      const { training_plans: texts } = JSON.parse(readFileSync(resolve(__dirname, `../../locales/base/${l}.json`), 'utf8'));
      for (const k of ['workout_day', 'error_load_workouts', 'error_workout_name_required', 'error_workouts_changed',
        'error_workout_not_assignable', 'error_exercise_not_available', 'error_too_many_exercises']) {
        expect(texts[k], `${l}.${k}`).toBeTruthy();
      }
    }
  });
});
