/**
 * #4725, #4734 — how an Assigned Training Plan (one `member_training_plans` row) is shown in the
 * global list and in the Member card alike: its name and status exactly as stored, the status not
 * translated.
 */

/** The Admin's convention for an unset value. */
export const UNSET_VALUE = '\u2014';

/** A stored plan name; null or empty reads as unset. */
export function assignmentName(name: string | null | undefined): string {
  return name || UNSET_VALUE;
}

/** History: read-only, and its Edit opens a Draft copy (#3547). The API holds the same rule. */
export function isEndedTrainingPlan(status: string): boolean {
  return status === 'completed' || status === 'cancelled';
}
