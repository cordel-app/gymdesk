/**
 * #4720 — how many identical sets one `exercise_log_sets` row stands for (`set_count`).
 * A row registered before the column existed, and a caller that names no count, is one set.
 * The bounds mirror `els_set_count_check` (migration 593).
 */
export const SET_COUNT_MAX = 99;

export function isSetCount(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= SET_COUNT_MAX;
}

/** The 400 message for a request's `sets`, or `null` when every count is acceptable. */
export function setCountError(sets: unknown): string | null {
  if (!Array.isArray(sets)) return null;
  return sets.every((s) => s?.set_count == null || isSetCount(s.set_count))
    ? null
    : `set_count must be a whole number between 1 and ${SET_COUNT_MAX}`;
}

export interface NumberedSet { set_number: number; set_count: number }

/**
 * Where each entry of a request starts in the day's numbering: a grouped entry occupies as
 * many numbers as the sets it holds, so the entry after 3 sets starts at 4.
 */
export function numberSets(sets: Array<{ set_number?: number | null; set_count?: number | null }>, priorSets = 0): NumberedSet[] {
  let next = priorSets + 1;
  return sets.map((s) => {
    const set_count = s.set_count ?? 1;
    const set_number = s.set_number ?? next;
    next += set_count;
    return { set_number, set_count };
  });
}
