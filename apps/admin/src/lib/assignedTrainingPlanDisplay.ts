/**
 * #4725 — the Name and Status an Assigned Training Plan is shown with, in the global
 * list and in the Member card alike: the assignment row's (`member_training_plans`) own
 * values, exactly as stored. The Training Plan's name and status never replace them,
 * and the status is not translated.
 */

/** The Admin's convention for an unset value. */
export const UNSET_VALUE = '\u2014';

/** A stored assignment name; null or empty reads as unset. */
export function assignmentName(name: string | null | undefined): string {
  return name || UNSET_VALUE;
}

export interface ListedTrainingPlan {
  name: string;
  status: string;
  display_name?: string | null;
  /** The plan's assignment row. Null on a Draft, which has none until it is activated. */
  member_training_plan_id?: number | null;
  member_training_plan_name?: string | null;
  member_training_plan_status?: string | null;
}

/** What the global list shows for a row. A plan never assigned is shown by its own values. */
export function listedTrainingPlan(row: ListedTrainingPlan): { name: string; status: string } {
  if (row.member_training_plan_id == null) return { name: row.display_name || row.name, status: row.status };
  return { name: assignmentName(row.member_training_plan_name), status: row.member_training_plan_status ?? '' };
}
