// #4191 — the gym's Terms & Conditions in the Members App payment consent.
//
// Pure — no React, no `t()`. The API already reports `terms_conditions_url`
// through `storedTermsConditionsUrl()` (#4192: a valid absolute http(s) URL,
// else null), so this module only re-checks the shape defensively before the
// app links to it, and decides which locale key the consent shows. Nothing here
// invents a URL: a gym with none configured gets no link and no way to consent.

import { DEFAULT_GYM_FORMAT, formatGymAmount } from './gymFormat';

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

/**
 * #4426 — the amount the consent states for the payment being authorised now:
 * the pending payment's own amount, always with two decimals, in the gym's
 * number format (`12,00` / `12.00`). The `€` sign is the locale sentence's.
 * `null` (no amount known) reads `—`, never `0,00`.
 */
export function paymentConsentAmount(amount: number | null | undefined, numberFormat: string = 'comma_decimal'): string {
  if (amount == null || !Number.isFinite(amount)) return '—';
  // The gym's one amount formatter (#1246), without its currency symbol: the
  // `€` is part of the locale sentence.
  return formatGymAmount(amount, { ...DEFAULT_GYM_FORMAT, number_format: numberFormat, currency: '' }).trimEnd();
}
