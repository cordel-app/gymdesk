/**
 * #2662: a Product's `sharing_type` (#2393) reads **Family** on screen; the
 * stored value stays `'shared'`, so nothing that already acts on it (#2609's
 * assignee rule, #2609 stage 3's per-unit distribution) moves.
 *
 * A Product linked to one or more Professional Services is always Family, and
 * this module is the one place that decides it for a write: what the row's
 * `sharing_type` becomes given what the request asked for and how many
 * Professional Services the Product will be linked to once the write commits.
 * Unlinking never changes it back (§2.6) — that is simply the absence of a
 * rule when `linkedServiceCount` is 0.
 *
 * #3689: a One per Member Product is always Individual — one unit per member
 * cannot be shared by a family. The value is normalized, never refused, so an
 * existing Product holding both is put right the next time it is saved. The
 * one combination that cannot be normalized is One per Member plus a
 * Professional Service link (which requires Family), and that is refused.
 */
import { PRODUCT_SHARING_TYPES } from './baseProducts';

export type ProductSharingTypeValue = (typeof PRODUCT_SHARING_TYPES)[number];

/** The stored value the UI calls Family. */
export const FAMILY_SHARING_TYPE: ProductSharingTypeValue = 'shared';

export type SharingTypeDecision =
  | { ok: true; value: ProductSharingTypeValue | null }
  | { ok: false; error: string; code: 'sharing_type_family_required' | 'one_per_member_requires_individual' };

/** The stored value the UI calls Individual. */
export const INDIVIDUAL_SHARING_TYPE: ProductSharingTypeValue = 'individual';

/**
 * #3689: the sharing type a Product holds once One per Member is applied —
 * Individual whenever the flag is on, otherwise what it already holds. Used by
 * the writers that copy a Product rather than judge a request (Base Product
 * parse, Import, Duplicate, Resync).
 */
export function normalizeSharingTypeForOnePerMember<T extends string | null | undefined>(
  sharingType: T,
  onePerMember: unknown,
): T | ProductSharingTypeValue {
  return onePerMember ? INDIVIDUAL_SHARING_TYPE : sharingType;
}

/**
 * `requested` is the request's value (absent/null keeps what is stored);
 * `value: null` means "leave the column alone". An explicit `individual` on a
 * Product that keeps a link is refused, never coerced, so a direct API request
 * cannot bypass the rule and is told why.
 */
export function decideProductSharingType(input: {
  requested: string | null | undefined;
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
  if (input.linkedServiceCount > 0) {
    if (requested === 'individual') {
      return {
        ok: false,
        code: 'sharing_type_family_required',
        error: 'A product linked to a professional service must have sharing type Family (shared)',
      };
    }
    return { ok: true, value: FAMILY_SHARING_TYPE };
  }
  return { ok: true, value: (requested as ProductSharingTypeValue | null) };
}
