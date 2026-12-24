import type { HierBlock, HierExercise } from './summaries';

/** An exercise of the picker's catalogue, with the media a row shows. */
export interface ExerciseOption {
  id: number; name: string;
  /** #967: the name in the user's language, and the stored translations a search also matches. */
  display_name?: string | null; translations?: Record<string, string> | null;
  min_reps_default: number | null; max_reps_default: number | null;
  sets_default: number | null; rest_default_seconds: number | null;
  image_url?: string | null; image_thumbnail_url?: string | null;
  image_male_url?: string | null; image_male_thumbnail_url?: string | null;
  image_female_url?: string | null; image_female_thumbnail_url?: string | null;
}

/** What an exercise row writes; a column it does not name is not the row's to change. */
export type ExerciseValues = Partial<HierExercise> & { exercise_id: number };

/** #4731: every change `WorkoutBlockBuilder` can make to one workout's blocks. */
export interface WorkoutBlockStore {
  addBlock(): Promise<unknown>;
  updateBlock(block: HierBlock, patch: Partial<HierBlock>): Promise<unknown>;
  duplicateBlock(blockId: number): Promise<unknown>;
  deleteBlock(blockId: number): Promise<unknown>;
  reorderBlocks(order: number[]): Promise<unknown>;
  /** `picked` is the catalogue entry chosen, for a store that shows the row without reading it back. */
  addExercise(blockId: number, values: ExerciseValues, picked: ExerciseOption): Promise<unknown>;
  updateExercise(blockId: number, exId: number, values: ExerciseValues, picked?: ExerciseOption): Promise<unknown>;
  duplicateExercise(blockId: number, exId: number): Promise<unknown>;
  deleteExercise(blockId: number, exId: number): Promise<unknown>;
  reorderExercises(blockId: number, order: number[]): Promise<unknown>;
  moveExercise(blockId: number, exId: number, targetBlockId: number): Promise<unknown>;
}
