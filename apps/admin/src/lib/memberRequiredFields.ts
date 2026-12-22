/**
 * #4710 — the Member fields staff must fill in, as `POST` / `PUT /members` enforce
 * them. The Add and Edit forms both mark a label and refuse to save from this one
 * list, so a field cannot be marked without being checked. The API decides
 * (`STAFF_MEMBER_REQUIRED_FIELDS`): `member-required-fields.unit.test.ts` fails if
 * the two differ, and `members.test.ts` checks the API enforces exactly those. (The Default Center is required only where the
 * form asks for one: `defaultCenterRequired()` in `members/memberLocation.ts`.)
 */
export const MEMBER_REQUIRED_FIELDS = ['first_name', 'email'] as const;

export function isMemberFieldRequired(key: string): boolean {
  return (MEMBER_REQUIRED_FIELDS as readonly string[]).includes(key);
}

/**
 * The required fields a form leaves blank. A field the form does not hold is not
 * its to check: the Edit form shows the Email read-only and never submits it.
 */
export function missingMemberFields(form: Record<string, string>): string[] {
  return MEMBER_REQUIRED_FIELDS.filter((key) => key in form && form[key].trim().length === 0);
}

/** A form label with the app's required marker; the translations never carry it. */
export function requiredLabel(text: string, required: boolean): string {
  return required ? `${text} *` : text;
}
