/**
 * #4788 — a Member's personal data is asked for only once their email is known to
 * be theirs, or when staff choose to enter it anyway.
 *
 * Until the Member has signed in, whoever receives the invitation may be somebody
 * else (a misspelled address), so the Add form leaves these fields out and the Edit
 * form shows them read-only, both behind one button and its notice. It is a rule of
 * the screens: the API accepts the fields as before.
 *
 * Pure — no React, no t(), no fetch.
 */
import { MEMBER_ADD_PROFILE_FIELDS, type MemberEditableFieldKey, type MemberProfile } from './memberProfile';

/** Every editable Profile field but the name. The Member's photo goes with them. */
export const PERSONAL_DATA_FIELD_KEYS: readonly MemberEditableFieldKey[] = MEMBER_ADD_PROFILE_FIELDS.map((f) => f.key);

export function isPersonalDataField(key: MemberEditableFieldKey): boolean {
  return PERSONAL_DATA_FIELD_KEYS.includes(key);
}

/** Closed until the Member has signed in: a linked login is an address they opened. */
export function personalDataNeedsNotice(member: { clerk_user_id?: string | null }): boolean {
  return !member.clerk_user_id;
}

/**
 * Whether the invitation would show personal data to whoever opens it. The staff's
 * notes and the Health notes do not count: the Members App never receives them (#4781, #4786).
 */
export function invitationShowsPersonalData(member: Partial<MemberProfile>): boolean {
  return !!member.image_url
    || PERSONAL_DATA_FIELD_KEYS.some((key) => key !== 'notes' && key !== 'health_notes' && !!member[key]?.trim());
}
