/**
 * #3890 — what the Plans page says after *Apply new price to assigned plans*. The API reports the
 * assignments it could not version (`refused`, each with a blocker from
 * `api/src/domain/planRepriceBlocker.ts`) and leaves the price unapplied while any remain; this
 * module only picks the locale keys and lists the members, so the page decides nothing itself.
 */
export const APPLY_PRICE_BLOCKERS = ['pending_payment', 'in_flight', 'edit_locked', 'draft_expired', 'not_applicable'] as const;
export type ApplyPriceBlocker = (typeof APPLY_PRICE_BLOCKERS)[number];

export interface ApplyPriceRefusal {
  user_membership_id: number;
  member_id: number | null;
  member_name: string | null;
  reason: string;
}

export interface ApplyPriceResult {
  price: number;
  updated: number;
  kept_discounted: number;
  applied?: boolean;
  refused?: ApplyPriceRefusal[];
}

/** The `plans.*` key naming one blocker; an unknown reason reads as `not_applicable`. */
export function applyPriceBlockerKey(reason: string): string {
  const known = (APPLY_PRICE_BLOCKERS as readonly string[]).includes(reason) ? reason : 'not_applicable';
  return `apply_price_blocker_${known}`;
}

/** `Ana (awaiting payment), #12 (…)` — each refused assignment with its blocker, resolved by `label`. */
export function applyPriceRefusedList(refused: ApplyPriceRefusal[], label: (key: string) => string): string {
  return refused
    .map((r) => `${r.member_name ?? `#${r.user_membership_id}`} (${label(applyPriceBlockerKey(r.reason))})`)
    .join(', ');
}
