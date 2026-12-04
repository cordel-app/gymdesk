// #3931 — a gym's Contact Person and contact address (migration 536).
//
// Pure — no DB, no HTTP. The one place that decides which contact fields exist,
// which are required, and how a request's values are judged: absent keeps the
// stored value, `null` / `''` clears it, anything malformed is a 400 and never a
// coercion. The contact country reuses the fiscal country list
// (`TAX_COUNTRIES`, `domain/taxProfile.ts`) so the form can copy the contact
// address onto the fiscal address.

import { TAX_COUNTRIES, normalizeTaxId } from './taxProfile';

export interface GymContact {
  contact_first_name: string | null;
  contact_last_name: string | null;
  contact_tax_id: string | null;
  contact_phone: string | null;
  contact_address: string | null;
  contact_address_line2: string | null;
  contact_postal_code: string | null;
  contact_city: string | null;
  contact_region: string | null;
  contact_country_code: string | null;
}

export const GYM_CONTACT_FIELDS: readonly (keyof GymContact)[] = [
  'contact_first_name', 'contact_last_name', 'contact_tax_id', 'contact_phone',
  'contact_address', 'contact_address_line2', 'contact_postal_code', 'contact_city',
  'contact_region', 'contact_country_code',
];

/** The contact fields a gym must hold once its contact is given (#3931 §2). */
export const REQUIRED_GYM_CONTACT_FIELDS: readonly (keyof GymContact)[] = [
  'contact_first_name', 'contact_last_name', 'contact_tax_id', 'contact_phone',
];

export const EMPTY_GYM_CONTACT: GymContact = Object.fromEntries(
  GYM_CONTACT_FIELDS.map((k) => [k, null]),
) as unknown as GymContact;

const MAX_LENGTH: Record<keyof GymContact, number> = {
  contact_first_name: 100,
  contact_last_name: 100,
  contact_tax_id: 20,
  contact_phone: 30,
  contact_address: 500,
  contact_address_line2: 255,
  contact_postal_code: 20,
  contact_city: 100,
  contact_region: 100,
  contact_country_code: 2,
};

const PHONE_PATTERN = /^\+?[0-9 ()-]{6,30}$/;
const TAX_ID_PATTERN = /^[0-9A-Z]{1,20}$/;

export type GymContactParse =
  | { ok: true; changes: Partial<GymContact> }
  | { ok: false; error: string };

/** Whether the body mentions any contact field at all. */
export function mentionsGymContact(body: unknown): boolean {
  const b = (body ?? {}) as Record<string, unknown>;
  return GYM_CONTACT_FIELDS.some((k) => b[k] !== undefined);
}

/**
 * Judges a body's contact fields against the stored ones. When `requireComplete`
 * is set, the resulting contact must hold every required field — a new gym's
 * contact, or an edit that names its contact at all.
 */
export function parseGymContactInput(
  body: unknown,
  stored: GymContact,
  opts: { requireComplete: boolean },
): GymContactParse {
  const b = (body ?? {}) as Record<string, unknown>;
  const changes: Partial<GymContact> = {};

  for (const key of GYM_CONTACT_FIELDS) {
    const raw = b[key];
    if (raw === undefined) continue;
    if (raw === null) { changes[key] = null; continue; }
    if (typeof raw !== 'string') return { ok: false, error: `${key} is invalid` };
    let value = raw.trim();
    if (value === '') { changes[key] = null; continue; }
    if (key === 'contact_tax_id') {
      value = normalizeTaxId(value);
      if (!TAX_ID_PATTERN.test(value)) return { ok: false, error: 'contact_tax_id is invalid' };
    } else if (key === 'contact_phone') {
      if (!PHONE_PATTERN.test(value)) return { ok: false, error: 'contact_phone is invalid' };
    } else if (key === 'contact_country_code') {
      value = value.toUpperCase();
      if (!(TAX_COUNTRIES as readonly string[]).includes(value)) return { ok: false, error: 'contact_country_code is invalid' };
    }
    if (value.length > MAX_LENGTH[key]) return { ok: false, error: `${key} is too long` };
    changes[key] = value;
  }

  if (opts.requireComplete) {
    const next: GymContact = { ...stored, ...changes };
    for (const key of REQUIRED_GYM_CONTACT_FIELDS) {
      if (next[key] == null) return { ok: false, error: `${key} is required` };
    }
  }
  return { ok: true, changes };
}
