// #4192 — the Admin's mirror of `api/src/domain/gymTermsConditionsUrl.ts`: what a
// valid Terms & Conditions URL is, so a form can say so beside the field before
// it saves. The API judges it again and stays the authority.

export const TERMS_CONDITIONS_URL_MAX_LENGTH = 2048;

/** An absolute `http:` / `https:` URL with a host, no whitespace, ≤ 2048 characters. */
export function isValidTermsConditionsUrl(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > TERMS_CONDITIONS_URL_MAX_LENGTH || /\s/.test(trimmed)) return false;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return false;
  }
  return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '';
}

/**
 * The error key a Terms & Conditions URL field shows, or null. A blank value is
 * an error only where the URL is required (a new gym, or one that already has
 * terms on file — a URL is replaced, never cleared).
 */
export function termsConditionsUrlError(
  value: string,
  required: boolean,
): 'error_field_required' | 'error_terms_conditions_url_invalid' | null {
  if (value.trim() === '') return required ? 'error_field_required' : null;
  return isValidTermsConditionsUrl(value) ? null : 'error_terms_conditions_url_invalid';
}
