import { parseBlockResultUnit } from './blockResultUnits';

/** How a block and an exercise of an assigned Workout are read from a request: the nested routes' and the one-Save tree's (#4731). */
const BLOCK_TYPES = ['Standard', 'Superset', 'Triset', 'GiantSet', 'Circuit', 'EMOM', 'AMRAP', 'Tabata'];
// null = unlimited
export const BLOCK_TYPE_MAX_EXERCISES: Record<string, number | null> = {
  Standard: 1, Superset: 2, Triset: 3,
  GiantSet: null, Circuit: null, EMOM: null, AMRAP: null, Tabata: null,
};

export function parseBlockBody(body: Record<string, unknown>):
  | { name: string | null; description: string | null; type: string;
      rounds: number | null; duration_seconds: number | null; work_seconds: number | null; rest_seconds: number | null;
      is_optional: boolean; notes: string | null; result_unit: string | null }
  | string
{
  const name = body.name as string | null | undefined;
  const description = body.description as string | null | undefined;
  const type = body.type as string | undefined;
  const notes = body.notes as string | null | undefined;
  if (!type || !BLOCK_TYPES.includes(type)) return `type must be one of: ${BLOCK_TYPES.join(', ')}`;
  const unitResult = parseBlockResultUnit(type, body.result_unit);
  if (typeof unitResult === 'string') return unitResult;
  const toIntOrNull = (v: unknown) => (v == null || v === '' ? null : Number(v));
  return {
    name: name?.trim() || null,
    description: description ?? null,
    type,
    rounds: toIntOrNull(body.rounds),
    duration_seconds: toIntOrNull(body.duration_seconds),
    work_seconds: toIntOrNull(body.work_seconds),
    rest_seconds: toIntOrNull(body.rest_seconds),
    is_optional: Boolean(body.is_optional),
    notes: notes ?? null,
    result_unit: unitResult.unit,
  };
}

export function parseExerciseItemBody(body: Record<string, unknown>):
  | { exercise_id: number; min_reps: number | null; max_reps: number | null; sets: number | null;
      rest_seconds: number | null; tempo: string | null; notes: string | null;
      result_type_id: number | null; target_value: number | null; min_value: number | null;
      max_value: number | null; unit: string | null }
  | string
{
  const exerciseId = Number(body.exercise_id);
  if (!Number.isInteger(exerciseId) || exerciseId <= 0) return 'exercise_id is required';
  const toIntOrNull = (v: unknown) => (v == null || v === '' ? null : Number(v));
  const toFloatOrNull = (v: unknown) => (v == null || v === '' ? null : parseFloat(String(v)));
  const tempo = body.tempo as string | null | undefined;
  const notes = body.notes as string | null | undefined;
  const unit = body.unit as string | null | undefined;
  return {
    exercise_id: exerciseId,
    min_reps: toIntOrNull(body.min_reps),
    max_reps: toIntOrNull(body.max_reps),
    sets: toIntOrNull(body.sets),
    rest_seconds: toIntOrNull(body.rest_seconds),
    tempo: tempo?.trim() || null,
    notes: notes ?? null,
    result_type_id: toIntOrNull(body.result_type_id),
    target_value: toFloatOrNull(body.target_value),
    min_value: toFloatOrNull(body.min_value),
    max_value: toFloatOrNull(body.max_value),
    unit: unit?.trim() || null,
  };
}
