// #4191 — the gym's Terms & Conditions in the Members App payment consent.
//
// Pure — no React, no `t()`. The API already reports `terms_conditions_url`
// through `storedTermsConditionsUrl()` (#4192: a valid absolute http(s) URL,
// else null), so this module only re-checks the shape defensively before the
// app links to it, and decides which locale key the consent shows. Nothing here
// invents a URL: a gym with none configured gets no link and no way to consent.

/** The URL the consent links to, or `null` when the gym has none usable. */
export function paymentTermsUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (value === '' || value !== raw || /\s/.test(value)) return null;
  try {
    const url = new URL(value);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '' ? value : null;
  } catch {
    return null;
  }
}

/** Whether the member may consent and continue: only with the gym's terms to read. */
export function canConsentToPayment(termsUrl: string | null, checked: boolean): boolean {
  return termsUrl !== null && checked;
}

/** The consent checkbox's locale key (`payment_consent` namespace). */
export function paymentConsentCheckboxKey(recurring: boolean): 'checkbox' | 'checkbox_once' {
  return recurring ? 'checkbox' : 'checkbox_once';
}
