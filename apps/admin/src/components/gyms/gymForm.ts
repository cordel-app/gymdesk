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

export type GymContactField =
  | 'contact_first_name' | 'contact_last_name' | 'contact_tax_id' | 'contact_phone'
  | 'contact_address' | 'contact_address_line2' | 'contact_postal_code' | 'contact_city'
  | 'contact_region' | 'contact_country_code';

/** The Contact Person section, in display order (#3931 §2). */
export const GYM_CONTACT_LAYOUT: readonly { key: GymContactField; required: boolean; full?: boolean }[] = [
  { key: 'contact_first_name', required: true },
  { key: 'contact_last_name', required: true },
  { key: 'contact_tax_id', required: true },
  { key: 'contact_phone', required: true },
  { key: 'contact_address', required: false, full: true },
  { key: 'contact_address_line2', required: false, full: true },
  { key: 'contact_postal_code', required: false },
  { key: 'contact_city', required: false },
  { key: 'contact_country_code', required: false },
  { key: 'contact_region', required: false },
];

export type GymContactValues = Record<GymContactField, string>;

export interface GymFormValues {
  name: string;
  description: string;
  payment_provider_id: number | null;
  contact: GymContactValues;
  fiscal: TaxProfileForm;
}

/** A field of the form an error can be reported against. */
export type GymFormField = 'name' | 'payment_provider_id' | GymContactField | keyof TaxProfileForm;

const EMPTY_TAX_PROFILE: TaxProfile = {
  legal_name: null, country_code: null, tax_id_type: null, cif: null, fiscal_address: null,
  fiscal_address_line2: null, fiscal_postal_code: null, fiscal_city: null, fiscal_region: null,
  tax_registration_date: null,
};

type GymRowLike = Partial<Record<GymContactField, string | null>> & Partial<TaxProfile> & {
  name?: string;
  description?: string | null;
  payment_provider_id?: number | null;
};

export function emptyGymForm(paymentProviderId: number | null): GymFormValues {
  return gymToForm({}, paymentProviderId);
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
    contact,
    fiscal: toTaxProfileForm(profile),
  };
}

/**
 * The required fields left empty, each reported against its own field so the
 * form can say so beside it (#3931 §3).
 */
export function gymFormErrors(f: GymFormValues): Partial<Record<GymFormField, 'error_field_required'>> {
  const errors: Partial<Record<GymFormField, 'error_field_required'>> = {};
  if (f.name.trim() === '') errors.name = 'error_field_required';
  if (!f.payment_provider_id) errors.payment_provider_id = 'error_field_required';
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
 * a copy rather than a link, so editing the fiscal address afterwards leaves the
 * contact untouched (#3931 §5.4–5.5). A contact country the fiscal list does not
 * offer is not copied.
 */
export function copyContactToFiscal(f: GymFormValues, options: TaxProfileOptions | null): GymFormValues {
  const c = f.contact;
  let fiscal: TaxProfileForm = {
    ...f.fiscal,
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

/** The general, contact and fiscal fields one `POST`/`PUT` sends; blank clears. */
export function toGymPayload(f: GymFormValues): Record<string, unknown> {
  const contact: Record<string, string | null> = {};
  for (const { key } of GYM_CONTACT_LAYOUT) contact[key] = f.contact[key].trim() === '' ? null : f.contact[key].trim();
  return {
    name: f.name.trim(),
    description: f.description.trim() || null,
    payment_provider_id: f.payment_provider_id,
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
