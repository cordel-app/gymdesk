// #4192 — a gym's Terms & Conditions URL (`gyms.terms_conditions_url`,
// migration 556).
//
// Pure — no DB, no HTTP. The one place that decides what a valid Terms &
// Conditions URL is and how a request's value is judged: an absolute `http:` or
// `https:` URL with a host, at most 2048 characters. A value the request does
// not mention keeps what is stored; anything else that is not such a URL —
// blank, `null`, malformed, another scheme — is a 400 and never a coercion,
// because once a gym has terms on file they may be replaced, never removed.
// There is no default URL: a gym created before #4192 holds NULL until an
// administrator enters one in Gym Settings.

export const TERMS_CONDITIONS_URL_MAX_LENGTH = 2048;

/** Whether `value` is an absolute HTTP(S) URL the product may store and link to. */
export function isValidTermsConditionsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed === '' || trimmed !== value || trimmed.length > TERMS_CONDITIONS_URL_MAX_LENGTH) return false;
  if (/\s/.test(trimmed)) return false;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }
  return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '';
}

export type TermsConditionsUrlParse =
  | { ok: true; value: string | undefined }
  | { ok: false; error: string };

/**
 * Judges a request's `terms_conditions_url`. `value` is `undefined` when the
 * request did not mention it (keep the stored one); `required` refuses that
 * absence too (a new gym, #4192 §Setting).
 */
export function parseTermsConditionsUrlInput(
  raw: unknown,
  opts: { required: boolean },
): TermsConditionsUrlParse {
  if (raw === undefined) {
    return opts.required
      ? { ok: false, error: 'terms_conditions_url is required' }
      : { ok: true, value: undefined };
  }
  if (raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    return { ok: false, error: 'terms_conditions_url is required' };
  }
  const value = typeof raw === 'string' ? raw.trim() : raw;
  if (!isValidTermsConditionsUrl(value)) {
    return { ok: false, error: 'terms_conditions_url must be an absolute http or https URL' };
  }
  return { ok: true, value };
}

/** The stored value as reads report it: a valid URL, else null. */
export function storedTermsConditionsUrl(raw: unknown): string | null {
  return isValidTermsConditionsUrl(raw) ? raw : null;
}
