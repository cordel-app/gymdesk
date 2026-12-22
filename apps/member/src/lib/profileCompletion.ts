// #4451 stage 4 — when the Members App holds a page behind the profile
// completion form. Which fields are required is the API's decision
// (`profile_missing_fields` on `GET /me/profile`); this only decides whether
// to show the form for the current screen.

/** Route segments that never wait for the form: signing in, linking, and a payment's return pages. */
const EXEMPT_SEGMENTS = new Set(['sign-in', 'link', 'payment']);

export interface ProfileCompletionGateInput {
  missingFields: readonly string[] | null | undefined;
  /** A superadmin impersonating a Member sees the app as it is, never this form. */
  isImpersonating: boolean;
  /** A bare superadmin supporting the gym has no Member profile to complete. */
  supportMode: boolean;
  /** `/{locale}/...` */
  pathname: string | null | undefined;
}

export function needsProfileCompletion(input: ProfileCompletionGateInput): boolean {
  if (input.isImpersonating || input.supportMode) return false;
  if (!input.missingFields || input.missingFields.length === 0) return false;
  const section = (input.pathname ?? '/').split('/').filter(Boolean)[1];
  return !(section && EXEMPT_SEGMENTS.has(section));
}

/**
 * The fields the completion form marks with `*` and refuses to send empty, from
 * the one list. The API decides them (`api/src/domain/memberProfileCompletion.ts`);
 * `api/src/test/member-required-fields.unit.test.ts` fails if the two differ (#4710).
 */
export const PROFILE_REQUIRED_FIELDS = ['first_name', 'email', 'phone', 'nif_nie_passport', 'gender'] as const;

export function isProfileFieldRequired(key: string): boolean {
  return (PROFILE_REQUIRED_FIELDS as readonly string[]).includes(key);
}

/** The required fields the form's values leave blank. A field the form has no value for (Email) is not its to check. */
export function emptyRequiredProfileFields<K extends string>(values: Record<K, string>): K[] {
  return (Object.keys(values) as K[]).filter((key) => isProfileFieldRequired(key) && values[key].trim().length === 0);
}

/** The values the API accepts for Gender, in the order the form offers them. */
export const PROFILE_GENDER_OPTIONS = ['Man', 'Woman', 'Other'] as const;
