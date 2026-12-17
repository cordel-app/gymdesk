/**
 * #2662: a Product's `sharing_type` (#2393) reads **Family** on screen; the
 * stored value stays `'shared'`, so nothing that already acts on it (#2609's
 * assignee rule, #2609 stage 3's per-unit distribution) moves.
 *
 * #4493 stage 3: a **sessions** Product carries no sharing type of its own.
 * How a family's attendance spends its units is the Sharing Type of the
 * Professional Service each booking is made through (`sharesFamilyUnit()`,
 * `serviceSharingType.ts`), so the Product's column is not configuration: it
 * is held at Family (the units sit in the family's one wallet, #2670) and only
 * One per Member (#3689) makes it Individual. An explicit `individual` on a
 * sessions Product is refused, never coerced. This retires #2662's "a linked
 * Product is Family" rule, which only ever covered sessions Products.
 *
 * This module is the one place that decides the value for a write: what the
 * row's `sharing_type` becomes given the Product's type, what the request
 * asked for and how many Professional Services it will be linked to.
 *
 * #3689: a One per Member Product is always Individual — one unit per member
 * cannot be shared by a family. The value is normalized, never refused, so an
 * existing Product holding both is put right the next time it is saved. The
 * one combination that cannot be normalized is One per Member plus a
 * Professional Service link (which requires Family), and that is refused.
 */
import type { PRODUCT_SHARING_TYPES } from './baseProducts';
import { DEFAULT_SERVICE_SHARING_TYPE, isServiceSharingType, type ServiceSharingType } from './serviceSharingType';

export type ProductSharingTypeValue = (typeof PRODUCT_SHARING_TYPES)[number];

/** The stored value the UI calls Family. */
export const FAMILY_SHARING_TYPE: ProductSharingTypeValue = 'shared';

export type SharingTypeDecision =
  | { ok: true; value: ProductSharingTypeValue | null }
  | { ok: false; error: string; code: 'sharing_type_follows_service' | 'one_per_member_requires_individual' };

/** The stored value the UI calls Individual. */
export const INDIVIDUAL_SHARING_TYPE: ProductSharingTypeValue = 'individual';

/** #4493 stage 3: the Product type whose sharing follows the Professional Service. */
export const SESSIONS_PRODUCT_TYPE = 'sessions';

/**
 * The sharing type a Product holds once its rules are applied, for the
 * writers that copy a Product rather than judge a request (Base Product parse,
 * Import, Duplicate, Resync): Individual whenever One per Member is on
 * (#3689), Family for any other sessions Product (#4493 stage 3), otherwise
 * what it already holds.
 */
export function normalizeProductSharingType<T extends string | null | undefined>(
  sharingType: T,
  rules: { onePerMember: unknown; type: string | null | undefined },
): T | ProductSharingTypeValue {
  if (rules.onePerMember) return INDIVIDUAL_SHARING_TYPE;
  if (rules.type === SESSIONS_PRODUCT_TYPE) return FAMILY_SHARING_TYPE;
  return sharingType;
}

/**
 * `requested` is the request's value (absent/null keeps what is stored);
 * `value: null` means "leave the column alone". An explicit `individual` on a
 * sessions Product that is not One per Member is refused, never coerced, so a
 * direct API request cannot bypass the rule and is told why.
 */
export function decideProductSharingType(input: {
  requested: string | null | undefined;
  /** The Product's type once the write commits. */
  type: string | null | undefined;
  linkedServiceCount: number;
  /** #3689: whether the Product is One per Member once the write commits. */
  onePerMember?: boolean;
}): SharingTypeDecision {
  const requested = input.requested ?? null;
  if (input.onePerMember) {
    if (input.linkedServiceCount > 0) {
      return {
        ok: false,
        code: 'one_per_member_requires_individual',
        error: 'A One per Member product must have sharing type Individual, so it cannot be linked to a professional service',
      };
    }
    return { ok: true, value: INDIVIDUAL_SHARING_TYPE };
  }
  if (input.type === SESSIONS_PRODUCT_TYPE) {
    if (requested === INDIVIDUAL_SHARING_TYPE) {
      return {
        ok: false,
        code: 'sharing_type_follows_service',
        error: "A sessions product has no sharing type of its own: it follows the Sharing Type of the professional service each booking is made through",
      };
    }
    return { ok: true, value: FAMILY_SHARING_TYPE };
  }
  return { ok: true, value: (requested as ProductSharingTypeValue | null) };
}

/**
 * #4557: the Sharing Type a sessions Product reads, derived from the
 * Professional Services it is linked to: the linked service's own Sharing Type
 * (#4493), `mixed` for a legacy Product holding several services that disagree
 * (#1827 keeps such a set), `null` with no link. It is read, never stored: the
 * column stays what `decideProductSharingType()` writes, so no wallet or
 * allocation reader moves. A missing or unknown value is the default, as
 * `sharesFamilyUnit()` reads it.
 */
export type SessionsProductSharingType = ServiceSharingType | 'mixed';

export function sessionsProductSharingType(
  services: readonly { sharing_type?: string | null }[],
): SessionsProductSharingType | null {
  if (services.length === 0) return null;
  const values = new Set(services.map((s) => (isServiceSharingType(s.sharing_type) ? s.sharing_type : DEFAULT_SERVICE_SHARING_TYPE)));
  return values.size === 1 ? [...values][0] : 'mixed';
}

/**
 * #4557: a sessions Product is saved only with a Professional Service linked —
 * its units are spent through one, and its sharing is read from it. One per
 * Member is the exception: #3689 refuses that Product a link
 * (`decideProductSharingType()`), so it is saved without one, as before.
 */
export function professionalServiceRequirement(input: {
  /** The Product's type once the write commits. */
  type: string | null | undefined;
  onePerMember: boolean;
  linkedServiceCount: number;
}): { ok: true } | { ok: false; code: 'professional_service_required'; error: string } {
  if (input.type !== SESSIONS_PRODUCT_TYPE || input.onePerMember || input.linkedServiceCount > 0) return { ok: true };
  return {
    ok: false,
    code: 'professional_service_required',
    error: 'A sessions product must be linked to at least one professional service',
  };
}
