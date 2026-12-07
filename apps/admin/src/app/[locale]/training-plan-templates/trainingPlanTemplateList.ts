/**
 * #3334 stage 2: what the two Training Plan Template lists (a gym's own and
 * Cordel's Base one) share — the column declaration, the `num_days` choices,
 * the Source a row reads as, and the form → payload step. Pure (no React, no
 * `t()`), so both pages and the test assert one answer.
 *
 * `num_days` is an integer 0..7 (`chk_tpt_num_days`, `parseNumDaysInput()` on
 * the API, which stays the authority); the form offers exactly those values so
 * an out-of-range number cannot be typed.
 */
import { EMPTY_TEXTS, textsFromRow, textsPayload, type WorkoutTemplateTexts } from '../workout-templates/workoutTemplateTranslations';
import {
  EMPTY_MEMBER_NOTES, memberNotesFromRow, memberNotesPayload,
  type MemberNotesTexts, type MemberNotesTranslations,
} from '@/lib/memberNotesTranslations';
export const NUM_DAYS_MIN = 0;
export const NUM_DAYS_MAX = 7;
export const NUM_DAYS_OPTIONS: readonly number[] = Array.from(
  { length: NUM_DAYS_MAX - NUM_DAYS_MIN + 1 },
  (_, i) => NUM_DAYS_MIN + i,
);

/** True for an integer the API accepts. */
export function isValidNumDays(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= NUM_DAYS_MIN && value <= NUM_DAYS_MAX;
}

/** A stored value read for display or to seed a form; anything unusable reads as 0. */
export function toNumDays(value: unknown): number {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return isValidNumDays(n) ? n : 0;
}

export type TemplateSource = 'system' | 'custom';

/**
 * Where a template came from, read off the API's derived `source`
 * (`cloned_from_id` pointing at a System template) — the System sourced /
 * Custom split the Exercises list shows. A Base template is the System row itself.
 */
export function templateSource(row: { source?: string | null; gym_id?: unknown }): TemplateSource {
  if (row.gym_id === null) return 'system';
  return row.source === 'system' ? 'system' : 'custom';
}

/** Whether `⋮ → Resync with System` applies: only a gym's copy of a System template. */
export function canResyncWithSystem(row: { source?: string | null; gym_id?: unknown }): boolean {
  return row.gym_id !== null && row.source === 'system';
}

export type TemplateStatus = 'active' | 'inactive' | 'draft';

/**
 * #4011: the Name and Description are the shared multilingual texts
 * (`workoutTemplateTranslations.ts`'s rules, #3604): the base value plus the
 * `translations` / `description_translations` maps the globe edits.
 */
export interface TemplateForm extends WorkoutTemplateTexts, MemberNotesTexts {
  status: TemplateStatus;
  num_days: number;
}

export const EMPTY_TEMPLATE_FORM: TemplateForm = { ...EMPTY_TEXTS, ...EMPTY_MEMBER_NOTES, status: 'active', num_days: 0 };

export function templateFormFromRow(row: {
  name: string; description: string | null; status: string; num_days?: unknown;
  translations?: Record<string, string> | null;
  description_translations?: Record<string, { description?: string | null }> | null;
  /** #4011 stage 2. */
  member_notes?: string | null;
  member_notes_translations?: MemberNotesTranslations | null;
}): TemplateForm {
  const status = (['active', 'inactive', 'draft'] as const).includes(row.status as TemplateStatus)
    ? row.status as TemplateStatus : 'active';
  return { ...textsFromRow(row), ...memberNotesFromRow(row), status, num_days: toNumDays(row.num_days) };
}

/**
 * The POST/PUT body, or the error key when the form cannot be submitted. Both
 * translation maps are always sent from a form seeded with the stored ones, so
 * a save never clears a translation it did not show.
 */
export function templatePayload(form: TemplateForm):
  | { ok: true; body: ReturnType<typeof textsPayload> & ReturnType<typeof memberNotesPayload> & { status: TemplateStatus; num_days: number } }
  | { ok: false; errorKey: 'error_required' | 'error_num_days' } {
  if (!form.name.trim()) return { ok: false, errorKey: 'error_required' };
  if (!isValidNumDays(form.num_days)) return { ok: false, errorKey: 'error_num_days' };
  return { ok: true, body: { ...textsPayload(form), ...memberNotesPayload(form), status: form.status, num_days: form.num_days } };
}

/**
 * #3697: the columns the two lists sort by, mirroring the API's
 * `domain/trainingPlanTemplateSort.ts`. `source` sorts on the gym list only —
 * every Base row is a System template.
 */
export type TrainingPlanTemplateSortKey =
  | 'name' | 'description' | 'days' | 'created_at' | 'created_by' | 'source' | 'status';

export const DEFAULT_TEMPLATE_SORT = { key: 'name', direction: 'asc' } as const;

/** Which sort key a list column offers in a given list, or null. */
export function templateColumnSortKey(
  columnKey: string,
  list: 'gym' | 'base',
): TrainingPlanTemplateSortKey | null {
  const keys: readonly string[] = list === 'gym'
    ? ['name', 'description', 'days', 'created_at', 'created_by', 'source', 'status']
    : ['name', 'description', 'days', 'created_at', 'created_by', 'status'];
  return keys.includes(columnKey) ? columnKey as TrainingPlanTemplateSortKey : null;
}
