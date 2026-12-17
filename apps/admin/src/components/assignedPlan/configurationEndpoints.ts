/**
 * #2966 stage 10 — where the Assigned Plan configuration editor writes, decided once.
 *
 * The same editor (`AssignedPlanConfiguration`) edits two kinds of plan:
 *   - an **assignment** (`/user-memberships/:id/…`), the plan staff assigned and its Draft;
 *   - a **plan added to a member's cart** (`/product-sets/:setId/plans/:planSnapshotId/…`, #2966
 *     stage 9), which has no assignment until Save & Pay and is addressed by its plan snapshot.
 *
 * The request bodies are the same for both (stage 9 reused the set-level writers and their contract);
 * only the paths differ. #4606: Billing & Duration is read-only on the card, so nothing here
 * addresses it. Pure: no React, no request.
 */
export type ConfigurationTarget =
  | { kind: 'assignment'; assignedPlanId: number }
  | { kind: 'cart_plan'; productSetId: number; planSnapshotId: number };

export type BenefitSectionKey = 'oneoff' | 'session' | 'periodical';

export interface ConfigurationEndpoints {
  feeBenefit: string;
  /**
   * #4435 — the read-only live Final Price of the fee rows while their adjustment is edited, or null
   * where none is offered (a plan added to a cart keeps showing its stored price until Save).
   */
  feeBenefitPreview: string | null;
  benefits: (section: BenefitSectionKey, assignmentEndpoint: string) => string;
}

export function configurationEndpoints(target: ConfigurationTarget): ConfigurationEndpoints {
  if (target.kind === 'cart_plan') {
    const base = `/product-sets/${target.productSetId}/plans/${target.planSnapshotId}`;
    return {
      feeBenefit: `${base}/fee-benefit`,
      feeBenefitPreview: null,
      benefits: (section) => `${base}/benefits/${section}`,
    };
  }
  const base = `/user-memberships/${target.assignedPlanId}`;
  return {
    feeBenefit: `${base}/fee-benefit`,
    feeBenefitPreview: `${base}/fee-benefit/preview`,
    benefits: (_section, assignmentEndpoint) => `${base}/${assignmentEndpoint}`,
  };
}
