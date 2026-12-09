// #4200 — the Promotion a member is previewing on an Add Plan card, as the
// engine's `SimulationPromotion`: the Promotion **as it stands now** (it is not
// applied to anybody yet, so there is no snapshot to read — the same reason an
// unconfirmed Draft reference reads it live, #2833), applied on the preview's
// own anchor date. Only the plan overview's Initial Payment reads it; nothing is
// persisted, and the real charge is still `initialCharge()` over the Draft.
//
// The plan preview runs in VAT-inclusive euros (#915's tax note), so each
// granted Product is grossed up exactly as the Promotion card's own simulation
// does (`grossBenefitUnitPrice()`, #920); an item with no price grants nothing
// billable and is left out.

import { db } from '../infra/db';
import { SimulationGrant, SimulationPromotion, ProductFrequency } from '../domain/billingSimulation';
import { benefitTableForCategory, ProductBenefitCategory } from '../domain/productClassification';
import { toProductBenefit } from '../domain/productBenefitActions';
import { toMembershipFeeDurationUnit } from '../domain/membershipFeeBenefitWindow';
import type { MembershipFeeBenefit } from '../domain/promotionApplication';
import { fetchLiveBenefits } from './membership-promotions';
import { selectProductBenefits } from './promotion-details';
import { grossBenefitUnitPrice } from './product-benefit-pricing';

const CATEGORIES: ProductBenefitCategory[] = ['session', 'oneoff', 'periodical'];

const count = (v: unknown) => Math.max(0, Math.trunc(Number(v)) || 0);

/** `null` when the Promotion is not this gym's. The caller has already validated it for the plan and member. */
export async function loadPreviewPlanPromotion(
  gymId: string, promotionId: number, appliedAt: string,
): Promise<SimulationPromotion | null> {
  const { rows } = await db.query<any>(
    `SELECT name, free_months, paid_months, pay_beforehand_months, bonus_months
       FROM promotions WHERE id = ? AND gym_id = ?`,
    [promotionId, gymId],
  );
  const promo = rows[0];
  if (!promo) return null;

  const grants: SimulationGrant[] = [];
  for (const category of CATEGORIES) {
    const { rows: lines } = await db.query<any>(
      selectProductBenefits(benefitTableForCategory(category)), [promotionId, gymId],
    );
    for (const row of lines) {
      const gross = grossBenefitUnitPrice(row);
      if (gross == null) continue;
      grants.push({
        productId: Number(row.product_id),
        name: row.product_name,
        category,
        billingFrequency: (row.product_billing_frequency as ProductFrequency | null) ?? null,
        unitPrice: gross,
        quantity: Number(row.quantity) || 1,
        benefit: toProductBenefit('promotion', row.action, row.value),
      });
    }
  }

  const { membership_fee_benefits: fee } = await fetchLiveBenefits(db as any, promotionId);
  return {
    name: promo.name ?? null,
    productTarget: false,
    appliedAt,
    revokedAt: null,
    freeMonths: count(promo.free_months),
    paidMonths: count(promo.paid_months),
    payBeforehandMonths: count(promo.pay_beforehand_months),
    bonusMonths: count(promo.bonus_months),
    membershipFeeBenefits: fee.map((b): MembershipFeeBenefit => ({
      action: (b.action ?? null) as MembershipFeeBenefit['action'],
      value: b.value ?? null,
      enabled: !!b.enabled,
      durationMonths: b.duration_months ?? null,
      durationUnit: toMembershipFeeDurationUnit(b.duration_unit),
    })),
    grants,
  };
}
