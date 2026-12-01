// #3620 — a Promotion's enrollment status, and the one rule it carries.
//
// `public` means the Members App may offer the Promotion; `staff_only` means only
// staff apply it. It is a different axis from `lifecycle_status`
// (active / inactive / expired): an active Staff Only Promotion is applicable by
// staff and invisible to members. The values are mirrored by
// `chk_promotions_enrollment_status` (migration 511) and the admin's
// `apps/admin/src/lib/promotionEnrollment.ts`, so a new value goes in three places.
//
// **The rule.** A Public **Product** Promotion must not carry a line whose
// Requirement is `mandatory` (#959) for a Product whose own `enrollment_status`
// is `staff_only`: a member who self-enrols in the Promotion would have to take a
// Product they cannot enrol in. "Mandatory" here is the Promotion line's
// Requirement, never the catalogue flag `products.mandatory` (#832, which is about
// Membership Plans). A Membership Plan Promotion, an Optional line, and a Public
// Product are untouched.
//
// **Introduced, not present.** A write is refused only when it *introduces* a
// conflict — one the stored state did not already hold — so a Promotion that held
// one before migration 511 can still be edited in ways that do not add another,
// and nothing is silently re-statused to resolve one.
//
// Pure — no DB, no HTTP (CLAUDE.md).

export const PROMOTION_ENROLLMENT_STATUSES = ['public', 'staff_only'] as const;
export type PromotionEnrollmentStatus = (typeof PROMOTION_ENROLLMENT_STATUSES)[number];

/** What every Promotion written before #3620 means: it was offered to members. */
export const DEFAULT_PROMOTION_ENROLLMENT_STATUS: PromotionEnrollmentStatus = 'public';

export function isPromotionEnrollmentStatus(value: unknown): value is PromotionEnrollmentStatus {
  return typeof value === 'string' && (PROMOTION_ENROLLMENT_STATUSES as readonly string[]).includes(value);
}

/**
 * A request's `enrollment_status`: absent (or `null`, the column being NOT NULL)
 * keeps what is stored; a known value sets it; anything else is a 400.
 */
export function parsePromotionEnrollmentStatusInput(
  body: Record<string, unknown>,
): { keep: true; error?: undefined } | { keep: false; value: PromotionEnrollmentStatus; error?: undefined } | { error: string } {
  if (!('enrollment_status' in body) || body.enrollment_status == null) return { keep: true };
  if (!isPromotionEnrollmentStatus(body.enrollment_status)) {
    return { error: `enrollment_status must be one of: ${PROMOTION_ENROLLMENT_STATUSES.join(', ')}` };
  }
  return { keep: false, value: body.enrollment_status };
}

/** One Promotion ↔ Product line, with the three facts the rule reads. */
export interface PromotionEnrollmentLine {
  promotion_id: number;
  promotion_name: string;
  promotion_applies_to: string;
  promotion_enrollment_status: string;
  product_id: number;
  product_name: string;
  product_enrollment_status: string;
  requirement: string;
}

export interface StaffOnlyMandatoryConflict {
  promotion_id: number;
  promotion_name: string;
  product_id: number;
  product_name: string;
}

export const STAFF_ONLY_MANDATORY_CONFLICT_CODE = 'staff_only_mandatory_product_in_public_promotion';

/** Whether one line breaks the rule. */
export function isStaffOnlyMandatoryConflict(line: PromotionEnrollmentLine): boolean {
  return line.promotion_applies_to === 'product'
    && line.promotion_enrollment_status === 'public'
    && line.requirement === 'mandatory'
    && line.product_enrollment_status === 'staff_only';
}

const conflictKey = (c: { promotion_id: number; product_id: number }) => `${c.promotion_id}:${c.product_id}`;

/** The conflicts `after` holds that `before` did not, each once, by promotion then product name. */
export function introducedConflicts(
  before: readonly PromotionEnrollmentLine[],
  after: readonly PromotionEnrollmentLine[],
): StaffOnlyMandatoryConflict[] {
  const existing = new Set(before.filter(isStaffOnlyMandatoryConflict).map(conflictKey));
  const seen = new Set<string>();
  const out: StaffOnlyMandatoryConflict[] = [];
  for (const line of after) {
    if (!isStaffOnlyMandatoryConflict(line)) continue;
    const key = conflictKey(line);
    if (existing.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({
      promotion_id: Number(line.promotion_id), promotion_name: line.promotion_name,
      product_id: Number(line.product_id), product_name: line.product_name,
    });
  }
  return out.sort((a, b) => a.promotion_name.localeCompare(b.promotion_name)
    || a.product_name.localeCompare(b.product_name));
}

/** The 409 body a refused write answers. */
export function staffOnlyMandatoryConflictBody(conflicts: StaffOnlyMandatoryConflict[]) {
  return {
    error: 'A Mandatory Staff Only Product cannot be included in a Public Promotion, because members cannot enroll in that Product',
    code: STAFF_ONLY_MANDATORY_CONFLICT_CODE,
    conflicts,
  };
}
