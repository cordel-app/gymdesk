import { localizeCatalogueNames } from './catalogue-names';
import { Router } from 'express';
import { staffOnlyPromotionIds } from './promotion-enrollment-guard';
import { setCartExpiredSql } from '../domain/cartExpiry';
import { AWAITING_STAFF_SETUP, awaitsStaffSetup } from '../domain/shoppingCart';
import { refuseIfStaffPreparesCart } from './staff-cart';
import { refuseUnlessMayAdd } from './family-add-rights';
import { db } from '../infra/db';
import { getTenantContext, requireRole } from '../infra/tenantContext';
import { requireFeatureEnabled } from '../infra/featureFlags';
import { recordAudit } from '../infra/audit';
import { resolveMemberId } from './me';
import { computePriceFields } from './products';
import { enrichPlan } from './membership-plans';
import { loadPreviewPlanPromotion } from './plan-promotion-preview';
import { loadPlanPromotionGrants } from './plan-promotion-required-lines';
import { missingPlanPromotionProducts } from '../domain/planPromotionRequiredProducts';
import type { SimulationPromotion } from '../domain/billingSimulation';
import { buildMemberPlanOverview, withPerMemberProducts, withPromotionRequiredProducts } from '../domain/memberPlanOverview';
import { loadPreviewBeneficiaries, parsePreviewBeneficiaryIds } from './plan-preview-beneficiaries';
import { attachPlanItemAccess } from './member-plan-item-access';
import { memberDefaultCenterId } from './plan-center-access';
import { getRequestLocale } from '../infra/locale';
import { selectPlanTaxRates } from '../domain/planTaxRate';
import {
  currentPlanPrice, effectivePrice, planAssignabilityError,
} from './user-memberships';
import { resolveDeclinedBenefits, loadNamedPlanBenefitLines } from './declined-plan-benefits';
import { validatePromotionSelection } from './membership-promotions';
import { ownerFamilyMemberIds } from './owner-family';
import { PROMOTION_ORDER_SQL } from './promotion-display-order';
import { toPlanMemberLimit } from '../domain/planBeneficiaries';
import { judgeMemberBeneficiaries } from './member-plan-beneficiaries';
import { ensureRecurringDraft } from './recurring-purchase-draft';
import { addMemberPlanToDraft, isRefusal, lockDraft } from './product-set-draft';
import { syncPlanSnapshot } from './plan-snapshot-sync';
import { initialCharge } from './product-set-checkout';
import { PENDING_PAYMENT_STATUS } from './assignment-commit';
import { isNewMemberStatus } from './new-member-eligibility';
import {
  PLAN_PROMOTION_TARGET, firstCycleFinalPrice, isOfferableFeeBenefit,
} from '../domain/memberPlanCatalogue';
import { assignmentCoversMemberSql, isCurrentAssignmentSnapshotSql, productSetFirstCarriedAssignmentSql } from '../domain/planAssignments';
import { promotionWindowSql } from '../domain/promotionWindow';
import { planDescriptionSql, planNameSql } from '../domain/planDisplayName';

/**
 * #1122 §1–§6 — the Members App's **Add Plan**.
 *
 *   GET  /me/membership-plans              the plans a member may choose, each
 *                                          with the Promotions compatible with it
 *   POST /me/membership-plans/:id/assign   choose one: a Draft of the member's
 *                                          own, the chosen Promotions applied,
 *                                          and nothing else (#2743: payment is
 *                                          the Draft's own Save & Pay)
 *
 * It is the staff assignment made self-service, and it invents no rule of its
 * own: which plans may be assigned is `planAssignabilityError(…, 'member')` (active and
 * public), which Promotions may be applied is `validatePromotionSelection()`
 * (the very validation the Assign New Plan editor runs, `only_applicable_for_new_members`
 * included), the Draft is written exactly as `POST /user-memberships` writes
 * one — snapshot, ledger row, covered member — each Promotion is applied
 * through `applyPromotionToMembership()` (its own snapshot, §6), and the
 * commit is a separate, explicit step since #2743: the member's Draft is paid
 * (or, owing nothing, activated) from My Products through the Draft's own
 * `POST /me/product-sets/:id/save-and-pay` / `…/activate`, the Admin's Save &
 * Pay. The member is never named by a request (#1036's rule).
 *
 * The one-plan rule is the member's too: a member holding a live plan is told
 * (`409 active_plan_exists`) and confirms the replacement with `confirm: true`,
 * exactly as staff do.
 */
export const meMembershipPlansRouter = Router();

meMembershipPlansRouter.use(requireRole('member'), requireFeatureEnabled('member_web.my_membership'));

interface PlanRow {
  id: number; name: string; description: string | null; member_limit?: string | null;
  image_url: string | null; image_thumbnail_url: string | null;
  recommended: number | null;
  tax_rate_id: number | null; tax_behavior: string | null;
  billing_interval: number | null; billing_unit: string | null;
}

interface PromotionRow {
  id: number; name: string; membership_plan_id: number;
  description: string | null; image_url: string | null; image_thumbnail_url: string | null;
  only_applicable_for_new_members: number;
  /** #4331: the Promotion applies by default when this Plan is added. */
  apply_by_default: number;
  enabled: number | null; action: string | null; value: string | null; duration_months: number | null;
}

/**
 * The Promotions compatible with each plan: about a Membership Plan
 * (`applies_to`, #926's first reader after #1118), active, inside their window
 * (compared in SQL so no DATETIME crosses a timezone conversion), targeting
 * the plan, and — for one restricted to new members — only while this member
 * qualifies (#927's Member-level answer).
 */
async function loadCompatiblePromotions(gymId: string, planIds: number[], isNewMember: boolean) {
  if (planIds.length === 0) return new Map<number, PromotionRow[]>();
  const marks = planIds.map(() => '?').join(',');
  const { rows } = await db.query<PromotionRow>(
    `SELECT p.id, p.name, p.description, p.image_url, p.image_thumbnail_url,
            pmp.membership_plan_id, p.only_applicable_for_new_members, pmp.apply_by_default,
            b.enabled, b.action, b.value, b.duration_months
       FROM promotions p
       JOIN promotion_membership_plans pmp ON pmp.promotion_id = p.id AND pmp.gym_id = p.gym_id
       LEFT JOIN promotion_membership_fee_benefits b ON b.promotion_id = p.id
      WHERE p.gym_id = ? AND p.applies_to = ? AND p.lifecycle_status = 'active'
        AND p.enrollment_status = 'public'
        AND ${promotionWindowSql('p')}
        AND pmp.membership_plan_id IN (${marks})
      ORDER BY ${PROMOTION_ORDER_SQL('p')}`,
    [gymId, PLAN_PROMOTION_TARGET, ...planIds],
  );
  const byPlan = new Map<number, PromotionRow[]>();
  for (const row of rows) {
    if (Number(row.only_applicable_for_new_members) === 1 && !isNewMember) continue;
    if (!isOfferableFeeBenefit(row)) continue;
    const list = byPlan.get(Number(row.membership_plan_id)) ?? [];
    list.push(row);
    byPlan.set(Number(row.membership_plan_id), list);
  }
  return byPlan;
}

/**
 * #4200 stage 2 — a plan whose access is the member's default center names that
 * center: the member's own (`memberDefaultCenterId()`, the booking gate's rule),
 * read once per request. Nothing else about the access is decided here.
 */
async function attachDefaultCenterName<T extends { center_access: { mode: string; default_center_name: string | null } } | null>(
  overview: T, gymId: string, memberId: number, cache: { name?: string | null },
): Promise<T> {
  if (!overview || overview.center_access.mode !== 'member_default_center') return overview;
  if (cache.name === undefined) {
    const centerId = await memberDefaultCenterId(db, gymId, memberId);
    const { rows } = centerId != null
      ? await db.query<{ name: string }>('SELECT name FROM centers WHERE id = ? AND gym_id = ? AND deleted_at IS NULL', [centerId, gymId])
      : { rows: [] as Array<{ name: string }> };
    cache.name = rows[0]?.name ?? null;
  }
  overview.center_access.default_center_name = cache.name;
  return overview;
}

meMembershipPlansRouter.get('/', localizeCatalogueNames(), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const today = new Date().toISOString().slice(0, 10);
    const { rows: plans } = await db.query<PlanRow>(
      `SELECT mp.id, ${planNameSql('mp')} AS name, ${planDescriptionSql('mp')} AS description, mp.member_limit, mp.image_url, mp.image_thumbnail_url, mp.recommended, mp.tax_rate_id, mp.tax_behavior,
              bp.recurring_billing_interval AS billing_interval,
              bp.recurring_billing_unit AS billing_unit
         FROM membership_plans mp
         LEFT JOIN billing_policies bp ON bp.membership_plan_id = mp.id AND bp.gym_id = mp.gym_id
        WHERE mp.gym_id = ? AND mp.deleted_at IS NULL
          AND mp.lifecycle_status = 'active' AND mp.enrollment_status = 'public'
        -- #3989: the order staff set in the Admin's Plans section.
        ORDER BY mp.position ASC, mp.id ASC`,
      [gymId],
    );
    const { rows: taxRateRows } = await db.query<any>(
      'SELECT id, name, rate_percent, is_system, deleted_at FROM tax_rates WHERE gym_id = ?',
      [gymId],
    );
    const isNewMember = await isNewMemberStatus(db, gymId, memberId);
    const promotions = await loadCompatiblePromotions(gymId, plans.map((p) => Number(p.id)), isNewMember);

    const benefitsByPlan = await loadNamedPlanBenefitLines(gymId, plans.map((p) => Number(p.id)));
    // #4200 stage 3 — each offered Promotion's required Products (its mandatory grants), so the
    // card can ask the member to confirm them before applying it.
    const offeredIds = [...new Set([...promotions.values()].flat().map((p) => Number(p.id)))];
    const requiredByPromotion = new Map<number, Array<{ product_id: number; section: string; name: string }>>();
    const offeredGrants = await loadPlanPromotionGrants(db, gymId, offeredIds);
    for (const id of offeredIds) {
      requiredByPromotion.set(id, missingPlanPromotionProducts(
        offeredGrants.filter((g) => Number(g.promotion_id) === id), new Set())
        .map((r) => ({ product_id: r.id, section: r.category, name: r.name })));
    }
    const defaultCenter: { name?: string | null } = {};
    const items = [];
    for (const plan of plans) {
      // #2426: the overview is the plan's own enriched read (the engine's
      // output) re-shaped for the member — nothing is priced here.
      const { rows: fullPlan } = await db.query<any>(
        'SELECT * FROM membership_plans WHERE id = ? AND gym_id = ?', [plan.id, gymId]);
      // #4042: an optional Product is unselected until the member adds it, so the
      // first quote declines every optional line of the plan.
      const optionalKeys = new Set((benefitsByPlan.get(Number(plan.id)) ?? [])
        .filter((b) => !b.mandatory).map((b) => `${b.section}:${b.product_id}`));
      const built = fullPlan[0]
        ? buildMemberPlanOverview(await enrichPlan(fullPlan[0], gymId, { declined: optionalKeys }), today)
        : null;
      // #4329 — the first quote is for the member alone; the card re-quotes for the members it ticks.
      const perMember = built ? withPerMemberProducts(built, await loadPreviewBeneficiaries(gymId, [memberId], built)) : null;
      const overview = await attachDefaultCenterName(await attachPlanItemAccess(perMember,
        gymId, getRequestLocale(req)), gymId, memberId, defaultCenter);
      const eff = await currentPlanPrice(Number(plan.id), gymId, today);
      const { effective: taxRate } = selectPlanTaxRates(taxRateRows, plan.tax_rate_id);
      const priceFields = computePriceFields({
        amount: eff ? eff.price : null,
        tax_rate_percent: taxRate ? taxRate.rate_percent : null,
        tax_behavior: plan.tax_behavior,
      });
      // The VAT-inclusive figure, or the stored amount for a gym with no tax
      // rate at all — `formatPlanCurrentPrice()`'s own fallback (#817).
      const priceInclTax = priceFields.amount_incl_tax ?? (eff ? Math.round(eff.price * 100) / 100 : null);
      items.push({
        id: Number(plan.id),
        name: plan.name,
        description: plan.description,
        member_limit: toPlanMemberLimit(plan.member_limit),
        image_url: plan.image_thumbnail_url ?? plan.image_url ?? null,
        image_full_url: plan.image_url ?? null,
        // #3991: the staff toggle the Members App draws its Recommended chip from.
        recommended: Number(plan.recommended) === 1,
        price_incl_tax: priceInclTax,
        tax_included: priceFields.amount_incl_tax != null,
        billing_interval: plan.billing_interval != null ? Number(plan.billing_interval) : null,
        billing_unit: plan.billing_unit,
        benefits: benefitsByPlan.get(Number(plan.id)) ?? [],
        overview,
        promotions: (promotions.get(Number(plan.id)) ?? []).map((p) => ({
          id: Number(p.id),
          name: p.name,
          // #4160: the Add Plan card draws each Promotion with its own picture.
          description: p.description ?? null,
          image_url: p.image_thumbnail_url ?? p.image_url ?? null,
          image_full_url: p.image_url ?? null,
          benefit: { action: p.action, value: p.value != null ? Number(p.value) : null },
          duration_months: p.duration_months != null ? Number(p.duration_months) : null,
          final_price_incl_tax: priceInclTax != null ? firstCycleFinalPrice(priceInclTax, p) : null,
          required_products: requiredByPromotion.get(Number(p.id)) ?? [],
          // #4331: preselected when the member adds this plan; removable like any choice.
          apply_by_default: Number(p.apply_by_default) === 1,
        })),
      });
    }
    // #3091: who the contracting member may cover — their own family, themselves first.
    const familyIds = await ownerFamilyMemberIds(db, gymId, memberId);
    const { rows: famRows } = familyIds.length > 0
      ? await db.query<{ id: number; name: string }>(
        `SELECT id, name FROM members WHERE gym_id = ? AND deleted_at IS NULL AND id IN (${familyIds.map(() => '?').join(',')})`,
        [gymId, ...familyIds])
      : { rows: [] as Array<{ id: number; name: string }> };
    // #4272 — each family member's own default center, so a `member_default_center` plan's
    // Membership Fee can name the center every beneficiary gets (`memberDefaultCenterId()`,
    // the booking gate's rule). Presentation only: nothing is decided from it here.
    const { rows: centerRows } = await db.query<{ id: number; name: string }>(
      'SELECT id, name FROM centers WHERE gym_id = ? AND deleted_at IS NULL', [gymId]);
    const centerNames = new Map(centerRows.map((c) => [Number(c.id), c.name]));
    const family = [];
    for (const m of famRows) {
      const centerId = await memberDefaultCenterId(db, gymId, m.id);
      family.push({
        member_id: Number(m.id), name: m.name,
        default_center_name: centerId != null ? centerNames.get(Number(centerId)) ?? null : null,
      });
    }
    family.sort((a, b) => (a.member_id === memberId ? -1 : b.member_id === memberId ? 1 : a.name.localeCompare(b.name)));
    res.json({ plans: items, is_new_member: isNewMember, family_members: family });
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

/**
 * #2496 stage 4 — everything the Members App's plan purchase checks before it
 * writes anything, shared by the immediate purchase (`POST /:id/assign`) and the
 * shared Draft (`POST /me/product-sets/:id/plans`), so the two cannot accept
 * different plans, Promotions or declined benefits:
 *  - a member whose plan is awaiting payment is refused (a checkout is in
 *    flight); a member holding live plans is not (#3312: a further plan is added
 *    beside them in the member's own cart and never replaces one);
 *  - the plan must be assignable (`planAssignabilityError(…, 'member')`, active and public);
 *  - each Promotion is the staff editor's own validation and must be about a
 *    Membership Plan;
 *  - a declined benefit is #1184's one rule.
 */
export async function judgeMemberPlanChoice(
  gymId: string, memberId: number, planId: number, promotionIds: number[], declinedRaw: unknown,
): Promise<
  | { error: true; status: number; body: Record<string, unknown> }
  | { startsAt: string; eff: NonNullable<Awaited<ReturnType<typeof effectivePrice>>>;
      declinedResult: { declined: Array<{ section: string; product_id: number }> } }
> {
  const fail = (status: number, body: Record<string, unknown>) => ({ error: true as const, status, body });
  const { rows: held } = await db.query<{ status: string }>(
    // #2125 M6b-9: an assignment is its current plan snapshot (the owner, or a beneficiary of it).
    // #3312: only a plan awaiting payment refuses; a live plan is kept and the new one added beside it.
    `SELECT pa.status FROM plan_snapshots pa
      WHERE pa.gym_id = ? AND pa.status = ?
        AND ${isCurrentAssignmentSnapshotSql('pa')}
        AND (pa.member_id = ? OR ${assignmentCoversMemberSql('pa')})
      LIMIT 1`,
    [gymId, PENDING_PAYMENT_STATUS, memberId, memberId],
  );
  if (held[0]) {
    return fail(409, { error: 'plan_pending_payment', message: 'You already have a membership awaiting payment.' });
  }

  const planError = await planAssignabilityError(gymId, planId, 'member');
  if (planError) return fail(planError.status, { error: planError.error });
  const startsAt = new Date().toISOString().slice(0, 10);
  const eff = await currentPlanPrice(planId, gymId);
  if (!eff) return fail(404, { error: 'Plan not found' });

  // §4/§5: only a Promotion compatible with this plan, for this member, may
  // be applied — the same validation the staff editor runs. A Promotion
  // about a Product, or one for new members only when this member is not
  // one, is refused here rather than silently dropped.
  const selectionError = await memberPromotionSelectionError(gymId, planId, promotionIds, memberId);
  if (selectionError) return fail(selectionError.status, { error: selectionError.error });

  // #1184 stage 3: the same rule the staff paths run — a mandatory benefit
  // cannot be declined and an unknown Product cannot be injected.
  const declinedResult = await resolveDeclinedBenefits(gymId, planId, declinedRaw);
  if (declinedResult.error !== undefined) return fail(400, { error: declinedResult.error });
  return { startsAt, eff, declinedResult: { declined: declinedResult.declined ?? [] } };
}

/**
 * §4/§5 (#1122): only a Promotion compatible with this plan, for this member, may
 * be applied — the same validation the staff editor runs. A Promotion about a
 * Product, or one for new members only when this member is not one, is refused
 * rather than silently dropped; a Staff Only Promotion (#3620) is staff's alone.
 * Shared by the plan choice and its priced preview (#4200), so the two can never
 * accept different Promotions.
 */
export async function memberPromotionSelectionError(
  gymId: string, planId: number, promotionIds: number[], memberId: number,
): Promise<{ status: number; error: string } | null> {
  const selectionError = await validatePromotionSelection(gymId, planId, promotionIds, memberId);
  if (selectionError) return selectionError;
  if (promotionIds.length === 0) return null;
  const marks = promotionIds.map(() => '?').join(',');
  const { rows: targets } = await db.query<{ id: number }>(
    `SELECT id FROM promotions WHERE id IN (${marks}) AND gym_id = ? AND applies_to = ?`,
    [...promotionIds, gymId, PLAN_PROMOTION_TARGET],
  );
  if (targets.length !== promotionIds.length) {
    return { status: 400, error: 'One or more promotions are not about a Membership Plan' };
  }
  if ((await staffOnlyPromotionIds(gymId, promotionIds)).length > 0) {
    return { status: 400, error: 'One or more promotions are not available in the Members App' };
  }
  return null;
}

export function parseIds(raw: unknown): number[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return null;
  const ids: number[] = [];
  for (const v of raw) {
    const n = Number(v);
    if (!Number.isInteger(n) || n <= 0) return null;
    if (!ids.includes(n)) ids.push(n);
  }
  return ids;
}

// #2495 — the plan's overview re-quoted for the optional Products the member
// un-ticked (`?declined=section:product_id,…`). Read-only: nothing is created,
// and the figures are the engine's (`enrichPlan` + the simulation), never the
// browser's. A mandatory line named here is simply kept.
// #4200 — and for the Promotion the member applied on the card
// (`?promotion_id=`), judged by the plan choice's own rule
// (`memberPromotionSelectionError()`) and priced live by the engine, so the
// Initial Payment the card shows is the one the Promotion makes of it.
/** #4255 — the largest beneficiary count a preview takes (a family is never larger). */
const MAX_PREVIEW_BENEFICIARIES = 50;

meMembershipPlansRouter.get('/:id/overview', localizeCatalogueNames(), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const planId = Number(req.params.id);
  if (!Number.isInteger(planId) || planId <= 0) return res.status(400).json({ error: 'Invalid id' });
  const raw = req.query.declined;
  const declined = new Set<string>();
  if (raw !== undefined) {
    if (typeof raw !== 'string') return res.status(400).json({ error: 'declined must be a comma-separated list' });
    for (const part of raw.split(',').filter(Boolean)) {
      if (!/^(session|oneoff|periodical):\d+$/.test(part)) return res.status(400).json({ error: 'Invalid declined entry' });
      declined.add(part);
    }
  }
  // #4255 — how many members the card ticked, so a `per_member` fee is previewed for all of them.
  let beneficiaries = 1;
  if (req.query.beneficiaries !== undefined) {
    beneficiaries = Number(req.query.beneficiaries);
    if (!Number.isInteger(beneficiaries) || beneficiaries < 1 || beneficiaries > MAX_PREVIEW_BENEFICIARIES) {
      return res.status(400).json({ error: `beneficiaries must be an integer from 1 to ${MAX_PREVIEW_BENEFICIARIES}` });
    }
  }
  // #4329 — which members the card ticked, so a One per Member Product is shown per member.
  const beneficiaryIds = parsePreviewBeneficiaryIds(req.query.beneficiary_member_ids);
  if (beneficiaryIds === null) {
    return res.status(400).json({ error: 'beneficiary_member_ids must be a comma-separated list of member ids' });
  }
  if (beneficiaryIds !== undefined) {
    if (beneficiaryIds.length > MAX_PREVIEW_BENEFICIARIES) {
      return res.status(400).json({ error: `beneficiary_member_ids names at most ${MAX_PREVIEW_BENEFICIARIES} members` });
    }
    if (req.query.beneficiaries !== undefined && beneficiaries !== beneficiaryIds.length) {
      return res.status(400).json({ error: 'beneficiaries must equal the number of beneficiary_member_ids' });
    }
    beneficiaries = beneficiaryIds.length;
  }
  let promotionId: number | null = null;
  if (req.query.promotion_id !== undefined) {
    promotionId = Number(req.query.promotion_id);
    if (!Number.isInteger(promotionId) || promotionId <= 0) return res.status(400).json({ error: 'Invalid promotion_id' });
  }
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows } = await db.query<any>(
      `SELECT * FROM membership_plans
        WHERE id = ? AND gym_id = ? AND deleted_at IS NULL
          AND lifecycle_status = 'active' AND enrollment_status = 'public'`,
      [planId, gymId],
    );
    if (!rows[0]) return res.status(404).json({ error: 'Plan not found' });
    // #4329 — a previewed beneficiary is a member of the caller's own family (the plan choice's rule).
    const previewIds = beneficiaryIds ?? [memberId];
    if (beneficiaryIds !== undefined) {
      const family = new Set(await ownerFamilyMemberIds(db, gymId, memberId));
      if (beneficiaryIds.some((id) => !family.has(id))) {
        return res.status(400).json({ error: 'beneficiary_member_ids may only name members of your family' });
      }
    }
    const today = new Date().toISOString().slice(0, 10);
    const promotions: SimulationPromotion[] = [];
    if (promotionId != null) {
      const refusal = await memberPromotionSelectionError(gymId, planId, [promotionId], memberId);
      if (refusal) return res.status(refusal.status).json({ error: refusal.error });
      const promotion = await loadPreviewPlanPromotion(gymId, promotionId, today);
      if (promotion) promotions.push(promotion);
    }
    // #4200 stage 3 — the applied Promotion's required Products: reused where the plan carries
    // them, added as the Promotion's own optional items where it does not.
    const requiredGrants = promotionId != null ? await loadPlanPromotionGrants(db, gymId, [promotionId]) : [];
    const built = withPromotionRequiredProducts(
      buildMemberPlanOverview(await enrichPlan(rows[0], gymId, { declined, promotions, beneficiaries }), today, beneficiaries),
      requiredGrants);
    // #4329 — a One per Member Product per beneficiary, "Already owned" only where that member holds it.
    // Without named members (an older client) the preview keeps one line per Product.
    const overview = beneficiaryIds !== undefined
      ? withPerMemberProducts(built, await loadPreviewBeneficiaries(gymId, previewIds, built))
      : built;
    res.json({ overview: await attachDefaultCenterName(await attachPlanItemAccess(overview,
      gymId, getRequestLocale(req)),
    gymId, memberId, {}) });
  } catch (err) { next(err); }
});

meMembershipPlansRouter.post('/:id/assign', async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId, userId } = ctx;
  const planId = Number(req.params.id);
  if (!Number.isInteger(planId) || planId <= 0) return res.status(400).json({ error: 'Invalid id' });
  const promotionIds = parseIds(req.body?.promotion_ids);
  if (promotionIds === null) return res.status(400).json({ error: 'promotion_ids must be an array of positive integers' });
  try {
    const memberId = await resolveMemberId(gymId, ctx);
    const { rows: memberRows } = await db.query<{ name: string }>(
      'SELECT name FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL', [memberId, gymId],
    );
    if (!memberRows[0]) return res.status(404).json({ error: 'Member profile not found' });
    // #2770: only the Family Owner adds a Membership Plan.
    if (await refuseUnlessMayAdd(res, gymId, memberId)) return;
    // #3305: nothing is added to a cart staff are still preparing, whatever it holds.
    if (await refuseIfStaffPreparesCart(res, gymId, memberId)) return;

    // #3312: a payment already in flight blocks a further purchase; an editable
    // In Cart Draft does not — the plan is added to it (below), never to a
    // competing cart, and nothing the member holds is replaced.
    const { rows: inFlight } = await db.query<{ id: number; status: string; linked_user_membership_id: number | null }>(
      `SELECT ps.id, ps.status, ${productSetFirstCarriedAssignmentSql('ps')} AS linked_user_membership_id FROM product_sets ps
      WHERE ps.gym_id = ? AND ps.owner_member_id = ? AND ps.status IN ('in_cart','pending_payment')
        AND NOT ${setCartExpiredSql('ps')} LIMIT 1`,
      [gymId, memberId],
    );
    if (inFlight[0]) {
      // #2895: a Draft staff are still setting up is not a membership awaiting the member's payment.
      if (awaitsStaffSetup(inFlight[0])) {
        return res.status(409).json({ error: AWAITING_STAFF_SETUP, message: 'Your gym is still preparing a change to your plan.' });
      }
      if (inFlight[0].status !== 'in_cart') {
        return res.status(409).json({ error: 'plan_pending_payment', message: 'You already have a membership awaiting payment.' });
      }
    }
    const choice = await judgeMemberPlanChoice(gymId, memberId, planId, promotionIds, req.body?.declined_benefits);
    if ('error' in choice) return res.status(choice.status).json(choice.body);
    const { startsAt, eff, declinedResult } = choice;
    // #3091: who the plan covers, chosen while contracting (absent = the member alone).
    const picked = await judgeMemberBeneficiaries(gymId, memberId, planId, req.body?.beneficiary_member_ids);
    if ('status' in picked) return res.status(picked.status).json(picked.body);

    // #3312: the plan goes into the member's own In Cart Draft — the one they
    // already have, else a new one cloned from their Active version
    // (`ensureRecurringDraft()`), so every plan and Product they hold is carried
    // and the new plan is added beside them (`addMemberPlanToDraft()`), with its
    // declined benefits, its beneficiaries and each applied Promotion (#2743:
    // left a Draft, nothing charged). The operational assignment is projected
    // when the Draft is activated (`product-set-projection`).
    const actor = { name: memberRows[0].name, type: 'member' };
    const created = await db.transaction(async (tx) => {
      const ensured = await ensureRecurringDraft(tx, { gymId, memberId, actor, today: startsAt });
      if (ensured.kind === 'in_flight') return { kind: 'in_flight' as const, status: ensured.status };
      const draft = await lockDraft(tx, gymId, ensured.productSetId);
      if (isRefusal(draft)) throw Object.assign(new Error('refused'), { refusal: draft });
      const added = await addMemberPlanToDraft(tx, draft, {
        membershipPlanId: planId, membershipFeePrice: eff.plan_price_id != null ? eff.price : null,
        declinedBenefits: declinedResult.declined, promotionIds, actor: actor.name,
        beneficiaryIds: picked.ids, startsAt,
        confirmRequiredProducts: req.body?.confirm_required_products === true,
      });
      if (!('ok' in added)) throw Object.assign(new Error('refused'), { refusal: added });
      await syncPlanSnapshot(tx, gymId, draft.id);
      return { kind: 'ok' as const, productSetId: draft.id, startsAt: draft.membership_plan_id != null ? startsAt : draft.starts_at };
    }).catch((err) => {
      if (err?.refusal) return { kind: 'refused' as const, refusal: err.refusal };
      throw err;
    });
    if (created.kind === 'refused') {
      const r = created.refusal;
      if (r.kind === 'conflict') return res.status(409).json({ error: r.error, message: r.message });
      if (r.kind === 'expired') return res.status(410).json({ error: 'draft_expired' });
      if (r.kind === 'invalid') return res.status(400).json({ error: r.message });
      return res.status(409).json({ error: 'plan_pending_payment', message: 'You already have a membership awaiting payment.' });
    }
    if (created.kind === 'in_flight') {
      return res.status(409).json({ error: 'plan_pending_payment', message: 'You already have a membership awaiting payment.' });
    }
    const setId = created.productSetId;

    // #2743: choosing a plan saves it as the member's Draft and nothing else —
    // no Payment Request, no Billing Event, no checkout and no activation. The
    // member reviews it on My Products and commits it there through the
    // Draft's own Save & Pay (`POST /me/product-sets/:id/save-and-pay`) or, when
    // nothing is owed today, its free activation (`…/activate`). The figure
    // reported is the initial charge that commit will take (`initialCharge()`,
    // the same engine), so the member sees it before paying.
    // #2949 stage 5: the plan's own charge; the standalone cart purchases are paid with it at Save & Pay.
    const charge = await initialCharge(gymId, setId, startsAt, db, { includeCart: false });
    const status = 'in_cart';

    const { rows: planNameRows } = await db.query<{ name: string }>(
      `SELECT ${planNameSql('mp')} AS name FROM membership_plans mp WHERE mp.id = ?`, [planId]);
    const body = {
      id: setId, status, starts_at: created.startsAt, plan_name: planNameRows[0]?.name ?? null,
    };
    recordAudit(req, {
      action: 'create', entityType: 'product_set', entityId: setId,
      next: { ...body, promotion_ids: promotionIds, membership_fee: charge?.amount ?? 0 },
    });
    res.status(201).json({
      ...body, membership_fee: charge?.amount ?? 0, promotion_ids: promotionIds,
      payment_required: (charge?.amount ?? 0) > 0,
    });
  } catch (err: any) {
    // #4200 stage 3: a refusal that carries its own body (`409 promotion_requires_products`, with
    // the Products) is answered with it, so the app can ask the member to confirm them.
    if (err.status && err.body) return res.status(err.status).json(err.body);
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});
