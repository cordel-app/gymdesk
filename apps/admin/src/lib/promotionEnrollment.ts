// #3620 — a Promotion's enrollment status, mirrored from
// `api/src/domain/promotionEnrollment.ts` (and `chk_promotions_enrollment_status`),
// plus how a refused write is recognised. The rule itself is the API's: the page
// only shows the explanation the server's 409 carries.

export const PROMOTION_ENROLLMENT_STATUSES = ['public', 'staff_only'] as const;
export type PromotionEnrollmentStatus = (typeof PROMOTION_ENROLLMENT_STATUSES)[number];
export const DEFAULT_PROMOTION_ENROLLMENT_STATUS: PromotionEnrollmentStatus = 'public';

export const STAFF_ONLY_MANDATORY_CONFLICT_CODE = 'staff_only_mandatory_product_in_public_promotion';

export interface StaffOnlyMandatoryConflict {
  promotion_id: number;
  promotion_name: string;
  product_id: number;
  product_name: string;
}

export function promotionEnrollmentOrDefault(value: unknown): PromotionEnrollmentStatus {
  return (PROMOTION_ENROLLMENT_STATUSES as readonly unknown[]).includes(value)
    ? value as PromotionEnrollmentStatus : DEFAULT_PROMOTION_ENROLLMENT_STATUS;
}

/**
 * The badge tone an enrollment status reads in (#3819): the Membership Plans
 * list's own mapping, so a Public / Staff Only badge looks the same on both
 * compact lists.
 */
export function promotionEnrollmentBadgeStatus(value: unknown): 'active' | 'paused' {
  return promotionEnrollmentOrDefault(value) === 'public' ? 'active' : 'paused';
}

/**
 * The conflicts a refused write reported, recognised by shape (status, code and
 * a list), or `null` for any other error, which keeps reading as an error line.
 */
export function staffOnlyMandatoryConflictsOf(err: unknown): StaffOnlyMandatoryConflict[] | null {
  const e = err as { status?: number; body?: { code?: unknown; conflicts?: unknown } } | null;
  if (e?.status !== 409 || e.body?.code !== STAFF_ONLY_MANDATORY_CONFLICT_CODE) return null;
  return Array.isArray(e.body.conflicts) ? e.body.conflicts as StaffOnlyMandatoryConflict[] : [];
}
