/**
 * #4493 — a Professional Service's Sharing Type: whether the members of one
 * family attending one shared session consume one unit between them
 * (`family`) or each participant consumes their own (`individual`).
 *
 * Stage 2 makes the balance read it, through `sharesFamilyUnit()` below (and
 * its SQL twin `familySharedUnitSql()`), the one place the rule is decided. The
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

/**
 * #4493 stage 2: whether the members of one family attending one occurrence of
 * this service reserve and spend **one** unit between them (`true`) or one each
 * (`false`). Only a `family_only` service is a session one family shares
 * (#2674), so the rule is the #2902 one — `family_only` with Sharing Type
 * `family` — and Sharing Type `individual` opts a `family_only` service out of
 * it. An `open_group` service is always counted per participant whatever its
 * Sharing Type: its session is shared with other families, never one family's.
 * A missing `sharing_type` (a row read before migration 574) is the default.
 */
export function sharesFamilyUnit(service: { booking_type?: string | null; sharing_type?: string | null }): boolean {
  return service.booking_type === 'family_only'
    && (service.sharing_type ?? DEFAULT_SERVICE_SHARING_TYPE) === 'family';
}

/** `sharesFamilyUnit()` in SQL, over a `professional_services` alias. */
export function familySharedUnitSql(alias: string): string {
  return `(${alias}.booking_type = 'family_only' AND ${alias}.sharing_type = 'family')`;
}
