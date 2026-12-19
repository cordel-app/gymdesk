// #3931 — the pure half of Cordel → Gyms' one Gym form, used by Add gym and by
// `⋮ → Edit`: the fields of each section, which are required, the row → form
// mapping, the client-side check (the API stays the authority: `POST`/`PUT
// /platform/gyms`, `api/src/domain/gymContact.ts` and `domain/taxProfile.ts`),
// the "Copy contact information" step and the payload. The fiscal fields are the
// Tax Profile's own declaration (`TAX_PROFILE_LAYOUT`), never a second list.

import {
  TAX_PROFILE_LAYOUT,
  toTaxProfileForm,
  toTaxProfilePayload,
  withCountry,
  type TaxProfile,
  type TaxProfileForm,
  type TaxProfileOptions,
} from '@/app/[locale]/tax-compliance/taxComplianceView';
import { termsConditionsUrlError } from '@/lib/termsConditionsUrl';

export type GymContactField =
  | 'contact_first_name' | 'contact_last_name' | 'contact_tax_id' | 'contact_phone'
  | 'contact_address' | 'contact_address_line2' | 'contact_postal_code' | 'contact_city'
  | 'contact_region' | 'contact_country_code';

/**
 * The Contact Person section, in display order (#3931 §2). The entries marked
 * `addressRow` end the section in one row — Postal code | City | Region |
 * Country — the shape the fiscal address takes too (#3949 §1).
 */
export const GYM_CONTACT_LAYOUT: readonly { key: GymContactField; required: boolean; full?: boolean; addressRow?: boolean }[] = [
  { key: 'contact_first_name', required: true },
  { key: 'contact_last_name', required: true },
  { key: 'contact_tax_id', required: true },
  { key: 'contact_phone', required: true },
  { key: 'contact_address', required: false, full: true },
  { key: 'contact_address_line2', required: false, full: true },
  { key: 'contact_postal_code', required: false, addressRow: true },
  { key: 'contact_city', required: false, addressRow: true },
  { key: 'contact_region', required: false, addressRow: true },
  { key: 'contact_country_code', required: false, addressRow: true },
];

/** The identification type a new gym's fiscal profile starts with (#3949 §4). */
export const DEFAULT_NEW_GYM_TAX_ID_TYPE = 'nif';

/** The country every country selector of the Gym form offers first (#3949 §4). */
export const PREFERRED_COUNTRY = 'ES';

/**
 * A country selector's options: the preferred country first, then a separator,
 * then the others in the order they arrive (#3949 §4). With no preferred
 * country among them, the list is returned as it came and has no separator.
 */
export function orderCountryOptions<T extends { c: string }>(countries: readonly T[]): { first: T | null; rest: T[] } {
  const first = countries.find((x) => x.c === PREFERRED_COUNTRY) ?? null;
  return { first, rest: countries.filter((x) => x !== first) };
}

export type GymContactValues = Record<GymContactField, string>;

export interface GymFormValues {
  name: string;
  description: string;
  payment_provider_id: number | null;
  /** #4192: the gym's Terms & Conditions URL. */
  terms_conditions_url: string;
  /** #4629: the gym's own native app (Bundle ID / package name) and its URL scheme. */
  mobile_app_id: string;
  mobile_app_scheme: string;
  contact: GymContactValues;
  fiscal: TaxProfileForm;
}

/** A field of the form an error can be reported against. */
export type GymFormField = 'name' | 'payment_provider_id' | 'terms_conditions_url' | GymContactField | keyof TaxProfileForm;

export type GymFormError = 'error_field_required' | 'error_terms_conditions_url_invalid';

const EMPTY_TAX_PROFILE: TaxProfile = {
  legal_name: null, country_code: null, tax_id_type: null, cif: null, fiscal_address: null,
  fiscal_address_line2: null, fiscal_postal_code: null, fiscal_city: null, fiscal_region: null,
  tax_registration_date: null,
};

type GymRowLike = Partial<Record<GymContactField, string | null>> & Partial<TaxProfile> & {
  name?: string;
  description?: string | null;
  payment_provider_id?: number | null;
  terms_conditions_url?: string | null;
  mobile_app_id?: string | null;
  mobile_app_scheme?: string | null;
};

/** A new gym's form: blank, but its fiscal profile names NIF (#3949 §4). */
export function emptyGymForm(paymentProviderId: number | null): GymFormValues {
  const f = gymToForm({}, paymentProviderId);
  return { ...f, fiscal: { ...f.fiscal, tax_id_type: DEFAULT_NEW_GYM_TAX_ID_TYPE } };
}

/** Seeds the form from a gym row (Edit) or from nothing (Add). */
export function gymToForm(gym: GymRowLike, paymentProviderId: number | null): GymFormValues {
  const contact = {} as GymContactValues;
  for (const { key } of GYM_CONTACT_LAYOUT) contact[key] = gym[key] ?? '';
  const profile = {} as TaxProfile;
  for (const { key } of TAX_PROFILE_LAYOUT) (profile as any)[key] = gym[key] ?? EMPTY_TAX_PROFILE[key];
  return {
    name: gym.name ?? '',
    description: gym.description ?? '',
    payment_provider_id: paymentProviderId,
    terms_conditions_url: gym.terms_conditions_url ?? '',
    mobile_app_id: gym.mobile_app_id ?? '',
    mobile_app_scheme: gym.mobile_app_scheme ?? '',
    contact,
    fiscal: toTaxProfileForm(profile),
  };
}

/**
 * The required fields left empty, each reported against its own field so the
 * form can say so beside it (#3931 §3). The Terms & Conditions URL (#4192) is
 * required for a new gym and for one that already has one on file
 * (`requireTermsUrl`); a gym created before #4192 may be edited without one.
 */
export function gymFormErrors(
  f: GymFormValues,
  opts: { requireTermsUrl: boolean } = { requireTermsUrl: true },
): Partial<Record<GymFormField, GymFormError>> {
  const errors: Partial<Record<GymFormField, GymFormError>> = {};
  if (f.name.trim() === '') errors.name = 'error_field_required';
  if (!f.payment_provider_id) errors.payment_provider_id = 'error_field_required';
  const termsError = termsConditionsUrlError(f.terms_conditions_url, opts.requireTermsUrl);
  if (termsError) errors.terms_conditions_url = termsError;
  for (const { key, required } of GYM_CONTACT_LAYOUT) {
    if (required && f.contact[key].trim() === '') errors[key] = 'error_field_required';
  }
  for (const { key, required } of TAX_PROFILE_LAYOUT) {
    if (required && f.fiscal[key].trim() === '') errors[key] = 'error_field_required';
  }
  return errors;
}

/**
 * "Copy contact information": the contact address becomes the fiscal address,
 * the contact's NIF the fiscal Tax ID and their full name the Legal name — a
 * copy rather than a link, so editing either side afterwards leaves the other
 * untouched (#3931 §5.4–5.5, #3949 §3). A contact country the fiscal list does
 * not offer is not copied.
 */
export function copyContactToFiscal(f: GymFormValues, options: TaxProfileOptions | null): GymFormValues {
  const c = f.contact;
  let fiscal: TaxProfileForm = {
    ...f.fiscal,
    legal_name: [c.contact_first_name.trim(), c.contact_last_name.trim()].filter(Boolean).join(' '),
    cif: c.contact_tax_id,
    fiscal_address: c.contact_address,
    fiscal_address_line2: c.contact_address_line2,
    fiscal_postal_code: c.contact_postal_code,
    fiscal_city: c.contact_city,
    fiscal_region: c.contact_region,
  };
  if (c.contact_country_code && (options?.countries ?? []).includes(c.contact_country_code)) {
    fiscal = withCountry(fiscal, c.contact_country_code, options);
  }
  return { ...f, fiscal };
}

/**
 * The general, contact and fiscal fields one `POST`/`PUT` sends; blank clears.
 * A blank Terms & Conditions URL is not sent (it keeps what is stored: the API
 * never clears one, #4192).
 */
export function toGymPayload(f: GymFormValues): Record<string, unknown> {
  const contact: Record<string, string | null> = {};
  for (const { key } of GYM_CONTACT_LAYOUT) contact[key] = f.contact[key].trim() === '' ? null : f.contact[key].trim();
  return {
    name: f.name.trim(),
    description: f.description.trim() || null,
    payment_provider_id: f.payment_provider_id,
    ...(f.terms_conditions_url.trim() !== '' ? { terms_conditions_url: f.terms_conditions_url.trim() } : {}),
    // #4629: blank clears (the gym has no app of its own); the API judges the format.
    mobile_app_id: f.mobile_app_id.trim() || null,
    mobile_app_scheme: f.mobile_app_scheme.trim() || null,
    ...contact,
    ...toTaxProfilePayload(f.fiscal),
  };
}

/**
 * Which word names the region of an address in the chosen country (#3931 §3:
 * country-dependent fields adapt). The value stays free text.
 */
export function regionLabelKey(country: string): string {
  if (country === 'ES' || country === 'IT') return 'label_region_province';
  if (country === 'CH') return 'label_region_canton';
  if (country === 'DE' || country === 'AT') return 'label_region_state';
  return 'label_region';
}

/**
 * #4629: the locale key (`system_gyms.*`) for a gym save the API refused with a
 * code, or null to show the API's own message. The rule lives in the API
 * (`api/src/domain/gymMobileApp.ts`); this only says it in the operator's language.
 */
export type GymSaveErrorKey =
  | 'error_invalid_mobile_app_id'
  | 'error_invalid_mobile_app_scheme'
  | 'error_mobile_app_id_taken';

const GYM_SAVE_ERROR_KEYS: Record<string, GymSaveErrorKey> = {
  invalid_mobile_app_id: 'error_invalid_mobile_app_id',
  invalid_mobile_app_scheme: 'error_invalid_mobile_app_scheme',
  mobile_app_id_taken: 'error_mobile_app_id_taken',
};

export function gymSaveErrorKey(code: unknown): GymSaveErrorKey | null {
  return typeof code === 'string' && Object.hasOwn(GYM_SAVE_ERROR_KEYS, code) ? GYM_SAVE_ERROR_KEYS[code] : null;
}
