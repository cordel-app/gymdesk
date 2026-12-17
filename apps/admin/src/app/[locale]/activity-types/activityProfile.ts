/**
 * #3738: the Activity card's General section, declared once for both halves.
 *
 * The inline Edit form and the read-only expanded view render the same fields,
 * in the same order and the same two-column grid, through
 * `ActivityGeneralLayout`; each half supplies only a cell's contents. A field
 * added here therefore appears in both halves, and neither can drop one the
 * other shows (the read-only view had lost Name and Colour, and carried
 * Capacity, which the form edits under Booking access).
 *
 * The issue's order is Colour → Center → Space → Default Trainer, after the
 * fields the form already opened with.
 */
export type ActivityGeneralField =
  | 'name'
  | 'description'
  | 'duration_minutes'
  | 'buffer_minutes'
  | 'total_reserved_minutes'
  | 'intensity_level'
  | 'color'
  | 'default_center'
  | 'location'
  | 'default_space'
  | 'default_trainer';

export interface ActivityGeneralFieldSpec {
  key: ActivityGeneralField;
  /** A key in the `activity_types` namespace. */
  labelKey: string;
  /** Spans both columns of the grid. */
  fullWidth?: boolean;
  /** The form marks it required. */
  required?: boolean;
  /** #4152: derived, so the Edit form shows it as a value, never a control. */
  readOnly?: boolean;
}

export const ACTIVITY_GENERAL_FIELDS: readonly ActivityGeneralFieldSpec[] = [
  { key: 'name', labelKey: 'label_name', required: true },
  // #4063: Status is not a General field — it is the Active / Inactive toggle
  // in the expanded card's top-right corner (`StatusToggle`).
  { key: 'description', labelKey: 'label_description', fullWidth: true },
  { key: 'duration_minutes', labelKey: 'label_duration', required: true },
  // #4152: Buffer Time immediately beside Duration, then the derived Total
  // Reserved Time (read-only in both halves: it is never submitted).
  { key: 'buffer_minutes', labelKey: 'label_buffer_time' },
  { key: 'total_reserved_minutes', labelKey: 'label_total_reserved_time', readOnly: true },
  { key: 'intensity_level', labelKey: 'label_intensity' },
  { key: 'color', labelKey: 'label_color' },
  // #3742: Physical center or Online, above the Center and the Space it
  // governs — an Online activity holds neither (stage 2).
  { key: 'location', labelKey: 'label_location' },
  { key: 'default_center', labelKey: 'label_default_center' },
  { key: 'default_space', labelKey: 'label_default_space' },
  { key: 'default_trainer', labelKey: 'label_default_trainer' },
];

// ─── Buffer Time (#4152) ───────────────────────────────────────────────────────

/**
 * #4152: a form's Buffer Time as the number the API takes. Blank is 0 (the
 * default); anything but a non-negative whole number is `null`, which the
 * form refuses before saving. The API judges the value again
 * (`parseBufferMinutesInput()`), so this only spares a round trip.
 */
export function bufferFormValue(value: string | number | null | undefined): number | null {
  const s = String(value ?? '').trim();
  if (s === '') return 0;
  return /^\d+$/.test(s) ? Number(s) : null;
}

/**
 * #4152: Total Reserved Time = Duration + Buffer Time, recomputed from whatever
 * the form holds now. `null` while Duration is not a positive whole number or
 * Buffer Time is invalid, which reads as `—` rather than a half-sum.
 */
export function totalReservedMinutes(
  duration: string | number | null | undefined,
  buffer: string | number | null | undefined,
): number | null {
  const d = String(duration ?? '').trim();
  if (!/^\d+$/.test(d) || Number(d) <= 0) return null;
  const b = bufferFormValue(buffer);
  return b == null ? null : Number(d) + b;
}

// ─── Intensity ────────────────────────────────────────────────────────────────

/**
 * #3738: Intensity is picked on a six-stop slider — `N/A`, then 1 to 5. Stop 0
 * is the unset intensity (`intensity_level` NULL), never a stored 0: the API
 * accepts 1–5 or null and nothing else.
 */
export const INTENSITY_STOPS = [0, 1, 2, 3, 4, 5] as const;

/** A form value (`''` or `'1'`..`'5'`) or a stored one → the slider stop. */
export function intensitySliderValue(value: string | number | null | undefined): number {
  const n = typeof value === 'number' ? value : parseInt(String(value ?? ''), 10);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : 0;
}

/** A slider stop → the form value: `''` for N/A, else the level. */
export function intensityFormValue(stop: number): string {
  return stop >= 1 && stop <= 5 ? String(stop) : '';
}

/** What a stored intensity reads as: the level, or the N/A label. */
export function intensityText(value: number | null | undefined, naLabel: string): string {
  const stop = intensitySliderValue(value ?? null);
  return stop === 0 ? naLabel : String(stop);
}

// ─── Center-dependent selections ─────────────────────────────────────────────

/**
 * #3738: changing the Center keeps a Space or Default Trainer only while it is
 * still one of that Center's options; anything else is cleared. With no Center
 * chosen nothing narrows, so nothing is cleared. `trainerIds` is `null` while
 * the Center's trainers are still loading — the trainer is then left for the
 * load to decide.
 */
export function selectionsForCenter(
  form: { default_center_id: string; default_space_id: string; default_trainer_membership_id: string },
  centerId: string,
  spaces: ReadonlyArray<{ id: number; center_id: number }>,
  trainerIds: ReadonlyArray<number> | null,
): { default_center_id: string; default_space_id: string; default_trainer_membership_id: string } {
  if (!centerId) return { ...form, default_center_id: '' };
  const space = form.default_space_id
    && spaces.some((s) => String(s.id) === form.default_space_id && String(s.center_id) === centerId)
    ? form.default_space_id : '';
  const trainer = form.default_trainer_membership_id
    && (trainerIds === null || trainerIds.some((id) => String(id) === form.default_trainer_membership_id))
    ? form.default_trainer_membership_id : '';
  return { default_center_id: centerId, default_space_id: space, default_trainer_membership_id: trainer };
}

/**
 * #4556: the colour an Activity's colour picker shows when the activity has
 * none, and the colour a new activity starts with. The New form used to show
 * this swatch while holding an empty value, so an activity saved without
 * touching the picker was stored with no colour (the Calendar painted it with
 * the theme's event colour) while its Edit form showed this blue. A new
 * activity now starts with it as its value, so what the form shows is what is
 * saved; an explicit pick replaces it as before.
 */
export const DEFAULT_ACTIVITY_COLOR = '#3b82f6';

/** What a colour picker displays for a stored colour: the colour itself, or the default when there is none. */
export function activityColorSwatch(color: string | null | undefined): string {
  return color || DEFAULT_ACTIVITY_COLOR;
}

/** The fields a fresh New-activity form opens with (#4556: the colour is the displayed default, not empty). */
export function newActivityFormDefaults() {
  return {
    duration_minutes: '',
    buffer_minutes: '0',
    max_capacity: '',
    color: DEFAULT_ACTIVITY_COLOR,
    location_type: 'physical' as const,
  };
}
