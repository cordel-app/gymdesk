// #4331 — "Apply by default", per Promotion–Plan association.
//
// The one place that decides whether a Promotion may be configured to apply by
// default for a Plan. Compatibility is never a rule of its own: two Promotions
// may both be defaults of one Plan exactly when `validatePromotionStacking()`
// accepts them applied together (a non-stackable Promotion stacks with nothing).
// Which other Promotions are compared is the caller's SQL: the *active*
// Promotions about a Membership Plan configured to apply by default for that
// same Plan — an inactive one, or one on another Plan, never blocks.

import { validatePromotionStacking } from './promotionStacking';

export interface DefaultCandidate {
  id: number;
  stackable: boolean;
}

export interface OtherDefault extends DefaultCandidate {
  name: string;
  image_url: string | null;
  image_thumbnail_url: string | null;
}

/** The other default Promotions of a Plan the candidate cannot be applied beside, in the order given. */
export function defaultApplicationConflicts<T extends OtherDefault>(
  candidate: DefaultCandidate, others: readonly T[],
): T[] {
  return others.filter((o) => o.id !== candidate.id
    && !validatePromotionStacking([candidate, { id: o.id, stackable: o.stackable }]).ok);
}

export interface PlanDefaultConflict {
  membership_plan_id: number;
  plan_name: string;
  promotions: Array<{ id: number; name: string; image_url: string | null; image_thumbnail_url: string | null }>;
}

/** The 409 body every write that would leave two incompatible defaults on a Plan answers. */
export function defaultPromotionConflictBody(conflicts: PlanDefaultConflict[]) {
  return {
    error: 'This Promotion cannot be applied by default: it is incompatible with another Promotion applied by default to the same Plan',
    code: 'default_promotion_conflict' as const,
    conflicts,
  };
}

/** Parses `default_plan_ids` of `PUT /promotions/:id/plans`: absent → `undefined` (keep), else positive integers. */
export function parseDefaultPlanIds(raw: unknown): { ok: true; value: number[] | undefined } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, value: undefined };
  if (!Array.isArray(raw)) return { ok: false, error: 'default_plan_ids must be an array' };
  const ids: number[] = [];
  for (const v of raw) {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) return { ok: false, error: 'default_plan_ids must contain positive integers' };
    ids.push(n);
  }
  return { ok: true, value: Array.from(new Set(ids)) };
}
