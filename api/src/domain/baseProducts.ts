/**
 * #1822 — Cordel → Base Products: the pure rules.
 *
 * A base product is a template in `base_products` (a global table, no
 * `gym_id`) a gym imports through `POST /products/import` (#1851, #4087).
 * It carries exactly the configuration `defaultGymProducts.ts` declares, so
 * the validation here reuses that vocabulary (`OFFERED_PRODUCT_FREQUENCIES`)
 * and adds no second accepted set. `DEFAULT_GYM_PRODUCTS` stays as the mirror
 * of migration 298's seed; the table is what gym creation reads.
 */

import { OFFERED_PRODUCT_FREQUENCIES, type OfferedProductFrequency } from './productFrequency';
import type { DefaultGymProduct } from './defaultGymProducts';
import { normalizeProductSharingType } from './productSharingType';

export const BASE_PRODUCT_TYPES = ['fee', 'sessions'] as const;
export const BASE_PRODUCT_STATUSES = ['active', 'inactive'] as const;
export const BASE_PRODUCT_ENROLLMENT_STATUSES = ['public', 'staff_only'] as const;

export const BASE_PRODUCT_TAX_BEHAVIORS = ['inclusive', 'exclusive'] as const;

export const MAX_NAME_LENGTH = 150;
export const MAX_DESCRIPTION_LENGTH = 500;
const MAX_TEXT_LENGTH = 20_000;
export const MAX_CHARGE_TYPE_CODE_LENGTH = 50;
/** #2393: the two values a Product's `sharing_type` may hold (Base and gym alike). */
export const PRODUCT_SHARING_TYPES = ['individual', 'shared'] as const;

const MAX_INT = 1_000_000;
const MAX_AMOUNT = 99_999_999.99;

export type BaseProductInput = {
  charge_type_code: string | null;
  name: string;
  type: (typeof BASE_PRODUCT_TYPES)[number];
  units: number | null;
  amount: number | null;
  billing_frequency: OfferedProductFrequency;
  status: (typeof BASE_PRODUCT_STATUSES)[number];
  enrollment_status: (typeof BASE_PRODUCT_ENROLLMENT_STATUSES)[number];
  mandatory: boolean;
  validity_days: number | null;
  one_time_purchase: boolean;
  sharing_type: (typeof PRODUCT_SHARING_TYPES)[number];
  one_per_member: boolean;
  description: string | null;
  notes: string | null;
  package_information: string | null;
  tax_behavior: (typeof BASE_PRODUCT_TAX_BEHAVIORS)[number];
};

export type BaseProductRow = {
  id: number;
  charge_type_code: string | null;
  name: string;
  type: string;
  units: number | null;
  amount: number | string | null;
  billing_frequency: string;
  status: string;
  enrollment_status: string;
  mandatory: number | boolean;
  validity_days: number | null;
  one_time_purchase: number | boolean;
  sharing_type?: string;
  one_per_member?: number | boolean;
  // #2009 stage 1 (migration 335). The image pair is written by the upload
  // pipeline (stage 3), never by a JSON body, so it is on the row only.
  description?: string | null;
  notes?: string | null;
  package_information?: string | null;
  tax_behavior?: string;
  image_url?: string | null;
  image_thumbnail_url?: string | null;
};

function positiveInt(value: unknown): number | null | undefined {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= 0 || n > MAX_INT) return undefined;
  return n;
}

function strictBoolean(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value === 0 || value === 1) return value === 1;
  return undefined;
}

/**
 * Judges a create body (every field) or, with `existing`, an update body (a
 * field the request does not mention keeps what the template holds, so a
 * partial `PUT` cannot reset the rest). Anything unsupported is a 400, never a
 * coercion — the string `"false"` is truthy, so a boolean must be a boolean.
 */
export function parseBaseProductInput(
  body: any,
  existing?: BaseProductInput,
): { value: BaseProductInput } | { error: string } {
  const src = body && typeof body === 'object' ? body : {};
  // On create an omitted field takes its default; `name` alone is required.
  const has = (k: string) => src[k] !== undefined || (existing === undefined && k === 'name');
  const out: BaseProductInput = existing
    ? { ...existing }
    : {
        charge_type_code: null, name: '', type: 'fee', units: null, amount: null,
        billing_frequency: 'once', status: 'active', enrollment_status: 'public',
        mandatory: false, validity_days: null, one_time_purchase: false, sharing_type: 'individual', one_per_member: false,
        description: null, notes: null, package_information: null, tax_behavior: 'inclusive',
      };

  if (has('name')) {
    if (typeof src.name !== 'string' || !src.name.trim()) return { error: 'name is required' };
    if (src.name.trim().length > MAX_NAME_LENGTH) return { error: `name must be at most ${MAX_NAME_LENGTH} characters` };
    out.name = src.name.trim();
  }
  if (has('charge_type_code')) {
    const v = src.charge_type_code;
    if (v === null || v === undefined || v === '') out.charge_type_code = null;
    else if (typeof v !== 'string' || v.trim().length > MAX_CHARGE_TYPE_CODE_LENGTH) return { error: 'charge_type_code must be a charge type code' };
    else out.charge_type_code = v.trim();
  }
  if (has('type')) {
    if (!(BASE_PRODUCT_TYPES as readonly string[]).includes(src.type)) return { error: `type must be one of: ${BASE_PRODUCT_TYPES.join(', ')}` };
    out.type = src.type;
  }
  if (has('units')) {
    const units = positiveInt(src.units);
    if (units === undefined) return { error: 'units must be a positive integer' };
    out.units = units;
  }
  if (has('amount')) {
    const v = src.amount;
    if (v === null || v === undefined || v === '') out.amount = null;
    else {
      const n = typeof v === 'string' ? Number(v) : v;
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > MAX_AMOUNT) return { error: 'amount must be a non-negative number' };
      out.amount = Math.round(n * 100) / 100;
    }
  }
  if (has('billing_frequency')) {
    if (!(OFFERED_PRODUCT_FREQUENCIES as readonly string[]).includes(src.billing_frequency)) {
      return { error: `billing_frequency must be one of: ${OFFERED_PRODUCT_FREQUENCIES.join(', ')}` };
    }
    out.billing_frequency = src.billing_frequency;
  }
  if (has('status')) {
    if (!(BASE_PRODUCT_STATUSES as readonly string[]).includes(src.status)) return { error: `status must be one of: ${BASE_PRODUCT_STATUSES.join(', ')}` };
    out.status = src.status;
  }
  if (has('enrollment_status')) {
    if (!(BASE_PRODUCT_ENROLLMENT_STATUSES as readonly string[]).includes(src.enrollment_status)) {
      return { error: `enrollment_status must be one of: ${BASE_PRODUCT_ENROLLMENT_STATUSES.join(', ')}` };
    }
    out.enrollment_status = src.enrollment_status;
  }
  for (const key of ['mandatory', 'one_time_purchase', 'one_per_member'] as const) {
    if (has(key)) {
      const b = strictBoolean(src[key]);
      if (b === undefined) return { error: `${key} must be a boolean` };
      out[key] = b;
    }
  }
  if (has('sharing_type')) {
    if (!(PRODUCT_SHARING_TYPES as readonly string[]).includes(src.sharing_type)) {
      return { error: `sharing_type must be one of: ${PRODUCT_SHARING_TYPES.join(', ')}` };
    }
    out.sharing_type = src.sharing_type;
  }
  // #4493 stage 3: a sessions template carries no sharing type of its own —
  // an explicit Individual is refused, as on a gym Product.
  if (out.type === 'sessions' && !out.one_per_member && has('sharing_type') && src.sharing_type === 'individual') {
    return { error: "A sessions product has no sharing type of its own: it follows the Sharing Type of the professional service each booking is made through" };
  }
  // #3689: One per Member is always Individual, any other sessions template
  // Family — normalized, so an existing template is put right on its next save.
  out.sharing_type = normalizeProductSharingType(out.sharing_type, { onePerMember: out.one_per_member, type: out.type });
  if (has('validity_days')) {
    const days = positiveInt(src.validity_days);
    if (days === undefined) return { error: 'validity_days must be a positive integer' };
    out.validity_days = days;
  }
  // #2009: free text a gym Product holds too. Absent keeps; blank clears.
  for (const [key, max] of [['description', MAX_DESCRIPTION_LENGTH], ['notes', MAX_TEXT_LENGTH], ['package_information', MAX_TEXT_LENGTH]] as const) {
    if (has(key)) {
      const v = src[key];
      if (v === null || v === undefined) out[key] = null;
      else if (typeof v !== 'string') return { error: `${key} must be a string` };
      else if (v.trim().length > max) return { error: `${key} must be at most ${max} characters` };
      else out[key] = v.trim() || null;
    }
  }
  if (has('tax_behavior')) {
    if (!(BASE_PRODUCT_TAX_BEHAVIORS as readonly string[]).includes(src.tax_behavior)) {
      return { error: `tax_behavior must be one of: ${BASE_PRODUCT_TAX_BEHAVIORS.join(', ')}` };
    }
    out.tax_behavior = src.tax_behavior;
  }

  if (out.type === 'sessions' && out.units === null) return { error: 'units is required for a sessions product' };
  if (out.type === 'fee' && out.units !== null) return { error: 'units is only valid for a sessions product' };
  return { value: out };
}

/** A stored template as the declaration `insertProductFromTemplate()` consumes. */
export function toDefaultGymProduct(row: BaseProductRow): DefaultGymProduct {
  return {
    chargeTypeCode: row.charge_type_code,
    name: row.name,
    type: row.type === 'sessions' ? 'sessions' : 'fee',
    units: row.units === null ? null : Number(row.units),
    amount: row.amount === null ? null : Number(row.amount),
    billingFrequency: row.billing_frequency as OfferedProductFrequency,
    status: row.status === 'inactive' ? 'inactive' : 'active',
    enrollmentStatus: row.enrollment_status === 'staff_only' ? 'staff_only' : 'public',
    mandatory: Boolean(row.mandatory),
    oneTimePurchase: Boolean(row.one_time_purchase),
    validityDays: row.validity_days === null ? null : Number(row.validity_days),
  };
}
