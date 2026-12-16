/**
 * #4493 — a Professional Service's Sharing Type: whether the members of one
 * family attending one shared session consume one unit between them
 * (`family`) or each participant consumes their own (`individual`).
 *
 * Stage 1 stores and edits it only; nothing reads it for the balance yet. The
 * set is mirrored by `chk_professional_services_sharing_type` (migration 574)
 * and, for the admin select, by
 * `apps/admin/src/components/professionalServices/psModel.ts`, so a new value
 * goes in three places.
 */

export const SERVICE_SHARING_TYPES = ['individual', 'family'] as const;
export type ServiceSharingType = (typeof SERVICE_SHARING_TYPES)[number];

/**
 * What every existing service and every service created without naming one
 * holds: `family` is what the balance already does (a Product linked to a
 * service is Family, #2662, and a family booking deducts one unit, #2902).
 */
export const DEFAULT_SERVICE_SHARING_TYPE: ServiceSharingType = 'family';

export function isServiceSharingType(value: unknown): value is ServiceSharingType {
  return typeof value === 'string' && (SERVICE_SHARING_TYPES as readonly string[]).includes(value);
}

/**
 * Judges a request's `sharing_type` once it is mentioned (the caller keeps the
 * stored value when the field is absent). `null`, `''` and any unknown value
 * are a 400 — never coerced onto a valid value.
 */
export function parseServiceSharingType(value: unknown): { value: ServiceSharingType } | { error: string } {
  if (isServiceSharingType(value)) return { value };
  return { error: `sharing_type must be one of: ${SERVICE_SHARING_TYPES.join(', ')}` };
}
