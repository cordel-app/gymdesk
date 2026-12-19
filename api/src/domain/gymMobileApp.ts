// #4629 — a gym's own native app (stage 2 of docs/mobile-app.md: one app per
// gym, a configuration of the generic shell, never a fork).
//
// Pure — no DB, no HTTP. The one place that decides:
//   - what a gym's app id (`gyms.mobile_app_id`, the Bundle ID / package name)
//     and its custom URL scheme (`gyms.mobile_app_scheme`) may be, and how a
//     request's value is judged: absent keeps what is stored, `null` or a blank
//     string clears it, anything else that is not well-formed is a 400 and
//     never a coercion;
//   - which header a native shell names itself with, and how its value is read;
//   - when a request made from a gym's own app is refused because it names
//     another gym.
//
// An app id no gym holds (the generic Cordel Fitness app, a dev build) maps to
// nothing and changes nothing: the lock applies only to an app a gym owns.

/** The header the Members App sends when it runs inside a native shell. */
export const MOBILE_APP_HEADER = 'x-mobile-app-id';

export const MOBILE_APP_ID_MAX_LENGTH = 155;
export const MOBILE_APP_SCHEME_MAX_LENGTH = 64;

// Reverse-domain identifier: at least two segments, each starting with a
// letter, letters, digits and underscores only. It is the intersection of what
// Apple (Bundle ID) and Google (application id) accept, because one app id
// names the app in both stores.
const APP_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;
// RFC 3986 scheme, lowercase only (iOS and Android compare schemes lowercase).
const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*$/;

export function isValidMobileAppId(value: unknown): value is string {
  return typeof value === 'string'
    && value.length <= MOBILE_APP_ID_MAX_LENGTH
    && APP_ID_PATTERN.test(value);
}

export function isValidMobileAppScheme(value: unknown): value is string {
  return typeof value === 'string'
    && value.length <= MOBILE_APP_SCHEME_MAX_LENGTH
    && SCHEME_PATTERN.test(value);
}

export type MobileAppFieldParse =
  | { ok: true; value: string | null | undefined }
  | { ok: false; error: string; code: MobileAppFieldErrorCode };

/** What a 400 names, so the admin form can say it in the operator's language. */
export type MobileAppFieldErrorCode = 'invalid_mobile_app_id' | 'invalid_mobile_app_scheme';

function parseField(
  raw: unknown,
  field: string,
  valid: (v: unknown) => v is string,
  shape: string,
  code: MobileAppFieldErrorCode,
): MobileAppFieldParse {
  if (raw === undefined) return { ok: true, value: undefined };
  if (raw === null) return { ok: true, value: null };
  if (typeof raw !== 'string') return { ok: false, error: `${field} must be a string`, code };
  const trimmed = raw.trim();
  if (trimmed === '') return { ok: true, value: null };
  if (!valid(trimmed)) return { ok: false, error: `${field} must be ${shape}`, code };
  return { ok: true, value: trimmed };
}

/** Judges a request's `mobile_app_id`. `undefined` = not mentioned (keep). */
export function parseMobileAppIdInput(raw: unknown): MobileAppFieldParse {
  return parseField(
    raw,
    'mobile_app_id',
    isValidMobileAppId,
    `a reverse-domain app id such as com.example.app (at most ${MOBILE_APP_ID_MAX_LENGTH} characters)`,
    'invalid_mobile_app_id',
  );
}

/** Judges a request's `mobile_app_scheme`. `undefined` = not mentioned (keep). */
export function parseMobileAppSchemeInput(raw: unknown): MobileAppFieldParse {
  return parseField(
    raw,
    'mobile_app_scheme',
    isValidMobileAppScheme,
    `a lowercase URL scheme such as com.example.app (at most ${MOBILE_APP_SCHEME_MAX_LENGTH} characters)`,
    'invalid_mobile_app_scheme',
  );
}

/**
 * The app id a request names, or null when it names none or one that cannot be
 * an app id (a malformed header is treated as no header: it can match no gym).
 */
export function requestMobileAppId(header: unknown): string | null {
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return isValidMobileAppId(trimmed) ? trimmed : null;
}

export const MOBILE_APP_GYM_MISMATCH_CODE = 'mobile_app_gym_mismatch';

/**
 * Whether a request from a gym's own app must be refused: the app belongs to
 * `appGymId` and the request names another gym. An unmapped app (`appGymId`
 * null) is never refused.
 */
export function isMobileAppGymMismatch(appGymId: string | null, requestedGymId: string): boolean {
  return appGymId !== null && appGymId !== requestedGymId;
}

export function mobileAppGymMismatchBody() {
  return {
    error: 'This app belongs to another gym',
    code: MOBILE_APP_GYM_MISMATCH_CODE,
  };
}
