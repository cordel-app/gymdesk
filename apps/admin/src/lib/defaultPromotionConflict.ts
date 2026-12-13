// #4331 — the Promotions a Promotion cannot be applied by default beside.
//
// The API decides (`domain/promotionDefaultApplication.ts`, over the stacking
// rule); this only recognises its answers and lists the conflicting Promotions
// once each, for `DefaultPromotionConflictDialog`.

export const DEFAULT_PROMOTION_CONFLICT_CODE = 'default_promotion_conflict';

export interface ConflictingDefaultPromotion {
  id: number;
  name: string;
  image_url: string | null;
  image_thumbnail_url: string | null;
}

interface PlanDefaultConflict {
  membership_plan_id: number;
  plan_name: string;
  promotions: ConflictingDefaultPromotion[];
}

/** Every conflicting Promotion of a `409 default_promotion_conflict`, once each; `null` for any other error. */
export function defaultPromotionConflictsOf(err: unknown): ConflictingDefaultPromotion[] | null {
  const e = err as { status?: number; body?: { code?: unknown; conflicts?: unknown } } | null;
  if (e?.status !== 409 || e.body?.code !== DEFAULT_PROMOTION_CONFLICT_CODE) return null;
  const plans = Array.isArray(e.body.conflicts) ? e.body.conflicts as PlanDefaultConflict[] : [];
  return uniquePromotions(plans.flatMap((c) => c.promotions ?? []));
}

export function uniquePromotions(list: readonly ConflictingDefaultPromotion[]): ConflictingDefaultPromotion[] {
  const seen = new Set<number>();
  return list.filter((p) => (seen.has(p.id) ? false : (seen.add(p.id), true)));
}

/** The read the Apply by default checkbox asks before it is ticked. */
export function defaultConflictsPath(opts: { membershipPlanId: number; stackable: boolean; promotionId: number | null }): string {
  const promotion = opts.promotionId != null && opts.promotionId > 0 ? `&promotion_id=${opts.promotionId}` : '';
  return `/promotions/default-conflicts?membership_plan_id=${opts.membershipPlanId}&stackable=${opts.stackable}${promotion}`;
}

/** The Plans whose default survives the Suitable Membership Plans selection: a Plan unticked takes its default with it. */
export function keptDefaultPlanIds(defaults: readonly number[], selectedPlanIds: readonly number[]): number[] {
  return defaults.filter((id) => selectedPlanIds.includes(id));
}
