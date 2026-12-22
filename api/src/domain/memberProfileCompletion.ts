/**
 * #4451 stage 4 — the personal fields a Member must hold before the Members App
 * lets them in, and how the Member's own completion of them is judged.
 *
 * This module is the one place that decides which fields are required. The
 * Members App reads the answer (`profile_missing_fields` on `GET /me/profile`)
 * and never re-derives it; `PUT /me/profile/completion` and `PATCH /me/profile`
 * refuse a body that would leave one of them empty, so the rule cannot be
 * bypassed by calling the API directly. Staff-side Member create/edit is not
 * held to it (#4451 §4: staff behaviour is unchanged). Pure: no SQL, no I/O.
 *
 * - **Email** is the Member's Clerk sign-in identity: it is required but never
 *   written here (only staff change a Member's email).
 * - **Password** is not a profile field: Clerk's own sign-up asks for it when
 *   the account is created, and Gymdesk never stores one.
 * - **Emergency contact** is one free-text column (`members.emergency_contact`)
 *   and is optional (#4710): the form offers it, an empty value is stored as
 *   NULL, and a body that does not mention it keeps what is stored.
 * - **NIF/NIE/Passport** is validated by `validateDocumentId()`, the rule staff
 *   forms already use; **Gender** is one of the values the staff dropdown stores.
 * - **Phone** has no format rule anywhere in the product, so only presence and
 *   the column's length are checked.
 */
import { validateDocumentId } from './documentId';
import { parseMemberNameInput, type MemberName } from './memberName';

export const MEMBER_PROFILE_REQUIRED_FIELDS = [
  'email',
  'phone',
  'nif_nie_passport',
  'gender',
] as const;

export type MemberProfileRequiredField = (typeof MEMBER_PROFILE_REQUIRED_FIELDS)[number];

/**
 * #4710 — what staff must give to create a Member (`POST /members`); far less than
 * the Member's own list above. The Admin forms mark and check the same fields
 * (`apps/admin/src/lib/memberRequiredFields.ts`), held equal by a unit test.
 */
export const STAFF_MEMBER_REQUIRED_FIELDS = ['first_name', 'email'] as const;

/** The values the staff Gender dropdown stores (`apps/admin/.../memberProfile.ts`). */
export const MEMBER_GENDER_VALUES = ['Man', 'Woman', 'Other'] as const;

export const MEMBER_PHONE_MAX_LENGTH = 50;
export const MEMBER_EMERGENCY_CONTACT_MAX_LENGTH = 255;

function isBlank(value: unknown): boolean {
  return typeof value !== 'string' || value.trim().length === 0;
}

/**
 * The required fields a stored Member row still lacks, in a stable order.
 * A row written before the rule (a free-text gender, say) counts as holding a
 * value: only an empty field is missing.
 */
export function missingMemberProfileFields(row: Record<string, unknown>): MemberProfileRequiredField[] {
  return MEMBER_PROFILE_REQUIRED_FIELDS.filter((field) => isBlank(row[field]));
}

export interface MemberProfileCompletion {
  name: MemberName;
  phone: string;
  nif_nie_passport: string;
  gender: (typeof MEMBER_GENDER_VALUES)[number];
  /** `null` clears it; `undefined` (the body does not mention it) keeps what is stored. */
  emergency_contact: string | null | undefined;
}

export type MemberProfileCompletionRequiredField = 'first_name' | Exclude<MemberProfileRequiredField, 'email'>;
export type MemberProfileCompletionField = MemberProfileCompletionRequiredField | 'emergency_contact';

export type MemberProfileCompletionResult =
  | { ok: true; value: MemberProfileCompletion }
  | {
      ok: false;
      /** `missing`: required and absent; `invalid`: present but not acceptable. */
      code: 'missing' | 'invalid';
      fields: MemberProfileCompletionField[];
      error: string;
    };

function trimmedString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Judges the body of `PUT /me/profile/completion`. Every field the Member fills
 * in is required except Last Name and Emergency contact, which may be empty;
 * all missing fields are reported together so the form can mark each one.
 */
export function parseMemberProfileCompletion(body: Record<string, unknown>): MemberProfileCompletionResult {
  const missing: MemberProfileCompletionRequiredField[] = [];
  if (isBlank(body.first_name)) missing.push('first_name');
  const phone = trimmedString(body.phone);
  if (!phone) missing.push('phone');
  const document = trimmedString(body.nif_nie_passport);
  if (!document) missing.push('nif_nie_passport');
  const gender = trimmedString(body.gender);
  if (!gender) missing.push('gender');
  if (missing.length > 0) {
    return { ok: false, code: 'missing', fields: missing, error: `Required: ${missing.join(', ')}` };
  }

  const name = parseMemberNameInput({ first_name: body.first_name, last_name: body.last_name ?? '' });
  if (name.kind !== 'set') {
    return { ok: false, code: 'invalid', fields: ['first_name'], error: name.kind === 'error' ? name.error : 'first_name is required' };
  }
  if (phone!.length > MEMBER_PHONE_MAX_LENGTH) {
    return { ok: false, code: 'invalid', fields: ['phone'], error: `phone must be at most ${MEMBER_PHONE_MAX_LENGTH} characters` };
  }
  const doc = validateDocumentId(document);
  if (!doc.valid || !doc.normalized) {
    return { ok: false, code: 'invalid', fields: ['nif_nie_passport'], error: doc.message ?? 'nif_nie_passport is invalid' };
  }
  if (!(MEMBER_GENDER_VALUES as readonly string[]).includes(gender!)) {
    return { ok: false, code: 'invalid', fields: ['gender'], error: `gender must be one of ${MEMBER_GENDER_VALUES.join(', ')}` };
  }
  const rawEmergency = body.emergency_contact;
  if (rawEmergency !== undefined && rawEmergency !== null && typeof rawEmergency !== 'string') {
    return { ok: false, code: 'invalid', fields: ['emergency_contact'], error: 'emergency_contact must be a string' };
  }
  const emergency = rawEmergency === undefined ? undefined : trimmedString(rawEmergency);
  if (emergency && emergency.length > MEMBER_EMERGENCY_CONTACT_MAX_LENGTH) {
    return {
      ok: false, code: 'invalid', fields: ['emergency_contact'],
      error: `emergency_contact must be at most ${MEMBER_EMERGENCY_CONTACT_MAX_LENGTH} characters`,
    };
  }

  return {
    ok: true,
    value: {
      name: name.value,
      phone: phone!,
      nif_nie_passport: doc.normalized,
      gender: gender as MemberProfileCompletion['gender'],
      emergency_contact: emergency,
    },
  };
}
