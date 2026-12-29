/**
 * #797 — one definition of the Member Profile fields.
 *
 * The expanded Member row shows the Profile read-only and `⋮ → Edit` edits it;
 * both are driven from the list below, so a field cannot be added to one and
 * forgotten in the other.
 *
 * #882 — and both render it through the same layout, `MemberProfileLayout`:
 * the field set, its order, its labels, its placeholders and its help text all
 * live here, so the two halves cannot be laid out differently either. What each
 * half still owns is the cell's contents — an `<input>` on one side, the
 * persisted value on the other.
 */
import { DEFAULT_GYM_FORMAT, formatGymDateOnly, type GymFormatSettings } from '@/lib/gymFormat';
export type MemberProfileFieldKey =
  | 'first_name'
  | 'last_name'
  | 'phone'
  | 'date_of_birth'
  | 'gender'
  | 'address'
  | 'emergency_contact'
  | 'nif_nie_passport'
  | 'notes'
  | 'health_notes'
  | 'new_member';

/**
 * #927 — a Profile field the system calculates. It is part of the Profile's one
 * field set (so both halves place it identically) but it is not part of the
 * Member's editable columns: it has no form value, it is never submitted, and
 * the layout renders it through its own callback so the Edit form cannot grow
 * an input for it. Declared as a union of its own rather than a boolean flag on
 * the spec alone, so the types below can subtract it.
 */
export type MemberCalculatedFieldKey = 'new_member';

export type MemberEditableFieldKey = Exclude<MemberProfileFieldKey, MemberCalculatedFieldKey>;

export interface MemberProfileFieldSpec {
  key: MemberProfileFieldKey;
  /** How the field reads when it is not being edited, inside the `members` namespace. */
  labelKey: string;
  /**
   * How the same field is labelled in the Edit form. Neither label carries a
   * required marker: the forms add it from `lib/memberRequiredFields.ts` (#4710),
   * the list they validate with.
   */
  editLabelKey: string;
  /** How the value reads: a date-only column, or free text that may wrap. */
  kind?: 'date' | 'multiline' | 'gender';
  /** Edit-form only: the input's placeholder. */
  placeholderKey?: string;
  /**
   * Edit-form only: the sentence under the input. #882 §3 — it explains how to
   * fill the field in, so it is never shown beside a value you cannot change.
   */
  helpKey?: string;
  /**
   * #927 §4 — the system calculates this field and nobody may change it. The
   * layout renders it through `renderCalculated` in *both* modes, so the Edit
   * form never sees it and the read-only view and the form show one value.
   */
  calculated?: true;
}

export const MEMBER_PROFILE_FIELDS: readonly MemberProfileFieldSpec[] = [
  // #4451 stage 2 — the Member's name is two fields, First Name and Last Name.
  // The composed full name (`members.name`, `First Last`) is the API's
  // (`domain/memberName.ts`), never assembled here; lists and headers show it.
  {
    key: 'first_name',
    labelKey: 'col_first_name',
    editLabelKey: 'label_first_name',
    placeholderKey: 'placeholder_first_name',
  },
  {
    key: 'last_name',
    labelKey: 'col_last_name',
    editLabelKey: 'label_last_name',
    placeholderKey: 'placeholder_last_name',
  },
  { key: 'phone', labelKey: 'label_phone', editLabelKey: 'label_phone', placeholderKey: 'placeholder_phone' },
  { key: 'date_of_birth', labelKey: 'label_date_of_birth', editLabelKey: 'label_date_of_birth', kind: 'date' },
  { key: 'gender', labelKey: 'label_gender', editLabelKey: 'label_gender', kind: 'gender' },
  { key: 'address', labelKey: 'label_address', editLabelKey: 'label_address', placeholderKey: 'placeholder_address' },
  {
    key: 'emergency_contact',
    labelKey: 'label_emergency_contact',
    editLabelKey: 'label_emergency_contact',
    placeholderKey: 'placeholder_emergency_contact',
  },
  {
    key: 'nif_nie_passport',
    labelKey: 'label_document',
    editLabelKey: 'label_document',
    placeholderKey: 'placeholder_document',
    helpKey: 'help_document',
  },
  {
    key: 'notes',
    labelKey: 'label_notes',
    editLabelKey: 'label_notes',
    kind: 'multiline',
    placeholderKey: 'placeholder_notes',
    helpKey: 'help_notes',
  },
  // #4786 — injuries, conditions and limitations. The API answers it only to the Gym
  // Manager, Personal Trainers and Nutritionists; for anybody else it is not drawn.
  {
    key: 'health_notes',
    labelKey: 'label_health_notes',
    editLabelKey: 'label_health_notes',
    kind: 'multiline',
    placeholderKey: 'placeholder_health_notes',
    helpKey: 'help_health_notes',
  },
  // #927 §1 — last in the Profile, as the ticket's layout shows it. One label
  // for both modes: the Edit form marks what it requires, and a value nobody
  // can supply is neither required nor optional.
  {
    key: 'new_member',
    labelKey: 'label_new_member',
    editLabelKey: 'label_new_member',
    calculated: true,
  },
];

/**
 * A spec the Edit form may render a control for. Narrowing the key is what lets
 * both halves index the Member (and the form values) by it: a calculated field
 * has no column and no form value, and it never reaches `renderField`.
 */
export interface MemberEditableFieldSpec extends MemberProfileFieldSpec {
  key: MemberEditableFieldKey;
}

/** The Profile's editable fields — everything the Edit form submits. */
export const MEMBER_EDITABLE_PROFILE_FIELDS: readonly MemberEditableFieldSpec[] =
  MEMBER_PROFILE_FIELDS.filter((f) => !f.calculated) as MemberEditableFieldSpec[];

/**
 * The persisted Profile, exactly as `GET /members` and `GET /members/:id` return
 * it. `name` is the composed full name the server writes beside the two name
 * fields (#4451) — read-only here, shown by lists and headers; every editable
 * field may come back null (an empty Last Name is stored as NULL).
 */
export type MemberProfile =
  { [K in MemberEditableFieldKey]: string | null }
  & { name: string }
  /**
   * #927 — calculated by the server on every read (`GET /members`,
   * `GET /members/:id`) from the Member's Membership history, so the Members
   * list, the Profile and the Promotion apply paths all answer with one rule.
   * There is no column and nothing to submit.
   */
  & { is_new_member: boolean }
  /**
   * #1374 — the Member's profile image as `GET /members` returns it (the R2
   * URL derived from `gyms/<prefix>/members/<id>-<name>.png`), and the
   * `modified_at` the preview is cache-busted on. Not a form value: it is
   * written by its own routes, never by the `PUT`.
   */
  & { image_url?: string | null; image_thumbnail_url?: string | null; modified_at?: string | null }
  /** #1367 — when staff welcomed the Member; null = still to welcome. Written by its own route. */
  & { welcomed_at?: string | null }
  /** #4787 — the Personal Trainers and Nutritionists named on the record; written as `assigned_staff_ids`. */
  & { assigned_staff?: { id: number; name: string; is_permanent?: boolean }[] };

/**
 * #4781 — the Profile fields the API did not give this reader. One it does not answer
 * (the document and the address, for a role that has no use for them) is absent
 * from the row, and is not drawn: an empty value would read as "not filled in".
 */
export function hiddenProfileFields(member: Partial<MemberProfile>): MemberProfileFieldKey[] {
  return MEMBER_PROFILE_FIELDS.filter((f) => !f.calculated && !(f.key in member)).map((f) => f.key);
}

/**
 * The same fields as form state: every value is a string, never null — and only
 * the editable ones, so a calculated field cannot be typed into or submitted.
 */
export type MemberEditFormValues = Record<MemberEditableFieldKey, string>;

export const emptyMemberEditForm: MemberEditFormValues = Object.fromEntries(
  MEMBER_EDITABLE_PROFILE_FIELDS.map((f) => [f.key, '']),
) as MemberEditFormValues;

/**
 * The persisted Member → the Edit form's values. `date_of_birth` comes back as a
 * full timestamp but `<input type="date">` only accepts `YYYY-MM-DD`.
 */
export function toMemberEditFormValues(member: MemberProfile): MemberEditFormValues {
  return {
    ...emptyMemberEditForm,
    ...(Object.fromEntries(
      MEMBER_EDITABLE_PROFILE_FIELDS.map((f) => {
        const key = f.key as MemberEditableFieldKey;
        return [key, f.kind === 'date' ? dateInputValue(member[key]) : member[key] ?? ''];
      }),
    ) as MemberEditFormValues),
  };
}

/** `2026-09-26T00:00:00.000Z` → `2026-09-26`; anything empty stays empty. */
export function dateInputValue(value: string | null | undefined): string {
  return value ? value.slice(0, 10) : '';
}

/**
 * A date-only column rendered for reading. Parsed field by field rather than
 * through `new Date(iso)`, which reads `1990-05-04` as UTC midnight and then
 * prints the 3rd of May for anyone west of Greenwich — wrong for a birth date.
 */
export function formatProfileDate(
  value: string | null | undefined,
  settings: GymFormatSettings = DEFAULT_GYM_FORMAT,
): string | null {
  const dateOnly = dateInputValue(value);
  if (!dateOnly) return null;
  const [y, m, d] = dateOnly.split('-').map(Number);
  if (!y || !m || !d) return dateOnly;
  return formatGymDateOnly(dateOnly, settings);
}

/**
 * #927 §1/§3 — the `New Member` status as a value beside the Profile's other
 * values, never as a control: there is nothing a staff member could tick it to.
 *
 * #960 — and that value is a compact `Yes` / `No` chip on the label's own line
 * rather than the ticked box #927 drew, which cost the Profile a whole row of
 * height for one boolean. Both keys are resolved here so neither half of the
 * card picks its own wording: `newMemberValueKey()` is what the chip reads, and
 * `newMemberAnnounceKey()` is the sentence a screen reader hears instead of a
 * bare "Yes" — the label beside the chip is not programmatically tied to it.
 */
export function newMemberValueKey(isNewMember: boolean): 'yes' | 'no' {
  return isNewMember ? 'yes' : 'no';
}

export function newMemberAnnounceKey(isNewMember: boolean): 'new_member_yes' | 'new_member_no' {
  return isNewMember ? 'new_member_yes' : 'new_member_no';
}

/**
 * #1236 — Gender is optional and picked from three options. The stored value is
 * the option's English word; a value written before the dropdown (free text) is
 * kept and shown as it is, so editing a Member never rewrites it.
 */
export const MEMBER_GENDER_OPTIONS = ['Man', 'Woman', 'Other'] as const;

export function memberGenderLabelKey(value: string | null | undefined): string | null {
  const v = value?.trim();
  if (v === 'Man') return 'gender_man';
  if (v === 'Woman') return 'gender_woman';
  if (v === 'Other') return 'gender_other';
  return null;
}

/**
 * #4026 — the editable Profile as a request body: blank text is `null`. One
 * builder for `PUT /members/:id` and `POST /members`, so creating a Member
 * submits exactly what editing one does. #4786: a `hidden` field — one the API does
 * not give this reader — is left out, so the server keeps what it holds.
 */
export function toMemberProfileBody(
  form: MemberEditFormValues,
  hidden: readonly MemberProfileFieldKey[] = [],
): Partial<Record<MemberEditableFieldKey, string | null>> {
  const body: Record<MemberEditableFieldKey, string | null> = {
    first_name: form.first_name.trim(),
    last_name: form.last_name.trim() || null,
    phone: form.phone.trim() || null,
    date_of_birth: form.date_of_birth || null,
    gender: form.gender || null,
    address: form.address.trim() || null,
    emergency_contact: form.emergency_contact.trim() || null,
    notes: form.notes.trim() || null,
    health_notes: form.health_notes.trim() || null,
    nif_nie_passport: form.nif_nie_passport.trim() || null,
  };
  return Object.fromEntries(
    Object.entries(body).filter(([key]) => !hidden.includes(key as MemberEditableFieldKey)),
  );
}

/** #4451 — the two fields a Member's name is made of; the Profile's first row. */
export const MEMBER_NAME_FIELD_KEYS: readonly MemberEditableFieldKey[] = ['first_name', 'last_name'];

/** #4451 — the Add Member form's name fields, ahead of the Email. */
export const MEMBER_ADD_NAME_FIELDS: readonly MemberEditableFieldSpec[] =
  MEMBER_EDITABLE_PROFILE_FIELDS.filter((f) => MEMBER_NAME_FIELD_KEYS.includes(f.key));

/** #4026 — the Add Member form's fields after the name and Email, in the Profile's order. */
export const MEMBER_ADD_PROFILE_FIELDS: readonly MemberEditableFieldSpec[] =
  MEMBER_EDITABLE_PROFILE_FIELDS.filter((f) => !MEMBER_NAME_FIELD_KEYS.includes(f.key));
