// #3753 — what the Assigned Plan card's Membership Fee row says in its Applied Promotion and
// Promotion Benefit columns. Pure: no React, no `t()`; the caller resolves the labels.
//
// The first source is the engine's own answer for the cycle the row prices (`membership_fee_promotions`
// on `GET /user-memberships/:id`): the same benefits the Initial Payment's fee line carries as its
// reasons, so a Promotion whose Free or Bonus period waives the fee is named even though no
// Membership Fee Benefit is configured on it. An applied Promotion with a configured Membership Fee
// Benefit that does not price this cycle is still listed after them, as the row did before.

export interface EngineFeePromotion {
  name: string | null;
  action: string;
  value: number | null;
  period_status: string | null;
}

export interface ConfiguredFeePromotion {
  promotion_name: string;
  benefits: { action: string; value: number | null }[];
}

/** How one benefit is worded: a promotional period, or the treatment the Promotion applied. */
export type FeePromotionLabel =
  | { kind: 'period'; periodStatus: 'free_promotion' | 'bonus_promotion' }
  | { kind: 'treatment'; action: string; value: number | null };

export function feePromotionLabel(b: EngineFeePromotion): FeePromotionLabel {
  if (b.period_status === 'free_promotion' || b.period_status === 'bonus_promotion') {
    return { kind: 'period', periodStatus: b.period_status };
  }
  return { kind: 'treatment', action: b.action, value: b.value };
}

export function membershipFeePromotionColumns(
  engine: EngineFeePromotion[] | null | undefined,
  configured: ConfiguredFeePromotion[],
): { names: string[]; benefits: FeePromotionLabel[] } {
  const names: string[] = [];
  const benefits: FeePromotionLabel[] = [];
  for (const b of engine ?? []) {
    if (!b.name) continue;
    if (!names.includes(b.name)) names.push(b.name);
    benefits.push(feePromotionLabel(b));
  }
  for (const p of configured) {
    if (names.includes(p.promotion_name)) continue;
    names.push(p.promotion_name);
    for (const b of p.benefits) benefits.push({ kind: 'treatment', action: b.action, value: b.value });
  }
  return { names, benefits };
}
