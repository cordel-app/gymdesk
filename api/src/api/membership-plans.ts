import { planDescriptionSql, planFallbackName, planNameSql, translationNames } from '../domain/planDisplayName';
import { localizeCatalogueNames } from './catalogue-names';
import { PLAN_NAME_SEARCH_SQL, parsePlanNameSearch, planNameLikePattern } from '../domain/planNameSearch';
import { inactiveProductsBody, isActivation } from '../domain/productDependencyStatus';
import { planBlockingProducts } from './product-dependency-status';
import { attachProductTranslations, clearedLocales, copyProductTranslations, parseProductTranslations, writeProductTranslations } from './product-translations';
import { currentRequestLocale } from '../infra/requestChannel';
import { BASE_LOCALE } from '../infra/locale';
import { RUNNING_ASSIGNMENT_STATUSES_SQL } from '../domain/assignmentStatus';
import { planAssignabilityRefusal } from '../domain/planAssignability';
import { ownerFamilyMemberIds } from './owner-family';
import { nameSimulatedEvents } from './billing-event-name';
import {
  directAdjustmentColumns, directAdjustmentView, parseDirectAdjustmentInput, toDirectAdjustment,
  type DirectAdjustment,
} from '../domain/lineDirectAdjustment';
import { parseCenterAccessInput, isPlanCenterAccessMode } from '../domain/planCenterAccess';
import { ASSIGNMENT_CONFIG_JOIN, assignmentConfig } from './assignment-config';
import { addCoverage } from './product-sets';
import { primaryPlanSnapshotId, setOwnerIsBeneficiary } from './plan-snapshot-lines';
import { beneficiarySelectionError, parseBeneficiaryIds, requiredBeneficiaryCount } from '../domain/planBeneficiaries';
import { refreshPlanPriceReference, repriceOnVersion } from './assignment-reprice';
import type { PlanRepriceBlocker } from '../domain/planRepriceBlocker';
import { addPlanAssignmentToCart, carryRunningPlansInCart, createDraftSetForAssignment, ownerCartHoldingPlans } from './assignment-draft-set';
import { syncMandatoryQuantities } from './product-set-draft';
import { ensurePlanPromotionRequiredLines } from './plan-promotion-required-lines';
import { syncDraftAssignment } from './product-set-projection';
import { Router, Request } from 'express';
import { db, Tx } from '../infra/db';
import { nextPlanPosition, reorderPlans } from './plan-display-order';
import { refuseWhilePurchasePending } from './pending-purchase-guard';
import { getTenantContext, requireRole } from '../infra/tenantContext';
import { recordAudit } from '../infra/audit';
import { handleDupEntry } from '../infra/db-helpers';
import { ASSIGNMENT_CREATION_STATUS, currentPlanPrice, parsePromotionIds, snapshotFeeForAssignment, LIST_SELECT as MEMBERSHIP_LIST_SELECT, MEMBERS_SELECT as MEMBERSHIP_MEMBERS_SELECT } from './user-memberships';
import { recordStatusChange, sourceForRole } from './billing-events';
import { applyPromotionToMembership, applyPromotionToProductSet, validatePromotionSelection } from './membership-promotions';
import { resolveDeclinedBenefits, recordDeclinedBenefitsAudit } from './declined-plan-benefits';
import { computePriceFields, validateTaxRateId } from './products';
import { selectPlanTaxRates } from '../domain/planTaxRate';
import { activePlanConflictBody, parseConflictResolution, supersedeStartsAtError } from '../domain/oneActivePlan';
import { findLiveAssignmentsForMembers, supersedeLiveAssignments } from './one-active-plan';
import { computePlanExampleTimeline } from '../domain/planExampleTimeline';
import { resolveRequestActor } from '../domain/auditActor';
import {
  gymStorageFolderPrefix, isMemberImageRefusal, memberImageBodyParser, memberImageUploadRateLimit,
  parseMemberImageRequest, STORAGE_NOT_INITIALIZED,
} from './member-image-storage';
import { clearPlanImage, migratePlanImageOnRename, PLAN_IMAGE_COLUMNS, storePlanImage } from './plan-image-storage';
import {
  PlanSimulationItem,
  computePlanBillingEventSimulation,
} from '../domain/planBillingEventSimulation';
import { ProductFrequency, SimulationPromotion } from '../domain/billingSimulation';
import { BillingDateUnit } from '../domain/billingDate';
import { DEFAULT_PLAN_DURATION_CADENCE, toPlanDuration, toPlanDurationRepeats } from '../domain/planDuration';
import {
  describeAcceptedPlanCadences,
  isAcceptedPlanCadence,
} from '../domain/planBillingFrequency';
import {
  classifyProduct,
  planBenefitTableForCategory,
  ProductBenefitCategory,
} from '../domain/productClassification';
import {
  MandatoryProduct,
  PlanBenefitRow,
  PlanBenefitWrite,
  mandatoryItemsForCategory,
  mergeMandatoryBenefits,
  withMandatoryBenefits,
} from '../domain/mandatoryPlanBenefits';
import { isOnlinePlan, mandatoryForPlanLocationSql, productFitsPlanLocation } from '../domain/planProductLocation';
import {
  DEFAULT_PLAN_BENEFIT_MANDATORY, parsePlanBenefitMandatoryInput, toPlanBenefitMandatory,
} from '../domain/planBenefitMandatory';
import {
  NO_PRODUCT_BENEFIT,
  ProductBenefit,
  parseProductBenefitInput,
  shapeProductBenefitRow,
  toProductBenefit,
} from '../domain/productBenefitActions';
import {
  SessionBenefitFrequency,
  effectiveSessionFrequency,
  parseSessionBenefitFrequencyInput,
  toSessionBenefitFrequency,
} from '../domain/sessionBenefitFrequency';
import { PlanBenefitPrices } from '../domain/planBenefitPrices';
import {
  grossBenefitUnitPrice,
  withProductBenefitPrices,
} from './product-benefit-pricing';
import { GYM_ASSIGNMENT_ROWS_SQL, isCurrentAssignmentSnapshotSql } from '../domain/planAssignments';
import { DEFAULT_MEMBERSHIP_FEE_SCOPE, membershipFeeUnits, parseMembershipFeeScopeInput, toMembershipFeeScope } from '../domain/membershipFeeScope';
import { parsePlanRecommendedInput } from '../domain/planRecommended';
import { parseListSort } from '../domain/listSort';
import { emptySpecificCentersRefused, parsePlanCreationLocation, parsePlanLocationFilter, planLocationChangeError, planLocationFilterSql } from '../domain/planLocation';
import { isOnePerMemberFlag, planBenefitQuantity, ONE_PER_MEMBER_PLAN_QUANTITY } from '../domain/planBenefitOnePerMember';
import { productNameSql } from '../domain/productDisplayName';

interface PlanRow {
  id: number;
  center_access_mode?: string;
  online_access?: number | boolean;
  gym_id: string;
  name: string;
  description: string | null;
  lifecycle_status: string;
  enrollment_status: string;
  member_limit: '1' | '2' | 'family';
  tax_rate_id: number | null;
  tax_behavior: 'inclusive' | 'exclusive';
  /** #2834 — one Membership Fee per assignment (`per_family`) or per beneficiary (`per_member`). */
  membership_fee_scope?: string;
  // #635 §7 — Billing & Duration, the same free/paid/bonus a Promotion carries.
  // Nullable: "never configured" stays distinguishable from an explicit 0.
  free_periods: number | null;
  paid_periods: number | null;
  bonus_periods: number | null;
  // #635 stage 13 — Pre-paid Duration: how many of `paid_periods` are already
  // paid up front (the Promotion's own `pay_beforehand_periods`, migration 189).
  pay_beforehand_periods: number | null;
  image_url: string | null;
  image_thumbnail_url: string | null;
  created_by: string | null;
  modified_at: string | null;
  modified_by: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  created_at: string;
}

interface PriceRow {
  id: number;
  membership_plan_id: number;
  gym_id: string;
  price: string;
  valid_from: string;
  valid_to: string | null;
  // #547: 'active' = in force, 'applied' = in force and already pushed onto the
  // plan's Assigned Plans, 'inactive' = superseded (history only).
  status: PriceStatus;
  applied_at: string | null;
  // VAT in force while this price was, so a history row keeps reading correctly
  // after the plan's tax rate changes.
  tax_rate_id: number | null;
  tax_rate_percent: string | null;
}

type PriceStatus = 'active' | 'applied' | 'inactive';

interface BillingPolicyRow {
  id: number;
  gym_id: string;
  membership_plan_id: number;
  // #635 stage 13 (migration 189): the Initial Billing / Initial Service /
  // Recurring Service pairs are gone — nothing billed off them. What is left is
  // the Billing frequency, presented inside the Plan's BILLING & DURATION
  // section, and Auto-renew beside it.
  recurring_billing_interval: number | null;
  recurring_billing_unit: string | null;
  auto_renew: boolean;
}

// #635 stage 1: one row of a Plan's Session / One-off / Period Benefits
// (migration 173). `product_*` comes from the join, so an item that has
// since gone inactive still resolves to its real name and status instead of a
// bare id — same shape the Promotion benefit endpoints return.
interface PlanProductBenefitRow extends PlanBenefitRow {
  id: number;
  gym_id: string;
  membership_plan_id: number;
  product_id: number;
  quantity: number;
  product_name: string;
  product_type: string;
  product_billing_frequency: string | null;
  product_status: string;
  /**
   * #918 — the Session Benefit's renewal Frequency. Present on the session
   * section only (`membership_plan_session`), `null` for a row configured with
   * none; the other two sections never carry the key.
   */
  frequency?: SessionBenefitFrequency | null;
  /** #1184 stage 2 — this benefit may not be declined at assignment (default), or may. */
  mandatory?: boolean;
  // #893: joined so the editor can hide Remove on a mandatory item and say why.
  product_mandatory: boolean | number;
  // #896 stage 2: the line's own pricing treatment, normalized by the loader.
  action: string;
  value: number | null;
}

interface ProductRow {
  id: number;
  gym_id: string;
  name: string;
  type: string;
  charge_type_code: string | null;
  charge_type_name: string | null;
  amount: string | null;
  currency: string | null;
  billing_frequency: string | null;
  status: string;
  availability: string | null;
  enrollment_status: string;
  is_system: boolean | number;
  // #893: whether every Membership Plan must carry this item.
  mandatory: boolean | number;
  // #3693: Individual or Family, reported on an implicit mandatory row.
  sharing_type?: string | null;
  // #915 — what the item's gross price is computed from (`computePriceFields`).
  tax_behavior?: string | null;
  tax_rate_percent?: string | null;
}

/**
 * #915 — one Plan benefit row, as the Billing Event Simulation reads it. The
 * price columns come either from the row's own join (a stored row) or from the
 * active catalogue (a Mandatory item the Plan has no row for yet), which is why
 * they are optional here.
 */
interface BenefitPricingRow extends PlanBenefitRow {
  product_amount?: string | number | null;
  product_tax_behavior?: string | null;
  product_tax_rate_percent?: string | number | null;
}

/**
 * #916 — the section as the card renders it: every row plus the Original and
 * Final Price it must show, VAT included.
 *
 * Since #920 the wiring is `api/product-benefit-pricing.ts`'s, because the
 * Promotion card's three sections now report the same pair and a second copy of
 * the gross-up is exactly what would let the two screens price one item two
 * ways. This wrapper is only the Plan's `context`.
 */
export function withPlanBenefitPrices<T extends PlanBenefitRow>(
  rows: (T | PlanBenefitRow)[], catalogue?: ProductRow[],
): ((T | PlanBenefitRow) & PlanBenefitPrices)[] {
  return withProductBenefitPrices('plan', rows as BenefitPricingRow[], catalogue) as
    ((T | PlanBenefitRow) & PlanBenefitPrices)[];
}

/**
 * The Plan's three Benefit sections as `PlanSimulationItem`s: the quantity and
 * `(action, value)` pair each row configures, and the item's **gross** unit
 * price, which is what makes the whole projection VAT-inclusive (#915, and #817
 * for why the arithmetic is the server's).
 *
 * An item with no tax rate configured contributes its stored amount — exactly
 * how `formatPlanCurrentPrice()` falls back for the Plan's own price, and the
 * only honest answer when there is no tax to include.
 *
 * The category is the section the row is in, never a re-classification: #550's
 * `classifyProduct()` is what put it there, and asking twice is how a row
 * ends up billed as a different kind of benefit than it is stored as.
 */
function planSimulationItems(
  sections: { category: ProductBenefitCategory; rows: (PlanBenefitRow | BenefitPricingRow)[] }[],
  catalogue: ProductRow[],
): PlanSimulationItem[] {
  const byId = new Map(catalogue.map((item) => [Number(item.id), item]));
  const items: PlanSimulationItem[] = [];
  for (const { category, rows } of sections) {
    for (const row of rows as BenefitPricingRow[]) {
      // #916: the same gross-up the Benefit sections' own Original Price uses,
      // so the two projections on one card cannot price an item differently.
      const gross = grossBenefitUnitPrice(row, byId.get(Number(row.product_id)));
      if (gross == null) continue; // an item with no price bills nothing
      items.push({
        productId: Number(row.product_id),
        name: row.product_name,
        category,
        billingFrequency: (row.product_billing_frequency as ProductFrequency | null) ?? null,
        unitPriceInclTax: gross,
        quantity: Number(row.quantity) || 1,
        // #918 — the Session Benefit's own renewal Frequency. The column only
        // exists on the session section, so every other row reads `null` and
        // keeps the single charge it has always had.
        sessionFrequency: category === 'session'
          ? toSessionBenefitFrequency(row.frequency) : null,
        benefit: toProductBenefit('plan', row.action, row.value),
        // #4338 — the line's Direct Adjustment; this projection is VAT-inclusive, as its amounts are.
        directAdjustment: toDirectAdjustment((row as any).direct_adjustment_action, (row as any).direct_adjustment_value),
        mandatory: row.product_mandatory === true || Number(row.product_mandatory) === 1,
      });
    }
  }
  return items;
}

export const membershipPlansRouter = Router();

const VALID_MEMBER_LIMIT = ['1', '2', 'family'];
const VALID_TAX_BEHAVIORS = ['inclusive', 'exclusive'];
// The `billing_policies.recurring_billing_unit` ENUM (migration 060) — the one
// cadence a Plan still carries after stage 13 (migration 189). #820 narrows
// which *pairs* of it a Plan may be configured with (see
// `domain/planBillingFrequency.ts`); the ENUM itself is unchanged, because an
// assignment's frozen snapshot and every row written before the rule still use
// it.
const BILLING_UNITS = ['day', 'week', 'month', 'year'];

// #635 §7: Billing & Duration, with the Promotion's semantics (migration 102).
// Whole numbers, never negative — and since #892 (migration 201) counts of the
// Plan's own **Billing Frequency periods**, not of calendar months: "2" on a
// 4-weekly Plan is 2 × 4 weeks. Sent together by the section's own Save, and an
// empty field clears the value back to "not configured" rather than writing 0.
const DURATION_FIELDS = ['free_periods', 'paid_periods', 'bonus_periods', 'pay_beforehand_periods'] as const;

/** null = absent (leave as is), or a parsed non-negative integer. Throws the error string for a bad value. */
function parseDurationPeriods(raw: unknown, field: string): number | null | string {
  if (raw === undefined) return null;
  if (raw === null || raw === '') return null;
  const n = typeof raw === 'number' ? raw : parseInt(String(raw), 10);
  if (!Number.isInteger(n) || n < 0) return `${field} must be a non-negative integer`;
  return n;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function getCallerMembershipId(req: Request): Promise<number | null> {
  const userId = req.auth?.userId;
  if (!userId) return null;
  const { gymId } = getTenantContext(req);
  const { rows } = await db.query(
    'SELECT id FROM gym_memberships WHERE gym_id = ? AND user_id = ? LIMIT 1',
    [gymId, userId],
  );
  return rows.length > 0 ? rows[0].id : null;
}

export async function enrichPlan(
  plan: PlanRow, gymId: string,
  // #2495 — optional Products the member un-ticked in the Add Plan card
  // (`section:product_id`). They stay in the section reads, so the card can
  // show them struck through, and leave only the Billing Event Simulation.
  /**
   * `declined` — optional lines a member un-ticked (#2495); `promotions` — #4200's
   * previewed Promotion, which only the Billing Event Simulation reads; `beneficiaries` —
   * #4255's count of the members the card ticked, which sets the simulated Membership Fee units.
   */
  opts: { declined?: ReadonlySet<string>; promotions?: SimulationPromotion[]; beneficiaries?: number } = {},
): Promise<object> {
  const [prices, bpRows, centers, memberCount, products, taxRateRows, promotionCount,
         sessionBenefits, oneoffBenefits, periodicalBenefits] = await Promise.all([
    db.query<PriceRow>(
      'SELECT * FROM membership_plan_prices WHERE membership_plan_id = ? AND gym_id = ? ORDER BY valid_from ASC',
      [plan.id, gymId],
    ).then(r => r.rows),
    db.query<BillingPolicyRow>(
      'SELECT * FROM billing_policies WHERE membership_plan_id = ? AND gym_id = ?',
      [plan.id, gymId],
    ).then(r => r.rows),
    db.query(
      `SELECT mpc.center_id AS id, c.name
       FROM membership_plan_centers mpc
       JOIN centers c ON c.id = mpc.center_id
       WHERE mpc.membership_plan_id = ? AND mpc.gym_id = ?`,
      [plan.id, gymId],
    ).then(r => r.rows),
    db.query(
      // #2125 M6b-22: each assignment counted once, from its current plan snapshot.
      `SELECT COUNT(*) AS n FROM ${GYM_ASSIGNMENT_ROWS_SQL} um
       WHERE um.membership_plan_id = ? AND um.status IN (${RUNNING_ASSIGNMENT_STATUSES_SQL})`,
      [gymId, plan.id],
    ).then(r => Number(r.rows[0].n)),
    // Full catalog of active products for this gym, so the admin UI can
    // populate the Benefit selectors without a separate round trip.
    // #915 also reads `tax_behavior` + the joined rate from here: a Mandatory
    // item this Plan has no stored benefit row for yet (#893's `implicit: true`)
    // has no row to carry its price, so the Billing Event Simulation grosses it
    // up from the catalogue entry. Every implicit item is by definition active
    // and non-deleted, which is exactly what this query already selects.
    db.query<ProductRow>(
      `SELECT gc.id, gc.gym_id, ${productNameSql('gc')} AS name, gc.type, gc.amount, gc.currency, gc.billing_frequency,
              gc.status, gc.availability, gc.enrollment_status, gc.is_system, gc.mandatory,
              gc.one_per_member, gc.sharing_type, gc.tax_behavior, tr.rate_percent AS tax_rate_percent,
              gc.online_product, gc.mandatory_online,
              ct.code AS charge_type_code, ct.name AS charge_type_name
       FROM products gc
       LEFT JOIN charge_types ct ON ct.id = gc.charge_type_id
       LEFT JOIN tax_rates tr ON tr.id = gc.tax_rate_id
       WHERE gc.gym_id = ? AND gc.deleted_at IS NULL AND gc.status = 'active'
       ORDER BY gc.is_system DESC, gc.name ASC`,
      [gymId],
    ).then(r => r.rows),
    // #413 serves the Plan's own Tax rate; #817 also needs the rate the money is
    // actually computed at, which for a Plan that never picked one ("Default" in
    // the Pricing editor) is the gym's system rate — the same row the editor's
    // own live preview resolves to, and the same one `insertProductFromTemplate()`
    // picks. One query for both, so the list endpoint's per-plan round trips do
    // not grow: the Plan's explicit rate is what the card *displays*, the system
    // rate is the fallback the net/gross split is *derived* from.
    db.query<{ id: number; name: string; rate_percent: string; is_system: number; deleted_at: Date | null }>(
      `SELECT id, name, rate_percent, is_system, deleted_at
         FROM tax_rates
        WHERE gym_id = ? AND (id = ? OR (is_system = 1 AND deleted_at IS NULL))
        ORDER BY is_system DESC, id ASC`,
      [gymId, plan.tax_rate_id],
    ).then(r => r.rows),
    // #512: promotion count for the Membership Plan Details modal's compact summary.
    db.query(
      `SELECT COUNT(*) AS n
       FROM promotion_membership_plans pmp
       JOIN promotions p ON p.id = pmp.promotion_id
       WHERE pmp.membership_plan_id = ? AND pmp.gym_id = ? AND p.deleted_at IS NULL`,
      [plan.id, gymId],
    ).then(r => Number(r.rows[0].n)),
    // #635 stage 1: the three Product-keyed Benefit sections (migration
    // 173), served with the plan so the Plans page renders them without three
    // extra round trips per card — same reason `products` is inlined above.
    ...(['session', 'oneoff', 'periodical'] as ProductBenefitCategory[]).map(category =>
      loadPlanBenefits(planBenefitTableForCategory(category), plan.id, gymId),
    ),
  ]);

  const today = new Date().toISOString().slice(0, 10);
  // mysql2 may return DATE columns as Date objects (not strings) depending on the
  // connection's timezone config — normalize before string-comparing.
  const toDateStr = (v: unknown): string | null =>
    v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  // #547: a price replaced earlier the same day keeps a same-day closed window,
  // so more than one row can cover today — the one that is not history wins,
  // then the most recent. Mirrors CURRENT_PRICE_SQL's ordering.
  const currentPrice = prices
    .filter(p => {
      const from = toDateStr(p.valid_from);
      const to = toDateStr(p.valid_to);
      return from != null && from <= today && (to == null || to >= today);
    })
    .sort((a, b) => {
      const historyRank = Number(a.status === 'inactive') - Number(b.status === 'inactive');
      if (historyRank !== 0) return historyRank;
      const from = String(toDateStr(b.valid_from)).localeCompare(String(toDateStr(a.valid_from)));
      return from !== 0 ? from : b.id - a.id;
    })[0] ?? null;

  // #817: `taxRate` is what the card *displays* (`null` ⇒ "Default", unchanged
  // since #413); `effectiveTaxRate` is what the net/gross split is *derived*
  // from, which for a Plan on "Default" is the gym's system rate. The rule is
  // `domain/planTaxRate.ts` — `applied_tax_rate` reports which one was used.
  const { own: taxRate, effective: effectiveTaxRate } =
    selectPlanTaxRates(taxRateRows, plan.tax_rate_id);
  const priceFields = computePriceFields({
    amount: currentPrice ? currentPrice.price : null,
    tax_rate_percent: effectiveTaxRate ? effectiveTaxRate.rate_percent : null,
    tax_behavior: plan.tax_behavior,
  });

  const billingPolicy = bpRows[0] ?? null;
  // The Plan's stored cadence, resolved once: #818's Example timeline and #915's
  // Billing Event Simulation must step by the same pair, and re-deriving it per
  // projection is how two previews of one Plan come to disagree.
  const planCadence = billingPolicy
    ? {
        interval: Number(billingPolicy.recurring_billing_interval),
        unit: billingPolicy.recurring_billing_unit as BillingDateUnit,
      }
    : null;
  // #892 — the durations are counts of this Plan's own Billing Frequency
  // periods; each projection re-binds them to the cadence it steps by, so the
  // rows and their statuses can never be stepped differently.
  const exampleTimelineDuration = toPlanDuration(
    plan.free_periods, plan.paid_periods, plan.bonus_periods, plan.pay_beforehand_periods,
    planCadence ?? DEFAULT_PLAN_DURATION_CADENCE,
    // #1130 — a Plan's own previews read the Plan's **live** `auto_renew`,
    // not a snapshot: this is the catalogue as it stands now, which is what a
    // gym owner configuring it is asking about. An assignment reads its own
    // frozen flag instead (migration 230), which is why the two can differ for
    // a member enrolled before the Plan's Auto Renew was last changed.
    // A Plan with no billing policy has no cadence to step a cycle by, so it
    // renews nothing — `billingPolicy` being null answers false.
    billingPolicy ? billingPolicy.auto_renew : false,
    // #3726 — in the catalogue, Auto Renew = No is one complete cycle and
    // nothing after it (the owner's decision: the catalogue is a simulation).
    billingPolicy ? !toPlanDurationRepeats(billingPolicy.auto_renew) : false,
  );
  // #818: the Example timeline replaces #485's Billing Events Forecast. One row
  // per billing period of the Plan's own cadence, each classified by the Plan's
  // Billing & Duration through `classifyPlanDurationPeriod()` — the same rule
  // the nightly run prices a cycle with, so the table can never advertise a
  // charge the run does not make. The price it quotes is the VAT-inclusive one
  // the Pricing section shows (`amount_incl_tax`, or the gross alone for a gym
  // with no tax rate at all, exactly as `formatPlanCurrentPrice()` falls back);
  // no tax arithmetic happens in the projection or in the frontend (#817).
  const exampleTimeline = computePlanExampleTimeline({
    duration: exampleTimelineDuration,
    cadence: planCadence,
    priceInclTax: priceFields.amount_incl_tax
      ?? (currentPrice ? parseFloat(currentPrice.price) : null),
  });

  // #547: the stored status is a projection of the validity windows, refreshed on
  // every price write — but nothing rewrites it when a window simply expires with
  // the calendar. Derive what the history displays from the dates, so a plan
  // nobody has saved since its price window ended never shows a stale badge.
  const priceHistory = prices.map(p => ({
    ...p,
    status: currentPrice && p.id === currentPrice.id
      ? (p.applied_at != null ? 'applied' : 'active')
      : 'inactive',
  }));

  // #893: a Mandatory Product is part of every Plan, so each section is
  // the stored rows plus the mandatory items this Plan has no row for yet.
  // `products` above is already the gym's active, non-deleted catalogue —
  // exactly the candidate set the rule takes — so no extra round trip.
  // #916: and each row carries the Original / Final Price the card shows — one
  // pricing pass over the merged section, so a Mandatory item the Plan has no
  // stored row for yet is quoted exactly like a configured one.
  // #3744 stage 2: an Online plan carries the `mandatory_online` Products instead.
  const online = isOnlinePlan(plan.center_access_mode);
  const sessionSection = withPlanBenefitPrices(
    mergeMandatoryBenefits(sessionBenefits, mandatoryItemsForCategory(products, 'session', online)), products);
  const oneoffSection = withPlanBenefitPrices(
    mergeMandatoryBenefits(oneoffBenefits, mandatoryItemsForCategory(products, 'oneoff', online)), products);
  const periodicalSection = withPlanBenefitPrices(
    mergeMandatoryBenefits(periodicalBenefits, mandatoryItemsForCategory(products, 'periodical', online)), products);

  // #915: the Billing Event Simulation — the same three sections the card
  // renders, projected into the billing events a member enrolling today would
  // be charged, grouped by date. A projection over the Billing Simulation
  // engine, so it cannot price a cycle differently from the nightly run; the
  // durations, the cadence and the price are the ones the Example Timeline
  // above already read.
  const billingEventSimulation = await nameSimulatedEvents(db, gymId, computePlanBillingEventSimulation({
    planName: plan.name,
    duration: exampleTimelineDuration,
    cadence: planCadence,
    membershipFeeInclTax: priceFields.amount_incl_tax
      ?? (currentPrice ? parseFloat(currentPrice.price) : null),
    items: planSimulationItems([
      { category: 'oneoff', rows: withoutDeclined('oneoff', oneoffSection, opts.declined) },
      { category: 'session', rows: withoutDeclined('session', sessionSection, opts.declined) },
      { category: 'periodical', rows: withoutDeclined('periodical', periodicalSection, opts.declined) },
    ], products),
    promotions: opts.promotions,
    // #4255 — the Members App's preview for the beneficiaries ticked on the card.
    membershipFeeUnits: opts.beneficiaries != null
      ? membershipFeeUnits(toMembershipFeeScope(plan.membership_fee_scope), opts.beneficiaries) : 1,
  }));

  // #3983: the Plan's Name and Description in every language, and the request locale's.
  const [localized] = await attachProductTranslations('plan', [plan as PlanRow & { description: string | null }], currentRequestLocale() ?? BASE_LOCALE);

  return {
    ...plan,
    translations: localized.translations,
    display_name: localized.display_name,
    display_description: localized.display_description,
    declined_benefit_keys: [...(opts.declined ?? [])],
    // #3744 stage 2: the Products this plan's sections may newly select, decided by
    // its location (`productFitsPlanLocation()`); the Admin's pickers offer these only.
    selectable_product_ids: products
      .filter((p: any) => productFitsPlanLocation(p, online))
      .map((p: any) => Number(p.id)),
    current_price: currentPrice ? currentPrice.price : null,
    price_history: priceHistory,
    billing_policy: billingPolicy,
    centers,
    member_count: memberCount,
    promotion_count: promotionCount,
    session_benefits: sessionSection,
    oneoff_benefits: oneoffSection,
    periodical_benefits: periodicalSection,
    products: products,
    tax_rate_name: taxRate ? taxRate.name : null,
    tax_rate_percent: taxRate ? taxRate.rate_percent : null,
    ...priceFields,
    // #485/#818: read-only, dynamically computed — never persisted (see docs/architecture.md).
    example_timeline: exampleTimeline,
    // #915: the same — computed on every read, persisted nowhere, charges nothing.
    billing_event_simulation: billingEventSimulation,
  };
}

/** #2495 — drops the optional lines a member declined; a mandatory one never leaves. */
function withoutDeclined(section: string, rows: any[], declined?: ReadonlySet<string>): any[] {
  if (!declined || declined.size === 0) return rows;
  return rows.filter((r) => {
    const mandatory = r.mandatory === undefined ? true : Boolean(Number(r.mandatory)) || r.mandatory === true;
    return mandatory || !declined.has(`${section}:${Number(r.product_id)}`);
  });
}

async function planExists(planId: string | string[], gymId: string): Promise<boolean> {
  const { rows } = await db.query(
    'SELECT 1 FROM membership_plans WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [planId, gymId],
  );
  return rows.length > 0;
}

// ─── Plan CRUD ────────────────────────────────────────────────────────────────

/** #3744: the Plans table's sortable columns. Default: name ascending, as before. */
const PLAN_SORT = {
  columns: {
    // #3989: the order staff set by dragging; the list's default.
    position: 'mp.position',
    name: planNameSql('mp'),
    description: planDescriptionSql('mp'),
    created_by: 'mp.created_by',
    created_at: 'mp.created_at',
    status: 'mp.lifecycle_status',
    enrollment: 'mp.enrollment_status',
    // All Centers, a Member's default center, the named Centers (by their
    // first name), then Online.
    center: `CONCAT(CASE mp.center_access_mode WHEN 'all_centers' THEN '0' WHEN 'member_default_center' THEN '1'
                      WHEN 'online' THEN '3' ELSE '2' END, '|',
                    COALESCE((SELECT MIN(sc.name) FROM membership_plan_centers smpc
                              JOIN centers sc ON sc.id = smpc.center_id
                              WHERE smpc.membership_plan_id = mp.id AND smpc.gym_id = mp.gym_id), ''))`,
  },
  defaultKey: 'position',
  tiebreaker: 'mp.id',
} as const;

/**
 * #3986: `?lifecycle_status=` takes one status or a comma-separated list of
 * them (`active,draft`). Blank entries are dropped; values are matched as
 * given, so an unknown one matches nothing, exactly as a single unknown value
 * always has.
 */
export function parsePlanStatusFilter(raw: unknown): string[] {
  if (typeof raw !== 'string') return [];
  return [...new Set(raw.split(',').map((v) => v.trim()).filter(Boolean))];
}

membershipPlansRouter.get('/', localizeCatalogueNames({ kinds: ['product'], fields: ['product_name'] }), async (req, res) => {
  const { gymId } = getTenantContext(req);
  const status = req.query.lifecycle_status as string | undefined;
  // #3818: the Members page's plan picker asks for `lifecycle_status=active`
  // (staff may assign Public and Staff Only plans alike). The rule itself is
  // enforced on assignment (`planAssignabilityRefusal()`,
  // domain/planAssignability.ts) — these filters only keep a picker from
  // offering what the API would refuse.
  const enrollment = req.query.enrollment_status as string | undefined;
  // #3744: the Plans table's Center filter (a physical Center or Online).
  const location = parsePlanLocationFilter(req.query.location);
  if (location.kind === 'error') return res.status(400).json({ error: location.error });
  // #3888: the name search, combined with the Status and Center filters.
  const nameSearch = parsePlanNameSearch(req.query.q);
  let sql = `SELECT mp.*
             FROM membership_plans mp
             WHERE mp.gym_id = ? AND mp.deleted_at IS NULL`;
  const params: (string | number)[] = [gymId];
  // #3986: the Plans page's default Status filter is "Active, Draft", sent as
  // one comma-separated list; a single value keeps matching exactly as before.
  const statuses = parsePlanStatusFilter(status);
  if (statuses.length > 0) {
    sql += ` AND mp.lifecycle_status IN (${statuses.map(() => '?').join(', ')})`;
    params.push(...statuses);
  }
  if (enrollment) { sql += ' AND mp.enrollment_status = ?'; params.push(enrollment); }
  const locationSql = planLocationFilterSql(location);
  if (locationSql) { sql += ` AND ${locationSql.sql}`; params.push(...locationSql.params); }
  if (nameSearch) {
    // #3983: the base name or any stored translation of it.
    sql += ` AND (${PLAN_NAME_SEARCH_SQL} OR EXISTS (SELECT 1 FROM membership_plan_translations mpt
               WHERE mpt.membership_plan_id = mp.id AND mpt.name LIKE ? ESCAPE '\\\\'))`;
    params.push(planNameLikePattern(nameSearch), planNameLikePattern(nameSearch));
  }
  // #3744: every column of the Plans table sorts by its header (#3697's parser).
  sql += ` ORDER BY ${parseListSort(req.query as Record<string, unknown>, PLAN_SORT).orderBy}`;
  const { rows } = await db.query<PlanRow>(sql, params);
  const enriched = await Promise.all(rows.map(p => enrichPlan(p, gymId)));
  res.json(enriched);
});

membershipPlansRouter.get('/:id', localizeCatalogueNames({ kinds: ['product'], fields: ['product_name'] }), async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { rows } = await db.query<PlanRow>(
    `SELECT mp.*
     FROM membership_plans mp
     WHERE mp.id = ? AND mp.gym_id = ? AND mp.deleted_at IS NULL`,
    [req.params.id, gymId],
  );
  if (!rows[0]) return res.status(404).json({ error: 'Plan not found' });
  res.json(await enrichPlan(rows[0], gymId));
});

// #3615 — a plan created (or set back to "gym default") takes the gym's
// concrete default tax rate (`tax_rates.is_default`), stored on the plan.
async function getDefaultTaxRateId(gymId: string): Promise<number | null> {
  const { rows } = await db.query(
    'SELECT id FROM tax_rates WHERE gym_id = ? AND is_default = 1 AND deleted_at IS NULL LIMIT 1',
    [gymId],
  );
  return rows.length > 0 ? rows[0].id : null;
}

membershipPlansRouter.post('/', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { name, description, lifecycle_status, enrollment_status, member_limit, tax_rate_id, tax_behavior } = req.body;
  if (name !== undefined && name !== null && typeof name !== 'string') {
    return res.status(400).json({ error: 'name must be a string' });
  }
  if (member_limit !== undefined && !VALID_MEMBER_LIMIT.includes(member_limit)) {
    return res.status(400).json({ error: 'member_limit must be one of: 1, 2, family' });
  }
  if (tax_behavior !== undefined && !VALID_TAX_BEHAVIORS.includes(tax_behavior)) {
    return res.status(400).json({ error: `tax_behavior must be one of: ${VALID_TAX_BEHAVIORS.join(', ')}` });
  }
  // #3983: Name and Description in the other languages (Products' `translations` payload).
  let translations: Record<string, { name: string; description: string | null }> = {};
  if (req.body.translations !== undefined) {
    const p = parseProductTranslations(req.body.translations);
    if ('error' in p) return res.status(400).json({ error: p.error });
    translations = p.value;
  }
  // #4362 stage 3 (Option A on #4397): the base (English) Name may stay empty when
  // another language names the plan; a plan named in no language is refused.
  const baseName = typeof name === 'string' ? name.trim() : '';
  if (planFallbackName(baseName, translationNames(translations)) === null) {
    return res.status(400).json({ error: 'name is required' });
  }
  const taxRateErr = await validateTaxRateId(gymId, tax_rate_id);
  if (taxRateErr) return res.status(400).json({ error: taxRateErr });
  const resolvedTaxRateId = tax_rate_id != null ? Number(tax_rate_id) : await getDefaultTaxRateId(gymId);
  // #2834 — the Membership Fee scope; a new plan defaults to one fee per assignment.
  const feeScope = parseMembershipFeeScopeInput(req.body);
  if (feeScope.kind === 'error') return res.status(400).json({ error: feeScope.error });
  // #3991: Recommended is Off unless the request turns it on.
  const recommended = parsePlanRecommendedInput(req.body);
  if (recommended.kind === 'error') return res.status(400).json({ error: recommended.error });
  // #3744/#3884: the plan's location type — Online, or physical with its
  // center applicability (All centers, Member default center, Specific
  // centers) — is its center access, written with the plan. Absent keeps the
  // default (specific centers, none named).
  const location = parsePlanCreationLocation(req.body ?? {});
  if (location.kind === 'error') {
    return res.status(400).json({ error: location.error, ...(location.code ? { code: location.code } : {}) });
  }
  const centerIds = location.kind === 'physical' ? location.centerIds : [];
  if (centerIds.length > 0) {
    const { rows: found } = await db.query<{ id: number }>(
      `SELECT id FROM centers WHERE gym_id = ? AND deleted_at IS NULL AND id IN (${centerIds.map(() => '?').join(', ')})`,
      [gymId, ...centerIds],
    );
    if (found.length !== centerIds.length) return res.status(400).json({ error: 'location center not found' });
  }
  const centerAccessMode = location.kind === 'online' ? 'online'
    : location.kind === 'physical' ? location.mode : 'specific_centers';

  const callerActor = resolveRequestActor(getTenantContext(req));
  try {
    const planId = await db.transaction(async (tx) => {
      const { insertId } = await tx.query(
        `INSERT INTO membership_plans
         (gym_id, name, description, lifecycle_status, enrollment_status, member_limit, tax_rate_id, tax_behavior,
          membership_fee_scope, center_access_mode, recommended, created_by, position)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [gymId, baseName, description ?? null,
         lifecycle_status ?? 'draft', enrollment_status ?? 'staff_only', member_limit ?? '1',
         resolvedTaxRateId, tax_behavior || 'inclusive',
         feeScope.kind === 'value' ? feeScope.value : DEFAULT_MEMBERSHIP_FEE_SCOPE, centerAccessMode,
         recommended.kind === 'value' ? recommended.value : 0, callerActor,
         await nextPlanPosition(tx, gymId)],
      );
      for (const centerId of centerIds) {
        await tx.query(
          'INSERT INTO membership_plan_centers (gym_id, membership_plan_id, center_id) VALUES (?, ?, ?)',
          [gymId, insertId, centerId],
        );
      }
      await writeProductTranslations('plan', tx, insertId, translations);
      return insertId;
    });
    const { rows: created } = await db.query<PlanRow>('SELECT * FROM membership_plans WHERE id = ?', [planId]);
    const row = created[0];
    recordAudit(req, { action: 'create', entityType: 'membership_plan', entityId: row.id, next: row });
    res.status(201).json(await enrichPlan(row, gymId));
  } catch (err: any) {
    handleDupEntry(err, res, next, 'A plan with this name already exists.');
  }
});

// ─── Display order (#3989) ───────────────────────────────────────────────────

/**
 * #3989: staff drag a Plan to a new place in the Plans section. `order` is the
 * ids of the plans the page shows, in their new order (a filtered view sends
 * only what it shows); `reorderPositions()` writes that order into the slots
 * those plans already hold, so a plan the view hides never moves. Registered
 * before `PUT /:id`, which would read `order` as an id. Answers the gym's
 * plans' `{ id, position }` in the new order.
 */
membershipPlansRouter.put('/order', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const result = await db.transaction((tx) => reorderPlans(tx, gymId, req.body?.order));
    if (result.kind === 'error') return res.status(400).json({ error: result.error });
    const { rows } = await db.query<{ id: number; position: number }>(
      'SELECT id, position FROM membership_plans WHERE gym_id = ? AND deleted_at IS NULL ORDER BY position ASC, id ASC',
      [gymId],
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

membershipPlansRouter.put('/:id', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { name, description, lifecycle_status, enrollment_status, member_limit, tax_rate_id, tax_behavior } = req.body;

  const VALID_LIFECYCLE = ['draft', 'active', 'paused', 'inactive'];
  const VALID_ENROLLMENT = ['public', 'staff_only'];
  if (lifecycle_status && !VALID_LIFECYCLE.includes(lifecycle_status)) {
    return res.status(400).json({ error: 'Invalid lifecycle_status' });
  }
  if (enrollment_status && !VALID_ENROLLMENT.includes(enrollment_status)) {
    return res.status(400).json({ error: 'Invalid enrollment_status' });
  }
  if (tax_behavior !== undefined && !VALID_TAX_BEHAVIORS.includes(tax_behavior)) {
    return res.status(400).json({ error: `tax_behavior must be one of: ${VALID_TAX_BEHAVIORS.join(', ')}` });
  }
  const taxRateErr = await validateTaxRateId(gymId, tax_rate_id);
  if (taxRateErr) return res.status(400).json({ error: taxRateErr });
  // #3991: absent keeps the stored Recommended flag.
  const recommended = parsePlanRecommendedInput(req.body);
  if (recommended.kind === 'error') return res.status(400).json({ error: recommended.error });
  // #3983: absent keeps the stored translations; a locale given blank clears it.
  let translations: Record<string, { name: string; description: string | null }> | null = null;
  let cleared: string[] = [];
  if (req.body.translations !== undefined) {
    const p = parseProductTranslations(req.body.translations);
    if ('error' in p) return res.status(400).json({ error: p.error });
    translations = p.value;
    cleared = clearedLocales(req.body.translations, p.value);
  }
  // #4091: a plan is saved whatever its lifecycle status. The edit form always
  // sends the stored Enrollment Status back, so refusing any enrollment value on
  // a non-active plan refused every save of a Draft. Only a *change* of
  // enrollment is still refused on a plan that will not be active — the rule
  // `PUT /:id/enrollment` applies.
  if (enrollment_status) {
    const { rows: storedPlan } = await db.query<{ lifecycle_status: string; enrollment_status: string }>(
      'SELECT lifecycle_status, enrollment_status FROM membership_plans WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [req.params.id, gymId],
    );
    if (!storedPlan[0]) return res.status(404).json({ error: 'Plan not found' });
    const nextLifecycle = lifecycle_status ?? storedPlan[0].lifecycle_status;
    if (enrollment_status !== storedPlan[0].enrollment_status && nextLifecycle !== 'active') {
      return res.status(400).json({ error: 'enrollment can only be changed when lifecycle_status is active' });
    }
  }
  if (member_limit !== undefined && !VALID_MEMBER_LIMIT.includes(member_limit)) {
    return res.status(400).json({ error: 'member_limit must be one of: 1, 2, family' });
  }
  // #635 §7: Billing & Duration. Each field is independently optional — the
  // section's Save sends all three, but a caller touching only `name` must not
  // have the plan's duration wiped, hence the "field present in body" gate below.
  const durations: Record<string, number | null> = {};
  for (const field of DURATION_FIELDS) {
    const parsed = parseDurationPeriods(req.body[field], field);
    if (typeof parsed === 'string') return res.status(400).json({ error: parsed });
    durations[field] = parsed;
  }
  // #635 stage 13: the Pre-paid Duration is a slice of the Paid Duration, the
  // Promotion's own 0..paid bound (`validatePayBeforehandMonths`), counted in
  // this Plan's Billing Frequency periods since #892.
  // Checked against the plan as it will stand, because either field can be sent
  // on its own and either one alone can break the bound.
  if ('pay_beforehand_periods' in req.body || 'paid_periods' in req.body) {
    const { rows: current } = await db.query(
      `SELECT paid_periods, pay_beforehand_periods FROM membership_plans
       WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [req.params.id, gymId],
    );
    if (!current[0]) return res.status(404).json({ error: 'Plan not found' });
    const nextPaid = 'paid_periods' in req.body ? durations.paid_periods : current[0].paid_periods;
    const nextPrepaid = 'pay_beforehand_periods' in req.body
      ? durations.pay_beforehand_periods : current[0].pay_beforehand_periods;
    if (nextPrepaid != null && Number(nextPrepaid) > Number(nextPaid ?? 0)) {
      return res.status(400).json({ error: 'pay_beforehand_periods cannot exceed paid_periods' });
    }
  }
  // Shrinking the cap must not orphan Members already covered by an active
  // Membership on this plan (#374 — the limit is enforced server-side).
  if (member_limit && member_limit !== 'family') {
    const cap = parseInt(member_limit, 10);
    // #2125 M6b-22: each active assignment's current plan snapshot and its own beneficiaries.
    const { rows: over } = await db.query(
      `SELECT COUNT(*) AS n FROM (
         SELECT pa.id
         FROM plan_snapshots pa
         JOIN plan_snapshot_beneficiaries pab ON pab.plan_snapshot_id = pa.id AND pab.gym_id = pa.gym_id
         WHERE pa.membership_plan_id = ? AND pa.gym_id = ? AND pa.status IN (${RUNNING_ASSIGNMENT_STATUSES_SQL})
           AND pa.anchor_plan_snapshot_id IS NOT NULL
           AND ${isCurrentAssignmentSnapshotSql('pa')}
         GROUP BY pa.id
         HAVING COUNT(*) > ?
       ) over_limit`,
      [req.params.id, gymId, cap],
    );
    if (Number(over[0].n) > 0) {
      return res.status(400).json({ error: 'Cannot reduce the member limit below the covered Members of an existing active Membership.' });
    }
  }

  // #4033: activating a Plan is refused while a Product it configures is
  // Inactive or Deleted; the status is left as it was.
  if (lifecycle_status === 'active') {
    const { rows: stored } = await db.query(
      'SELECT lifecycle_status FROM membership_plans WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [req.params.id, gymId],
    );
    if (stored[0] && isActivation(stored[0].lifecycle_status, lifecycle_status)) {
      const blocking = await planBlockingProducts(gymId, Number(req.params.id));
      if (blocking.length > 0) return res.status(409).json(inactiveProductsBody('membership_plan', blocking));
    }
  }

  const callerActor = resolveRequestActor(getTenantContext(req));
  try {
    const rowCount = await db.transaction(async (tx) => {
    const { rowCount } = await tx.query(
      `UPDATE membership_plans SET
        name              = COALESCE(?, name),
        description       = IF(?, ?, description),
        lifecycle_status  = COALESCE(?, lifecycle_status),
        enrollment_status = COALESCE(?, enrollment_status),
        member_limit      = COALESCE(?, member_limit),
        tax_rate_id       = COALESCE(?, tax_rate_id),
        tax_behavior      = COALESCE(?, tax_behavior),
        free_periods       = IF(?, ?, free_periods),
        paid_periods       = IF(?, ?, paid_periods),
        bonus_periods      = IF(?, ?, bonus_periods),
        pay_beforehand_periods = IF(?, ?, pay_beforehand_periods),
        recommended       = IF(?, ?, recommended),
        modified_at       = UTC_TIMESTAMP(),
        modified_by       = ?
       WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [
        name?.trim() ?? null,
        'description' in req.body ? 1 : 0, description ?? null,
        lifecycle_status ?? null,
        enrollment_status ?? null,
        member_limit ?? null,
        tax_rate_id != null ? Number(tax_rate_id) : null,
        tax_behavior ?? null,
        // COALESCE can't express "clear this back to NULL", which Billing &
        // Duration needs — an emptied field means "not configured", not 0. The
        // IF(present, value, current) pair writes only the fields actually sent.
        'free_periods' in req.body ? 1 : 0, durations.free_periods,
        'paid_periods' in req.body ? 1 : 0, durations.paid_periods,
        'bonus_periods' in req.body ? 1 : 0, durations.bonus_periods,
        'pay_beforehand_periods' in req.body ? 1 : 0, durations.pay_beforehand_periods,
        recommended.kind === 'value' ? 1 : 0, recommended.kind === 'value' ? recommended.value : 0,
        callerActor,
        req.params.id, gymId,
      ],
    );
      if (translations && (rowCount ?? 0) > 0) {
        await writeProductTranslations('plan', tx, Number(req.params.id), translations, cleared);
      }
      // #4362 stage 3: the base (English) Name may be emptied while another language
      // still names the plan; a save that leaves it named in no language is refused.
      if ((rowCount ?? 0) > 0) {
        const { rows: named } = await tx.query<{ n: string | null }>(
          `SELECT ${planNameSql('mp')} AS n FROM membership_plans mp WHERE mp.id = ? AND mp.gym_id = ?`,
          [req.params.id, gymId],
        );
        if (!named[0]?.n) throw Object.assign(new Error('name is required'), { status: 400 });
      }
      return rowCount;
    });
    if (rowCount === 0) return res.status(404).json({ error: 'Plan not found' });
    let { rows } = await db.query('SELECT * FROM membership_plans WHERE id = ?', [req.params.id]);
    // #1514: the image key carries the plan's name, so a rename moves it.
    if (rows[0]?.image_url) {
      const migrated = await migratePlanImageOnRename(gymId, await gymStorageFolderPrefix(gymId), {
        id: rows[0].id, name: rows[0].name, image_url: rows[0].image_url,
        image_thumbnail_url: rows[0].image_thumbnail_url,
      });
      if (migrated) rows = (await db.query('SELECT * FROM membership_plans WHERE id = ?', [req.params.id])).rows;
    }
    recordAudit(req, { action: 'update', entityType: 'membership_plan', entityId: req.params.id, next: translations ? { ...rows[0], translations } : rows[0] });
    res.json(await enrichPlan(rows[0], gymId));
  } catch (err: any) {
    handleDupEntry(err, res, next, 'A plan with this name already exists.');
  }
});

// ─── Image (#1514) ─────────────────────────────────────────────────────────────
// `POST`/`DELETE /:id/image` are the only writers of `membership_plans.image_url`
// / `image_thumbnail_url`. They touch nothing else of the plan (pricing,
// benefits, billing, assignments). Processing and limits are the Member photo's.

async function loadPlanForImage(req: Request, res: any, requirePrefix: boolean) {
  const { gymId } = getTenantContext(req);
  const { rows } = await db.query(
    `SELECT ${PLAN_IMAGE_COLUMNS} FROM membership_plans WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
    [req.params.id, gymId],
  );
  const row = rows[0];
  if (!row) { res.status(404).json({ error: 'Plan not found' }); return null; }
  const folderPrefix = await gymStorageFolderPrefix(gymId);
  if (!folderPrefix && requirePrefix) {
    res.status(STORAGE_NOT_INITIALIZED.status).json(STORAGE_NOT_INITIALIZED.body);
    return null;
  }
  return {
    gymId, folderPrefix,
    plan: { id: row.id, name: row.name, image_url: row.image_url, image_thumbnail_url: row.image_thumbnail_url },
  };
}

async function readPlanForImageAnswer(gymId: string, id: number | string) {
  const { rows } = await db.query<PlanRow>(
    'SELECT * FROM membership_plans WHERE id = ? AND gym_id = ?',
    [id, gymId],
  );
  return enrichPlan(rows[0], gymId);
}

membershipPlansRouter.post('/:id/image', requireRole('admin'), memberImageUploadRateLimit, memberImageBodyParser, async (req, res, next) => {
  try {
    const parsed = await parseMemberImageRequest(req);
    if (isMemberImageRefusal(parsed)) return res.status(parsed.status).json(parsed.body);
    const context = await loadPlanForImage(req, res, true);
    if (!context) return;
    const { gymId, plan } = context;
    const stored = await storePlanImage({
      gymId, folderPrefix: context.folderPrefix as string, plan, images: parsed,
      modifiedBy: resolveRequestActor(getTenantContext(req)),
    });
    if (isMemberImageRefusal(stored)) return res.status(stored.status).json(stored.body);
    recordAudit(req, {
      action: 'update', entityType: 'membership_plan', entityId: plan.id, entityName: plan.name,
      previous: { image_url: plan.image_url }, next: { image_url: stored.image_url },
    });
    res.json(await readPlanForImageAnswer(gymId, plan.id));
  } catch (err) { next(err); }
});

membershipPlansRouter.delete('/:id/image', requireRole('admin'), async (req, res, next) => {
  try {
    const context = await loadPlanForImage(req, res, false);
    if (!context) return;
    const { gymId, folderPrefix, plan } = context;
    await clearPlanImage({ gymId, folderPrefix, plan, modifiedBy: resolveRequestActor(getTenantContext(req)) });
    recordAudit(req, {
      action: 'update', entityType: 'membership_plan', entityId: plan.id, entityName: plan.name,
      previous: { image_url: plan.image_url }, next: { image_url: null },
    });
    res.json(await readPlanForImageAnswer(gymId, plan.id));
  } catch (err) { next(err); }
});

membershipPlansRouter.delete('/:id', requireRole('admin'), async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { rows: active } = await db.query(
    // #2125 M6b-22: the assignments' current plan snapshots.
    `SELECT COUNT(*) AS n FROM ${GYM_ASSIGNMENT_ROWS_SQL} um
     WHERE um.membership_plan_id = ? AND um.status IN (${RUNNING_ASSIGNMENT_STATUSES_SQL})`,
    [gymId, req.params.id],
  );
  if (Number(active[0].n) > 0) {
    return res.status(400).json({ error: 'Cannot delete a plan with active memberships.' });
  }
  const callerActor = resolveRequestActor(getTenantContext(req));
  const { rowCount } = await db.query(
    `UPDATE membership_plans SET deleted_at = UTC_TIMESTAMP(), deleted_by = ?, enrollment_status = 'staff_only'
     WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
    [callerActor, req.params.id, gymId],
  );
  if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Plan not found' });
  recordAudit(req, { action: 'delete', entityType: 'membership_plan', entityId: req.params.id });
  res.status(204).send();
});

// ─── Assign to Member(s) (#376) ────────────────────────────────────────────────
// Instantiates the Plan into a new Membership for one or more existing
// Members, snapshotting the Plan's current charge benefits onto the
// Membership (so later Plan edits never retroactively change it), applying
// the Promotions the caller selected (#2809: `promotion_ids`, never every
// Promotion targeting the Plan), and emitting the same creation billing event
// as POST /user-memberships (P1.6 ledger).

// #2879: the beneficiaries are judged against the owner's family (`ownerFamilyMemberIds()`).

membershipPlansRouter.post('/:id/assign', requireRole('admin'), async (req, res, next) => {
  const { gymId, userId, role } = getTenantContext(req);
  // #958 / #1182 — who assigned the plan, the plain-text snapshot written onto
  // every row this route inserts. The third and last of the creation paths.
  const actorText = resolveRequestActor(getTenantContext(req));
  const { member_ids, owner_member_id, starts_at } = req.body;
  // #2809: the Promotions staff chose for this assignment. Omitted or empty
  // means none — the route no longer applies every Promotion targeting the Plan.
  const promotionIds = parsePromotionIds(req.body?.promotion_ids);
  if (promotionIds === null) {
    return res.status(400).json({ error: 'promotion_ids must be an array of promotion ids' });
  }

  const { rows: planRows } = await db.query(
    // `name` is only wording — it is what #956's replacement warning calls the
    // Plan being assigned.
    `SELECT mp.id, ${planNameSql('mp')} AS name, mp.member_limit, mp.lifecycle_status, mp.enrollment_status
       FROM membership_plans mp WHERE mp.id = ? AND mp.gym_id = ? AND mp.deleted_at IS NULL`,
    [req.params.id, gymId],
  );
  if (planRows.length === 0) return res.status(404).json({ error: 'Plan not found' });
  const plan = planRows[0];
  // #3818: staff may assign any Active plan, Public or Staff Only; a Draft,
  // paused or inactive one is refused here as on every other staff path.
  const assignRefusal = planAssignabilityRefusal(plan, 'staff');
  if (assignRefusal) return res.status(400).json({ error: assignRefusal });

  // #2879: staff choose the beneficiaries from the owner's family, and the owner (the
  // payer) need not be one of them. `beneficiary_member_ids` names them; the legacy
  // `member_ids` shape (which always includes the owner) is still read.
  const parsedBeneficiaries = parseBeneficiaryIds(req.body?.beneficiary_member_ids);
  if (parsedBeneficiaries === null) {
    return res.status(400).json({ error: 'beneficiary_member_ids must be an array of member ids' });
  }
  let beneficiaryIds: number[];
  const ownerId = Number(owner_member_id);
  if (parsedBeneficiaries !== undefined) {
    if (parsedBeneficiaries.length === 0) {
      return res.status(400).json({ error: 'beneficiary_member_ids must be a non-empty array' });
    }
    if (!Number.isInteger(ownerId) || ownerId <= 0) {
      return res.status(400).json({ error: 'owner_member_id is required' });
    }
    beneficiaryIds = parsedBeneficiaries;
  } else {
    if (!Array.isArray(member_ids) || member_ids.length === 0) {
      return res.status(400).json({ error: 'member_ids must be a non-empty array' });
    }
    beneficiaryIds = [...new Set(member_ids.map((id: any) => Number(id)))];
    if (!owner_member_id || !beneficiaryIds.includes(ownerId)) {
      return res.status(400).json({ error: 'owner_member_id must be one of the selected member_ids' });
    }
  }
  if (!starts_at) return res.status(400).json({ error: 'starts_at is required' });
  const requiredCount = requiredBeneficiaryCount(plan.member_limit);
  if (requiredCount != null && beneficiaryIds.length !== requiredCount) {
    return res.status(400).json({ error: `This plan requires exactly ${plan.member_limit} member(s).`, code: 'beneficiary_count' });
  }

  const { rows: ownerRows } = await db.query(
    'SELECT id FROM members WHERE gym_id = ? AND deleted_at IS NULL AND id = ?', [gymId, ownerId],
  );
  if (ownerRows.length === 0) {
    return res.status(400).json({ error: 'One or more selected members were not found.' });
  }
  // #3355 stage 1: no new purchase while the owner's current one awaits payment.
  if (await refuseWhilePurchasePending(db, gymId, ownerId, res)) return;
  const familyMemberIds = await ownerFamilyMemberIds(db, gymId, ownerId);
  const selectionError = beneficiarySelectionError({ limit: plan.member_limit, familyMemberIds, beneficiaryIds });
  if (selectionError) {
    if (selectionError.code === 'beneficiary_not_in_family') {
      // A member of another gym, a deleted one and one that does not exist are outside
      // the family too; the legacy message is kept for them.
      const placeholders = selectionError.member_ids.map(() => '?').join(',');
      const { rows: found } = await db.query(
        `SELECT id FROM members WHERE gym_id = ? AND deleted_at IS NULL AND id IN (${placeholders})`,
        [gymId, ...selectionError.member_ids],
      );
      if (found.length !== selectionError.member_ids.length) {
        return res.status(400).json({ error: 'One or more selected members were not found.' });
      }
    }
    return res.status(400).json(selectionError);
  }
  const ownerIsBeneficiary = beneficiaryIds.includes(ownerId);

  const eff = await currentPlanPrice(Number(req.params.id), gymId);
  if (!eff) return res.status(404).json({ error: 'Plan not found' });

  // #2809: the selection is validated as a set before anything is created —
  // targeting, window, Only New Members (for the owner, against the pending
  // assignment) and stacking — by the rule #628's Assign New Plan uses, so an
  // invalid selection never leaves a half-configured Draft behind.
  const promoError = await validatePromotionSelection(gymId, Number(req.params.id), [...new Set(promotionIds)], ownerId);
  if (promoError) return res.status(promoError.status).json({ error: promoError.error });

  // #1184 stage 3: optional benefits declined for this assignment, validated by
  // the one rule every assignment path shares.
  const declinedResult = await resolveDeclinedBenefits(gymId, Number(req.params.id), req.body?.declined_benefits);
  if (declinedResult.error !== undefined) return res.status(400).json({ error: declinedResult.error });

  // #1108 stage 1: the assignment is created as a **Draft**, so #956's one-plan
  // check no longer runs here — it runs on the `draft -> active` commit
  // (`POST /user-memberships/:id/activate`), which is where the supersede, the
  // `confirm` and the 409 live now. #956's all-or-nothing reasoning is
  // unaffected: this route still creates exactly one assignment covering every
  // selected member, and that one assignment is committed, or not, as a whole.
  try {
    const outcome = await db.transaction(async (tx) => {
      // #4434: an owner whose In Cart Product Set already holds a plan keeps it; the new plan joins that
      // cart as an assignment of its own, an Assigned Plan row like any other, and nothing in the cart
      // is replaced. The selected Promotions are applied onto that plan's own snapshot in this
      // transaction, as the cart's own plan route applies them.
      // #4704: an Add keeps the running plans, so the cart carries them before the new one joins it.
      if (parseConflictResolution(req.body) === 'add') {
        await carryRunningPlansInCart(tx, { gymId, ownerMemberId: ownerId, actor: { name: actorText } });
      }
      const cartSetId = await ownerCartHoldingPlans(tx, gymId, ownerId);
      if (cartSetId != null) {
        const uniquePromotionIds = [...new Set(promotionIds)];
        const { setId, assignmentId } = await addPlanAssignmentToCart(tx, {
          gymId, ownerMemberId: ownerId, cartSetId,
          membershipPlanId: Number(req.params.id),
          startsAt: String(starts_at).slice(0, 10), endsAt: null,
          membershipFeePrice: eff.plan_price_id != null ? eff.price : null,
          basePrice: eff.base_price ?? null,
          discountReason: null, discountExpiresAt: null,
          declinedBenefits: declinedResult.declined,
          actor: { name: actorText },
          beneficiaryIds,
        });
        await recordStatusChange(tx, {
          gymId, userMembershipId: assignmentId, memberId: ownerId,
          previousStatus: null, newStatus: ASSIGNMENT_CREATION_STATUS,
          source: sourceForRole(role), actorUserId: userId,
        });
        await ensurePlanPromotionRequiredLines(tx, {
          gymId, planSnapshotId: assignmentId, promotionIds: uniquePromotionIds,
          confirmed: req.body?.confirm_required_products === true,
        });
        for (const promotionId of uniquePromotionIds) {
          await applyPromotionToProductSet(tx, gymId, actorText, setId, promotionId, { planSnapshotId: assignmentId });
        }
        await syncMandatoryQuantities(tx, gymId, setId);
        await syncDraftAssignment(tx, gymId, setId);
        return { kind: 'added_to_cart' as const, insertId: assignmentId };
      }
      // #635 stage 2 — the commercial configuration (Billing & Duration,
      // cadence, regular fee, and the three benefit sections) is frozen onto
      // the assignment here, so every assignment entry point captures the same
      // set. Stage 4 removed the separate #376 charge-benefit snapshot this
      // used to sit next to: Charge Benefits no longer exist.
      // #1325 PR 3e: a ProductSet Draft from birth, owned by the paying member
      // and covering the rest through the chain.
      const { setId, assignmentId: insertId } = await createDraftSetForAssignment(tx, {
        gymId, ownerMemberId: ownerId,
        membershipPlanId: Number(req.params.id),
        startsAt: String(starts_at).slice(0, 10), endsAt: null,
        membershipFeePrice: eff.plan_price_id != null ? eff.price : null,
        basePrice: eff.base_price ?? null,
        discountReason: null, discountExpiresAt: null,
        declinedBenefits: declinedResult.declined,
        actor: { name: actorText },
      });
      await recordStatusChange(tx, {
        gymId, userMembershipId: insertId, memberId: ownerId,
        previousStatus: null, newStatus: ASSIGNMENT_CREATION_STATUS,
        source: sourceForRole(role), actorUserId: userId,
      });
      if (!ownerIsBeneficiary) {
        const planSnapshotId = await primaryPlanSnapshotId(tx, gymId, setId);
        if (planSnapshotId != null) await setOwnerIsBeneficiary(tx, gymId, planSnapshotId, false);
      }
      for (const memberId of beneficiaryIds) {
        if (memberId === ownerId) continue;
        await addCoverage(tx, { gymId, productSetId: setId, memberId, isOwner: false });
      }
      // #3651: a chosen Plan Promotion's mandatory Products the plan does not include are added to
      // the snapshot once staff confirmed them; unconfirmed, the 409 rolls this whole Draft back.
      const requiredSnapshotId = await primaryPlanSnapshotId(tx, gymId, setId);
      if (requiredSnapshotId != null) {
        await ensurePlanPromotionRequiredLines(tx, {
          gymId, planSnapshotId: requiredSnapshotId, promotionIds: [...new Set(promotionIds)],
          confirmed: req.body?.confirm_required_products === true,
        });
      }
      // #3682: the Draft's lines were allocated when it was created, while its only beneficiary was
      // the owner; re-allocate them now the plan's members are the selected ones, so an Individual
      // Product the plan includes is never left on the owner merely for paying.
      await syncMandatoryQuantities(tx, gymId, setId);
      await syncDraftAssignment(tx, gymId, setId);
      return { kind: 'created' as const, insertId };
    });
    const insertId = outcome.insertId;

    // #2809: only the Promotions staff selected are applied, after the Draft
    // commits (each apply runs its own transaction). The selection was
    // validated above, so a failure here means a Promotion changed in between —
    // surfaced rather than assigning the plan without what was asked for.
    // #4434: a plan added to the cart had its Promotions applied inside the transaction above.
    if (outcome.kind === 'created') {
      for (const promotionId of [...new Set(promotionIds)]) {
        await applyPromotionToMembership(gymId, userId, sourceForRole(role), insertId, promotionId, actorText);
      }
    }

    const { rows } = await db.query(`${MEMBERSHIP_LIST_SELECT} WHERE um.id = ?`, [gymId, insertId]);
    const { rows: coveredMembers } = await db.query(MEMBERSHIP_MEMBERS_SELECT, [insertId, gymId]);
    recordAudit(req, {
      action: 'assign_plan', entityType: 'user_membership', entityId: insertId, next: rows[0],
    });
    recordDeclinedBenefitsAudit(req, insertId, declinedResult.declined);
    res.status(201).json({ ...rows[0], members: coveredMembers, applied_promotion_ids: [...new Set(promotionIds)] });
  } catch (err: any) {
    // #2966 stage 3: `in_flight` names the version, so the Admin can add the plan to it as a snapshot.
    if (err?.status && err.body) return res.status(err.status).json(err.body);
    if (err?.status) return res.status(err.status).json({ error: err.message, ...(err.code === 'in_flight' ? { code: 'in_flight', product_set_id: err.productSetId } : {}) });
    // #956 (migration 213): a Member holds at most one live Membership Plan.
    // Since #1108 stage 1 this route inserts a Draft, whose `active_member_key`
    // is NULL, so the restored UNIQUE index cannot fire here at all — the
    // serialisation it provides now belongs to the `draft -> active` commit.
    // The handler stays because the insert can still hit another unique key.
    handleDupEntry(err, res, next, 'One of the selected members already has an active Membership Plan.');
  }
});

// ─── Duplicate ────────────────────────────────────────────────────────────────

membershipPlansRouter.post('/:id/duplicate', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { rows: origRows } = await db.query(
    'SELECT * FROM membership_plans WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [req.params.id, gymId],
  );
  if (origRows.length === 0) return res.status(404).json({ error: 'Plan not found' });
  const orig = origRows[0];
  const callerMemberId = await getCallerMembershipId(req);
  const callerActor = resolveRequestActor(getTenantContext(req));

  try {
    const newPlanId = await db.transaction(async (tx) => {
      const { insertId } = await tx.query(
        `INSERT INTO membership_plans
         (gym_id, name, description, lifecycle_status, enrollment_status, member_limit, tax_rate_id, tax_behavior,
          membership_fee_scope, free_periods, paid_periods, bonus_periods, pay_beforehand_periods, created_by, position)
         VALUES (?, ?, ?, 'draft', 'staff_only', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [gymId, orig.name?.trim() ? `${orig.name} (Copy)` : '', orig.description ?? null, orig.member_limit, orig.tax_rate_id, orig.tax_behavior,
         // #2834 — the Membership Fee scope is part of the Plan's pricing.
         toMembershipFeeScope(orig.membership_fee_scope),
         // #635: Billing & Duration is part of the plan's commercial config, so
         // a copy that dropped it would quietly differ from its original.
         orig.free_periods ?? null, orig.paid_periods ?? null, orig.bonus_periods ?? null,
         orig.pay_beforehand_periods ?? null, callerActor, await nextPlanPosition(tx, gymId)],
      );
      // #3983: the copy keeps the source's translations.
      await copyProductTranslations('plan', 'plan', tx, orig.id, insertId);
      // #4362 stage 3: a plan with no English name is told from its copy by the
      // names it has, so each language's name carries the suffix instead.
      if (!orig.name?.trim()) {
        await tx.query(
          `UPDATE membership_plan_translations SET name = CONCAT(name, ' (Copy)')
            WHERE membership_plan_id = ? AND TRIM(COALESCE(name, '')) <> ''`,
          [insertId],
        );
      }

      // Copy billing policy
      const { rows: bp } = await tx.query(
        'SELECT * FROM billing_policies WHERE membership_plan_id = ? AND gym_id = ?',
        [req.params.id, gymId],
      );
      if (bp.length > 0) {
        const b = bp[0];
        await tx.query(
          `INSERT INTO billing_policies
           (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit, auto_renew)
           VALUES (?, ?, ?, ?, ?)`,
          [gymId, insertId, b.recurring_billing_interval, b.recurring_billing_unit, b.auto_renew],
        );
      }

      // Copy prices
      const { rows: prices } = await tx.query(
        'SELECT * FROM membership_plan_prices WHERE membership_plan_id = ? AND gym_id = ?',
        [req.params.id, gymId],
      );
      for (const p of prices) {
        // #547: the copy carries the VAT snapshot and the price's place in the
        // history, but never the "applied to assigned plans" marker — the new
        // plan has no Assigned Plans yet.
        await tx.query(
          `INSERT INTO membership_plan_prices
             (gym_id, membership_plan_id, price, valid_from, valid_to, status, tax_rate_id, tax_rate_percent)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [gymId, insertId, p.price, p.valid_from, p.valid_to,
           p.status === 'inactive' ? 'inactive' : 'active', p.tax_rate_id ?? null, p.tax_rate_percent ?? null],
        );
      }

      // #635 stage 4: Included Services (`plan_allowances`) is retired, so there
      // are no allowances to copy. Which activities the copy may be used for is
      // the Activity Type's own `activity_type_eligible_plans` list, which names
      // the original plan — a copy is a new plan and starts off named by none.

      // Copy centers (#2383: and the access mode)
      await tx.query(
        'UPDATE membership_plans SET center_access_mode = (SELECT center_access_mode FROM (SELECT center_access_mode FROM membership_plans WHERE id = ? AND gym_id = ?) src), online_access = (SELECT online_access FROM (SELECT online_access FROM membership_plans WHERE id = ? AND gym_id = ?) src2) WHERE id = ? AND gym_id = ?',
        [req.params.id, gymId, req.params.id, gymId, insertId, gymId],
      );
      const { rows: centers } = await tx.query(
        'SELECT * FROM membership_plan_centers WHERE membership_plan_id = ? AND gym_id = ?',
        [req.params.id, gymId],
      );
      for (const c of centers) {
        await tx.query(
          'INSERT INTO membership_plan_centers (gym_id, membership_plan_id, center_id) VALUES (?, ?, ?)',
          [gymId, insertId, c.center_id],
        );
      }

      // #635 stage 1: Session / One-off / Period Benefits. `created_by_membership_id`
      // records who made the copy, not who configured the original.
      for (const category of ['session', 'oneoff', 'periodical'] as ProductBenefitCategory[]) {
        const table = planBenefitTableForCategory(category);
        // #896 stage 2: the `(action, value)` pricing treatment travels with the
        // quantity — Duplicate is a copy, not a re-configuration. #918: so does
        // a Session Benefit's renewal Frequency, for the same reason — a copy of
        // a Plan granting 2 sessions a week must not read as a one-time 2.
        const sessionFrequency = category === 'session';
        const { rows: benefits } = await tx.query(
          // #3629: a One per Member Product's line is copied as one per member.
          `SELECT b.product_id, IF(p.one_per_member = 1, ${ONE_PER_MEMBER_PLAN_QUANTITY}, b.quantity) AS quantity,
                  b.\`action\`, b.\`value\`, b.mandatory,
                  b.direct_adjustment_action, b.direct_adjustment_value${sessionFrequency ? ', b.frequency' : ''}
             FROM ${table} b
             JOIN products p ON p.id = b.product_id AND p.gym_id = b.gym_id
            WHERE b.membership_plan_id = ? AND b.gym_id = ?`,
          [req.params.id, gymId],
        );
        for (const b of benefits) {
          await tx.query(
            `INSERT INTO ${table}
               (gym_id, membership_plan_id, product_id, quantity, \`action\`, \`value\`,
                mandatory, direct_adjustment_action, direct_adjustment_value,
                created_by_membership_id${sessionFrequency ? ', frequency' : ''})
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?${sessionFrequency ? ', ?' : ''})`,
            [
              gymId, insertId, b.product_id, b.quantity, b.action, b.value,
              b.mandatory ? 1 : 0,
              b.direct_adjustment_action ?? null, b.direct_adjustment_value ?? null, callerMemberId,
              ...(sessionFrequency ? [b.frequency ?? null] : []),
            ],
          );
        }
      }

      return insertId;
    });

    const { rows } = await db.query('SELECT * FROM membership_plans WHERE id = ?', [newPlanId]);
    res.status(201).json(await enrichPlan(rows[0], gymId));
  } catch (err) {
    next(err);
  }
});

// ─── Archive ──────────────────────────────────────────────────────────────────

membershipPlansRouter.post('/:id/archive', requireRole('admin'), async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { rows: active } = await db.query(
    // #2125 M6b-22: the assignments' current plan snapshots.
    `SELECT COUNT(*) AS n FROM ${GYM_ASSIGNMENT_ROWS_SQL} um
     WHERE um.membership_plan_id = ? AND um.status IN (${RUNNING_ASSIGNMENT_STATUSES_SQL})`,
    [gymId, req.params.id],
  );
  if (Number(active[0].n) > 0) {
    return res.status(400).json({ error: 'Cannot deactivate a plan with active memberships.' });
  }
  const callerActor = resolveRequestActor(getTenantContext(req));
  const { rowCount } = await db.query(
    `UPDATE membership_plans
     SET lifecycle_status = 'inactive', enrollment_status = 'staff_only', modified_at = UTC_TIMESTAMP(), modified_by = ?
     WHERE id = ? AND gym_id = ? AND lifecycle_status = 'active' AND deleted_at IS NULL`,
    [callerActor, req.params.id, gymId],
  );
  if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Plan not found or not active' });
  const { rows } = await db.query('SELECT * FROM membership_plans WHERE id = ?', [req.params.id]);
  res.json(await enrichPlan(rows[0], gymId));
});

// ─── Enrollment toggle ────────────────────────────────────────────────────────

membershipPlansRouter.put('/:id/enrollment', requireRole('admin'), async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { enrollment_status } = req.body;
  if (!['public', 'staff_only'].includes(enrollment_status)) {
    return res.status(400).json({ error: 'enrollment_status must be public or staff_only' });
  }
  const { rows: plan } = await db.query(
    'SELECT lifecycle_status FROM membership_plans WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [req.params.id, gymId],
  );
  if (plan.length === 0) return res.status(404).json({ error: 'Plan not found' });
  if (['public', 'staff_only'].includes(enrollment_status) && plan[0].lifecycle_status !== 'active') {
    return res.status(400).json({ error: 'Cannot open enrollment on a non-active plan' });
  }
  const callerActor = resolveRequestActor(getTenantContext(req));
  await db.query(
    'UPDATE membership_plans SET enrollment_status = ?, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
    [enrollment_status, callerActor, req.params.id, gymId],
  );
  const { rows } = await db.query('SELECT * FROM membership_plans WHERE id = ?', [req.params.id]);
  res.json(await enrichPlan(rows[0], gymId));
});

// ─── Billing policy ───────────────────────────────────────────────────────────

membershipPlansRouter.get('/:id/billing-policy', async (req, res) => {
  const { gymId } = getTenantContext(req);
  if (!(await planExists(req.params.id, gymId))) return res.status(404).json({ error: 'Plan not found' });
  const { rows } = await db.query(
    'SELECT * FROM billing_policies WHERE membership_plan_id = ? AND gym_id = ?',
    [req.params.id, gymId],
  );
  res.json(rows[0] ?? null);
});

membershipPlansRouter.put('/:id/billing-policy', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  if (!(await planExists(req.params.id, gymId))) return res.status(404).json({ error: 'Plan not found' });
  const { recurring_billing_interval, recurring_billing_unit, auto_renew } = req.body;
  // #635 stage 13: the Billing frequency is now the section's only cadence, so
  // it is validated here rather than left to the column defaults — a half-sent
  // or nonsense pair used to reach the DB and either throw or quietly store a
  // cadence nobody configured, and this pair is what every assignment of the
  // plan snapshots and bills on.
  const interval = Number(recurring_billing_interval);
  if (!Number.isInteger(interval) || interval < 1) {
    return res.status(400).json({ error: 'recurring_billing_interval must be a positive integer' });
  }
  if (!BILLING_UNITS.includes(recurring_billing_unit)) {
    return res.status(400).json({ error: `recurring_billing_unit must be one of: ${BILLING_UNITS.join(', ')}` });
  }
  // #820: the Billing frequency is a choice of two — Month (1 month) or 4 Weeks
  // (4 week). The pair stays the wire format and the stored shape, so nothing
  // downstream changes; this is the one place that decides a Plan may not be
  // configured with a cadence nobody sells, which is what keeps the single
  // dropdown from being a frontend-only rule.
  if (!isAcceptedPlanCadence(interval, recurring_billing_unit)) {
    return res.status(400).json({
      error: `recurring_billing_interval/recurring_billing_unit must be one of: ${describeAcceptedPlanCadences()}`,
    });
  }
  try {
    await db.query(
      `INSERT INTO billing_policies
       (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit, auto_renew)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
        recurring_billing_interval  = VALUES(recurring_billing_interval),
        recurring_billing_unit      = VALUES(recurring_billing_unit),
        auto_renew                  = VALUES(auto_renew)`,
      [gymId, req.params.id, interval, recurring_billing_unit, auto_renew ?? true],
    );
    const { rows } = await db.query(
      'SELECT * FROM billing_policies WHERE membership_plan_id = ? AND gym_id = ?',
      [req.params.id, gymId],
    );
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

// ─── Example timeline (#485, reshaped by #818) ─────────────────────────────────
// Read-only, dynamically calculated — never persisted. Reuses the same
// calculation `enrichPlan` embeds as `example_timeline` on every Plan. #818
// renamed the route with the section: the Billing Events Forecast it served
// (the next ten charges, the durations ignored) no longer exists.

membershipPlansRouter.get('/:id/example-timeline', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { rows } = await db.query<PlanRow>(
    'SELECT * FROM membership_plans WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [req.params.id, gymId],
  );
  if (!rows[0]) return res.status(404).json({ error: 'Plan not found' });
  const enriched = await enrichPlan(rows[0], gymId) as { example_timeline: unknown };
  res.json(enriched.example_timeline);
});

// ─── Billing Event Simulation (#915) ──────────────────────────────────────────
// Read-only, dynamically calculated — never persisted, and it creates no billing
// event, invoice or payment record. Reuses the same calculation `enrichPlan`
// embeds as `billing_event_simulation` on every Plan, exactly as the Example
// timeline route above does, so the card and this endpoint cannot disagree.

membershipPlansRouter.get('/:id/billing-event-simulation', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { rows } = await db.query<PlanRow>(
    'SELECT * FROM membership_plans WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [req.params.id, gymId],
  );
  if (!rows[0]) return res.status(404).json({ error: 'Plan not found' });
  const enriched = await enrichPlan(rows[0], gymId) as { billing_event_simulation: unknown };
  res.json(enriched.billing_event_simulation);
});

// ─── Centers ──────────────────────────────────────────────────────────────────

membershipPlansRouter.get('/:id/centers', async (req, res) => {
  const { gymId } = getTenantContext(req);
  if (!(await planExists(req.params.id, gymId))) return res.status(404).json({ error: 'Plan not found' });
  const { rows } = await db.query(
    `SELECT mpc.center_id AS id, c.name
     FROM membership_plan_centers mpc
     JOIN centers c ON c.id = mpc.center_id
     WHERE mpc.membership_plan_id = ? AND mpc.gym_id = ?`,
    [req.params.id, gymId],
  );
  res.json(rows);
});

membershipPlansRouter.put('/:id/centers', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  if (!(await planExists(req.params.id, gymId))) return res.status(404).json({ error: 'Plan not found' });
  const parsed = parseCenterAccessInput(req.body ?? {});
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  // #2383: the two dynamic modes store no center rows. A request that names no
  // mode keeps the plan's current one (the pre-#2383 body was center_ids alone,
  // which meant specific centers).
  const { rows: cur } = await db.query('SELECT center_access_mode FROM membership_plans WHERE id = ? AND gym_id = ?', [req.params.id, gymId]);
  const currentMode = isPlanCenterAccessMode(cur[0]?.center_access_mode) ? cur[0].center_access_mode : 'specific_centers';
  const mode = parsed.mode ?? currentMode;
  // #3744: an Online plan stays Online; a physical plan never becomes Online.
  const locationError = planLocationChangeError(currentMode, mode);
  if (locationError) return res.status(409).json(locationError);
  const center_ids = mode === 'specific_centers' ? parsed.centerIds : [];
  // #2406: the legacy On-line flag (plans that combined it with physical
  // centers) is kept as stored unless the request names it; every other mode
  // clears it (#2420: On-line is the `online` mode now).
  const { rows: curState } = await db.query<{ online_access: number; n: number }>(
    `SELECT mp.online_access,
            (SELECT COUNT(*) FROM membership_plan_centers c WHERE c.membership_plan_id = mp.id AND c.gym_id = mp.gym_id) AS n
       FROM membership_plans mp WHERE mp.id = ? AND mp.gym_id = ?`,
    [req.params.id, gymId],
  );
  const currentOnline = Number(curState[0]?.online_access) === 1;
  let online = mode === 'specific_centers' ? parsed.online : false;
  if (online === null) online = currentOnline;
  // #3884: Specific centers with no center checked is refused, never saved —
  // unless the plan already holds that legacy configuration unchanged.
  if (emptySpecificCentersRefused({
    nextMode: mode, nextCenterCount: center_ids.length, nextOnline: online,
    currentMode, currentCenterCount: Number(curState[0]?.n ?? 0), currentOnline,
  })) {
    return res.status(400).json({ code: 'specific_centers_required', error: 'Select at least one center for a plan at specific centers' });
  }
  try {
    await db.query('UPDATE membership_plans SET center_access_mode = ?, online_access = ? WHERE id = ? AND gym_id = ?', [mode, online ? 1 : 0, req.params.id, gymId]);
    await db.query('DELETE FROM membership_plan_centers WHERE membership_plan_id = ? AND gym_id = ?', [req.params.id, gymId]);
    for (const cid of center_ids) {
      await db.query(
        'INSERT INTO membership_plan_centers (gym_id, membership_plan_id, center_id) VALUES (?, ?, ?)',
        [gymId, req.params.id, cid],
      );
    }
    const { rows } = await db.query(
      `SELECT mpc.center_id AS id, c.name
       FROM membership_plan_centers mpc
       JOIN centers c ON c.id = mpc.center_id
       WHERE mpc.membership_plan_id = ? AND mpc.gym_id = ?`,
      [req.params.id, gymId],
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

// ─── Prices (kept from original) ──────────────────────────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// #547: the row whose validity window covers today is the plan's current price.
// Ties (a window replaced earlier the same day keeps a same-day closed window)
// are broken in favour of the row that is not history yet, then by recency.
const CURRENT_PRICE_SQL = `
  SELECT * FROM membership_plan_prices
   WHERE membership_plan_id = ? AND gym_id = ?
     AND valid_from <= UTC_DATE() AND (valid_to IS NULL OR valid_to >= UTC_DATE())
   ORDER BY (status = 'inactive') ASC, valid_from DESC, id DESC
   LIMIT 1`;

async function loadCurrentPriceRow(q: Tx, planId: number | string | string[], gymId: string): Promise<PriceRow | null> {
  const { rows } = await q.query<PriceRow>(CURRENT_PRICE_SQL, [planId, gymId]);
  return rows[0] ?? null;
}

/**
 * Re-derives every price row's status for one plan from its validity windows:
 * the window covering today is the current price, everything else is history.
 * A current price that was already pushed onto the plan's Assigned Plans keeps
 * its 'applied' marker. Called after any write that can move the windows, so
 * the status column can never drift from the dates it describes.
 */
async function recomputePriceStatuses(q: Tx, planId: number | string | string[], gymId: string): Promise<void> {
  const current = await loadCurrentPriceRow(q, planId, gymId);
  await q.query(
    `UPDATE membership_plan_prices SET status = 'inactive'
      WHERE membership_plan_id = ? AND gym_id = ? AND id <> ?`,
    [planId, gymId, current ? current.id : 0],
  );
  if (current) {
    await q.query(
      `UPDATE membership_plan_prices
          SET status = IF(applied_at IS NULL, 'active', 'applied')
        WHERE id = ? AND gym_id = ?`,
      [current.id, gymId],
    );
  }
}

function parsePriceBody(body: Record<string, unknown>): { price: number; from: string; to: string | null } | string {
  const price = body.price as string | number | null | undefined;
  const valid_from = body.valid_from as string | null | undefined;
  const valid_to = body.valid_to as string | null | undefined;
  const parsed = parseFloat(price as string);
  if (price == null || isNaN(parsed) || parsed < 0) return 'price must be a non-negative number';
  if (!valid_from || !DATE_RE.test(valid_from)) return 'valid_from is required (YYYY-MM-DD)';
  const to = valid_to == null || valid_to === '' ? null : valid_to;
  if (to !== null && !DATE_RE.test(to)) return 'valid_to must be a date (YYYY-MM-DD) or empty';
  if (to !== null && to < valid_from) return 'valid_to must be on or after valid_from';
  return { price: parsed, from: valid_from, to };
}

async function overlaps(planId: string | string[], from: string, to: string | null, excludeId?: string | string[]): Promise<boolean> {
  const params: (string | string[])[] = [planId, from];
  let sql = `SELECT 1 FROM membership_plan_prices
             WHERE membership_plan_id = ?
               AND (valid_to IS NULL OR valid_to >= ?)`;
  if (to !== null) { sql += ' AND valid_from <= ?'; params.push(to); }
  if (excludeId) { sql += ' AND id <> ?'; params.push(excludeId); }
  sql += ' LIMIT 1';
  const { rows } = await db.query(sql, params);
  return rows.length > 0;
}

membershipPlansRouter.get('/:id/prices', async (req, res) => {
  const { gymId } = getTenantContext(req);
  if (!(await planExists(req.params.id, gymId))) return res.status(404).json({ error: 'Plan not found' });
  const { rows } = await db.query(
    'SELECT * FROM membership_plan_prices WHERE membership_plan_id = ? AND gym_id = ? ORDER BY valid_from ASC',
    [req.params.id, gymId],
  );
  res.json(rows);
});

membershipPlansRouter.post('/:id/prices', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  if (!(await planExists(req.params.id, gymId))) return res.status(404).json({ error: 'Plan not found' });
  const parsed = parsePriceBody(req.body);
  if (typeof parsed === 'string') return res.status(400).json({ error: parsed });
  if (await overlaps(req.params.id, parsed.from, parsed.to)) {
    return res.status(400).json({ error: 'This validity window overlaps an existing price for this plan.' });
  }
  try {
    const { insertId } = await db.query(
      `INSERT INTO membership_plan_prices (membership_plan_id, gym_id, price, valid_from, valid_to, tax_rate_id, tax_rate_percent)
       SELECT ?, ?, ?, ?, ?, mp.tax_rate_id, tr.rate_percent
         FROM membership_plans mp
         LEFT JOIN tax_rates tr ON tr.id = mp.tax_rate_id
        WHERE mp.id = ? AND mp.gym_id = ?`,
      [req.params.id, gymId, parsed.price, parsed.from, parsed.to, req.params.id, gymId],
    );
    await recomputePriceStatuses(db, req.params.id, gymId);
    const { rows } = await db.query('SELECT * FROM membership_plan_prices WHERE id = ?', [insertId]);
    res.status(201).json(rows[0]);
  } catch (err) {
    next(err);
  }
});

membershipPlansRouter.put('/:id/prices/:priceId', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  if (!(await planExists(req.params.id, gymId))) return res.status(404).json({ error: 'Plan not found' });
  const parsed = parsePriceBody(req.body);
  if (typeof parsed === 'string') return res.status(400).json({ error: parsed });
  if (await overlaps(req.params.id, parsed.from, parsed.to, req.params.priceId)) {
    return res.status(400).json({ error: 'This validity window overlaps an existing price for this plan.' });
  }
  try {
    const { rowCount } = await db.query(
      `UPDATE membership_plan_prices SET price = ?, valid_from = ?, valid_to = ?
       WHERE id = ? AND membership_plan_id = ? AND gym_id = ?`,
      [parsed.price, parsed.from, parsed.to, req.params.priceId, req.params.id, gymId],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Price not found' });
    await recomputePriceStatuses(db, req.params.id, gymId);
    const { rows } = await db.query('SELECT * FROM membership_plan_prices WHERE id = ?', [req.params.priceId]);
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

membershipPlansRouter.delete('/:id/prices/:priceId', requireRole('admin'), async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { rowCount } = await db.query(
    'DELETE FROM membership_plan_prices WHERE id = ? AND membership_plan_id = ? AND gym_id = ?',
    [req.params.priceId, req.params.id, gymId],
  );
  if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Price not found' });
  await recomputePriceStatuses(db, req.params.id, gymId);
  res.status(204).send();
});

// ─── Pricing (#547) ───────────────────────────────────────────────────────────
// The Pricing section edits one thing: what the plan costs today, VAT included.
// Saving closes the current price window and opens a new one, so the superseded
// price stays in the history exactly as it was (req. 15 — historical rows are
// never recomputed, only closed).

// #3890: `pending_payment` is a candidate so a version locked by Save & Pay is reported as
// refused (the price is not applied to it) rather than silently left at the old price.
const ASSIGNABLE_STATUSES = ['active', 'to_be_canceled', 'paused', 'pending_payment'];

function round2(value: number): number {
  return parseFloat(value.toFixed(2));
}

membershipPlansRouter.put('/:id/pricing', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { rows: planRows } = await db.query<PlanRow>(
    'SELECT * FROM membership_plans WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [req.params.id, gymId],
  );
  if (planRows.length === 0) return res.status(404).json({ error: 'Plan not found' });
  const plan = planRows[0];

  const rawPrice = req.body.price;
  const price = parseFloat(rawPrice as string);
  if (rawPrice == null || rawPrice === '' || isNaN(price) || price < 0) {
    return res.status(400).json({ error: 'price must be a non-negative number' });
  }
  const taxRateErr = await validateTaxRateId(gymId, req.body.tax_rate_id);
  if (taxRateErr) return res.status(400).json({ error: taxRateErr });
  // #2834 — the Membership Fee scope is set beside the price and VAT; not mentioned keeps it.
  const feeScope = parseMembershipFeeScopeInput(req.body);
  if (feeScope.kind === 'error') return res.status(400).json({ error: feeScope.error });
  const previousFeeScope = toMembershipFeeScope(plan.membership_fee_scope);
  const nextFeeScope = feeScope.kind === 'value' ? feeScope.value : previousFeeScope;

  // An explicit tax_rate_id wins; an explicit null/'' means the gym's default
  // rate (#3615, mirroring POST /); omitting the key leaves the plan's rate as is.
  const providedTaxRateId = req.body.tax_rate_id;
  const nextTaxRateId = providedTaxRateId != null && providedTaxRateId !== ''
    ? Number(providedTaxRateId)
    : 'tax_rate_id' in req.body
      ? await getDefaultTaxRateId(gymId)
      : (plan.tax_rate_id ?? await getDefaultTaxRateId(gymId));

  const value = round2(price);
  const callerActor = resolveRequestActor(getTenantContext(req));
  const { rows: nextTaxRows } = nextTaxRateId == null
    ? { rows: [] as { rate_percent: string }[] }
    : await db.query<{ rate_percent: string }>(
        'SELECT rate_percent FROM tax_rates WHERE id = ? AND gym_id = ?',
        [nextTaxRateId, gymId],
      );
  const nextRatePercent = nextTaxRows[0] ? nextTaxRows[0].rate_percent : null;

  try {
    await db.transaction(async (tx) => {
      const current = await loadCurrentPriceRow(tx, plan.id, gymId);
      // A VAT change is a pricing change too: the current row keeps the rate it
      // was priced with and a new row opens under the new one.
      const changed = current == null
        || round2(parseFloat(current.price)) !== value
        || (current.tax_rate_id ?? null) !== (nextTaxRateId ?? null);

      if (changed) {
        if (current) {
          // A window opened on an earlier day closes yesterday; one opened today
          // closes today, so the history still records that it was in force.
          await tx.query(
            `UPDATE membership_plan_prices
                SET status = 'inactive',
                    valid_to = IF(valid_from < UTC_DATE(), DATE_SUB(UTC_DATE(), INTERVAL 1 DAY), valid_from)
              WHERE id = ? AND gym_id = ?`,
            [current.id, gymId],
          );
        }
        await tx.query(
          `INSERT INTO membership_plan_prices
             (membership_plan_id, gym_id, price, valid_from, valid_to, status, tax_rate_id, tax_rate_percent)
           VALUES (?, ?, ?, UTC_DATE(), NULL, 'active', ?, ?)`,
          [plan.id, gymId, value, nextTaxRateId ?? null, nextRatePercent],
        );
      }

      // Price is always the final, VAT-inclusive customer price (req. 6/7), so
      // the plan's tax behavior is fixed — only the rate is selectable.
      await tx.query(
        `UPDATE membership_plans
            SET tax_rate_id = ?, tax_behavior = 'inclusive', membership_fee_scope = ?,
                modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE id = ? AND gym_id = ?`,
        [nextTaxRateId, nextFeeScope, callerActor, plan.id, gymId],
      );
      await recomputePriceStatuses(tx, plan.id, gymId);
    });

    const { rows } = await db.query<PlanRow>('SELECT * FROM membership_plans WHERE id = ?', [plan.id]);
    recordAudit(req, {
      action: 'update',
      entityType: 'membership_plan',
      entityId: plan.id,
      previous: { price: null, tax_rate_id: plan.tax_rate_id, membership_fee_scope: previousFeeScope },
      next: { price: value, tax_rate_id: nextTaxRateId, membership_fee_scope: nextFeeScope },
    });
    res.json(await enrichPlan(rows[0], gymId));
  } catch (err) {
    next(err);
  }
});

// Pushes the plan's current price onto the Assigned Plans that still run on it.
// Terminal (cancelled/expired) memberships and already-generated Billing Events
// are never touched — this only changes what an ongoing Assigned Plan costs from
// now on. A negotiated fee (an Assigned Plan with a discount_reason) keeps the
// price that was agreed for it; only its plan-price reference is refreshed.
//
// #635 stage 15: the number that decides what an assignment bills is its own
// frozen `membership_fee_price`, so that is what this writes — `final_price` is
// gone, and writing only `base_price`/`plan_price_id` (as this did) would leave
// every assignment billing the price it was created with. Writing it makes the
// assignment "captured" for the all-or-nothing snapshot rule, so each row is
// materialised first (see `materialiseAssignedPlanSnapshot`) — otherwise a row
// that never got a snapshot would flip to captured with empty benefit sections.
membershipPlansRouter.post('/:id/pricing/apply-to-assigned-plans', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  if (!(await planExists(req.params.id, gymId))) return res.status(404).json({ error: 'Plan not found' });

  const current = await loadCurrentPriceRow(db, req.params.id, gymId);
  if (!current) return res.status(400).json({ error: 'This plan has no current price to apply.' });
  const price = round2(parseFloat(current.price));
  const statusMarks = ASSIGNABLE_STATUSES.map(() => '?').join(',');

  try {
    // #1325 PR 3e-2: each assignment is repriced on the version its configuration
    // is (see `assignment-reprice.ts`), one transaction per row so a locked or
    // refused one leaves only itself as it was.
    // #2125 M6b-29: the candidates are read from each assignment's current plan snapshot
    // (`GYM_ASSIGNMENT_ROWS_SQL`, binding the gym id first); `um.id` is still the legacy id the
    // per-row reprice names.
    const actorText = resolveRequestActor(getTenantContext(req));
    const { rows: candidates } = await db.query(
      `SELECT um.id, um.starts_at, um.member_id, mem.name AS member_name,
              ${assignmentConfig('discount_reason')} AS discount_reason
         FROM ${GYM_ASSIGNMENT_ROWS_SQL} um${ASSIGNMENT_CONFIG_JOIN()}
         LEFT JOIN members mem ON mem.id = um.member_id AND mem.gym_id = um.gym_id
        WHERE um.membership_plan_id = ? AND um.gym_id = ? AND um.status IN (${statusMarks})
        ORDER BY um.id`,
      [gymId, req.params.id, gymId, ...ASSIGNABLE_STATUSES],
    );
    let updated = 0;
    let keptDiscounted = 0;
    // #3890: an assignment the reprice could not version is reported with its blocker, never
    // counted, and keeps the price row from reading as applied until it is resolved and retried.
    const refused: Array<{ user_membership_id: number; member_id: number | null; member_name: string | null; reason: PlanRepriceBlocker }> = [];
    const REFUSED = Symbol('refused');
    for (const row of candidates) {
      const negotiated = row.discount_reason != null && String(row.discount_reason) !== '';
      const umId = Number(row.id);
      try {
        await db.transaction(async (tx) => {
          if (negotiated) {
            await refreshPlanPriceReference(tx, { gymId, userMembershipId: umId, price });
            keptDiscounted += 1;
            return;
          }
          const outcome = await repriceOnVersion(tx, {
            gymId, userMembershipId: umId, price, actor: { name: actorText },
          });
          if (outcome.outcome === 'updated') updated += 1;
          if (outcome.outcome === 'refused') {
            refused.push({
              user_membership_id: umId,
              member_id: row.member_id != null ? Number(row.member_id) : null,
              member_name: row.member_name ?? null,
              reason: outcome.reason,
            });
            // Roll back whatever the refused reconfiguration had already written for this assignment.
            throw REFUSED;
          }
        });
      } catch (err: any) {
        if (err !== REFUSED) throw err;
      }
    }
    const applied = refused.length === 0;
    if (applied) {
      await db.query(
        `UPDATE membership_plan_prices SET status = 'applied', applied_at = UTC_TIMESTAMP() WHERE id = ? AND gym_id = ?`,
        [current.id, gymId],
      );
    }
    const result = { updated, kept_discounted: keptDiscounted, applied, refused };

    recordAudit(req, {
      action: 'update',
      entityType: 'membership_plan',
      entityId: req.params.id,
      next: { applied_price: price, plan_price_id: current.id, ...result },
    });
    res.json({ price, ...result });
  } catch (err) {
    next(err);
  }
});

// ─── Session / One-off / Period Benefits (#635 stage 1) ───────────────────────
// The same three Product-keyed sections a Promotion has had since #550,
// now on the Membership Plan itself (migration 173). Deliberately a copy of the
// Promotion contract in `promotion-details.ts` rather than a new one — the
// ticket asks for sections that "behave like the existing ... Benefits in
// Promotions", and the admin editors are shared, so the payload
// (`{ items: [{ product_id, quantity }] }`, replace-all) and every rejection
// must match what the Promotion endpoints already do.
//
// Since stage 3 (#714) these sections are what an assignment bills from, via
// the snapshot it captures at assignment time. They are also all the Plan has
// now: Charge Benefits were retired in stage 4 part 1 (migration 176) and
// Included Services in part 2 (migration 177), the latter because the relation
// it expressed belongs to the Activity Type (`activity_type_eligible_plans`)
// rather than to the Plan — see the note in that migration's header.

function selectPlanProductBenefits(table: string): string {
  // #915: the price columns are here so the Billing Event Simulation can gross
  // up a configured line without a second round trip — and from the benefit
  // row's own join rather than the active catalogue, since a Plan may still
  // carry (and still bill) an item that has since been deactivated.
  return `SELECT b.*, ${productNameSql('gc')} AS product_name, gc.type AS product_type,
                 gc.billing_frequency AS product_billing_frequency, gc.status AS product_status,
                 gc.mandatory AS product_mandatory,
                 gc.one_per_member AS product_one_per_member,
                 gc.sharing_type AS product_sharing_type,
                 gc.image_url AS product_image_url, gc.image_thumbnail_url AS product_image_thumbnail_url,
                 gc.amount AS product_amount, gc.tax_behavior AS product_tax_behavior,
                 tr.rate_percent AS product_tax_rate_percent
          FROM ${table} b
          JOIN products gc ON gc.id = b.product_id
          LEFT JOIN tax_rates tr ON tr.id = gc.tax_rate_id
          WHERE b.membership_plan_id = ? AND b.gym_id = ?
          ORDER BY product_name ASC`;
}

/**
 * One Plan section's stored rows, with the `(action, value)` pair normalized
 * (#896 stage 2): `value` a number rather than mysql2's `DECIMAL` string, and
 * an action a Plan may not configure — `fixed_discount`, `fixed_price`, §16 —
 * read back as the neutral default rather than leaking into the Plan editor.
 */
export async function loadPlanBenefits(
  table: string, planId: unknown, gymId: string,
): Promise<PlanProductBenefitRow[]> {
  const { rows } = await db.query<PlanProductBenefitRow>(
    selectPlanProductBenefits(table), [planId, gymId],
  );
  return rows.map((row) => {
    const shaped = shapeProductBenefitRow('plan', row) as PlanProductBenefitRow;
    // #918: `b.*` brings the column along raw; normalize it so the wire shape is
    // a known frequency or `null`, exactly as the snapshot's reader does.
    // #3306: and the Product's own Frequency wins where it decides one, so a row
    // saved before the rule reads (and simulates) what the Product says.
    if ('frequency' in row) {
      shaped.frequency = effectiveSessionFrequency(
        (row as { product_billing_frequency?: string | null }).product_billing_frequency, row.frequency,
      );
    }
    // #1184 stage 2: `b.*` carries mandatory as mysql2's 0/1; the wire is a boolean.
    shaped.mandatory = toPlanBenefitMandatory(row.mandatory);
    // #3629: a One per Member Product is one unit per member — the Plan's quantity is 1,
    // also for a row stored with another number before the rule existed.
    const onePerMember = isOnePerMemberFlag((row as { product_one_per_member?: unknown }).product_one_per_member);
    (shaped as { product_one_per_member?: boolean }).product_one_per_member = onePerMember;
    shaped.quantity = planBenefitQuantity(onePerMember, Number(row.quantity));
    // #4338: and the Direct Adjustment pair (`no_adjustment` for none).
    Object.assign(shaped, directAdjustmentView(toDirectAdjustment(
      (row as any).direct_adjustment_action, (row as any).direct_adjustment_value)));
    return shaped;
  });
}

/**
 * #893: the gym's mandatory Products, as candidates for the rule in
 * `domain/mandatoryPlanBenefits.ts`. Active and non-deleted only — a mandatory
 * item that has been deactivated or deleted is not something a Plan can be
 * forced to carry, and the benefit `PUT` already refuses a newly selected
 * inactive item. `enrichPlan` does not call this: it already has the same
 * catalogue in hand for the Benefit pickers.
 */
async function loadMandatoryProducts(gymId: string, online: boolean): Promise<MandatoryProduct[]> {
  const { rows } = await db.query<MandatoryProduct>(
    // #916: the price columns come along, so an implicit row quotes its
    // Original and Final Price like a stored one instead of reading "—".
    // #3744 stage 2: an Online plan's candidates are the `mandatory_online` ones.
    `SELECT gc.id, ${productNameSql('gc')} AS name, gc.type, gc.billing_frequency, gc.status, gc.mandatory, gc.one_per_member,
            gc.online_product, gc.mandatory_online,
            gc.sharing_type, gc.amount, gc.tax_behavior, tr.rate_percent AS tax_rate_percent
       FROM products gc
       LEFT JOIN tax_rates tr ON tr.id = gc.tax_rate_id
      WHERE gc.gym_id = ? AND gc.deleted_at IS NULL AND gc.status = 'active'
        AND ${mandatoryForPlanLocationSql('gc', online)}
      ORDER BY gc.name ASC`,
    [gymId],
  );
  return rows;
}

/** #3744 stage 2: whether a live plan of the gym is Online; `null` when it does not exist. */
async function loadPlanIsOnline(planId: string | string[] | number, gymId: string): Promise<boolean | null> {
  const { rows } = await db.query<{ center_access_mode: string | null }>(
    'SELECT center_access_mode FROM membership_plans WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [planId, gymId],
  );
  return rows.length === 0 ? null : isOnlinePlan(rows[0].center_access_mode);
}

/**
 * #997 — one Plan section's stored `(action, value)` pairs, keyed by Product.
 *
 * Read by the section `PUT` before it validates, so a line submitting the
 * retired `percentage_discount` can be recognised as *keeping* what it already
 * has rather than configuring a new discount. Normalized through the same
 * `shapeProductBenefitRow('plan', …)` the read path uses, so the comparison is
 * against a number rather than mysql2's `DECIMAL` string.
 */
async function loadStoredPlanBenefitPairs(
  table: string, planId: number, gymId: string,
): Promise<Map<number, ProductBenefit>> {
  const { rows } = await db.query(
    `SELECT product_id, \`action\`, \`value\` FROM ${table}
      WHERE membership_plan_id = ? AND gym_id = ?`,
    [planId, gymId],
  );
  return new Map<number, ProductBenefit>(
    rows.map((r: any) => [Number(r.product_id), shapeProductBenefitRow('plan', r)]),
  );
}

const PLAN_BENEFIT_ROUTES: { path: string; category: ProductBenefitCategory }[] = [
  { path: 'session-benefits', category: 'session' },
  { path: 'oneoff-benefits', category: 'oneoff' },
  { path: 'periodical-benefits', category: 'periodical' },
];

for (const { path, category } of PLAN_BENEFIT_ROUTES) {
  const table = planBenefitTableForCategory(category);
  // #918: only `membership_plan_session` carries a renewal Frequency.
  const isSessionSection = category === 'session';

  membershipPlansRouter.get(`/:id/${path}`, async (req, res, next) => {
    const { gymId } = getTenantContext(req);
    try {
      const online = await loadPlanIsOnline(req.params.id, gymId);
      if (online === null) return res.status(404).json({ error: 'Plan not found' });
      const rows = await loadPlanBenefits(table, req.params.id, gymId);
      // #893 §1/§5: a mandatory item is part of the section whether or not this
      // Plan has a row for it — the editor and the read-only view both read this.
      const mandatory = mandatoryItemsForCategory(await loadMandatoryProducts(gymId, online), category, online);
      // #916: the section's own endpoint reports the same Original / Final
      // Price pair `enrichPlan` embeds, so the card and a refetch of one
      // section cannot disagree about what a line costs.
      res.json(withPlanBenefitPrices(mergeMandatoryBenefits(rows, mandatory)));
    } catch (err) { next(err); }
  });

  membershipPlansRouter.put(`/:id/${path}`, requireRole('admin'), async (req, res, next) => {
    const { gymId } = getTenantContext(req);
    const planId = parseInt(String(req.params.id), 10);
    const { items } = req.body;
    if (!Array.isArray(items)) return res.status(400).json({ error: 'items must be an array' });
    const online = await loadPlanIsOnline(req.params.id, gymId);
    if (online === null) return res.status(404).json({ error: 'Plan not found' });

    // #997: the pair each line is stored with, read before the loop because
    // `parseProductBenefitInput()` needs it — a retired `percentage_discount`
    // may be carried back unchanged and nothing else on that action may be
    // written. The authoritative copy is still the `FOR UPDATE` read inside the
    // transaction below, which is what decides what a *kept* line is written
    // with; this one only answers "is this what the row already says?", and a
    // concurrent save in between can at worst let a stale pair validate — never
    // get stored, since the write never uses this map.
    const storedBenefits = await loadStoredPlanBenefitPairs(table, planId, gymId);

    const productIds: number[] = [];
    const submitted: PlanBenefitWrite[] = [];
    const seen = new Set<number>();
    for (const item of items) {
      const productId = parseInt(item.product_id, 10);
      const quantity = parseInt(item.quantity, 10);
      if (!Number.isInteger(productId) || productId <= 0) {
        return res.status(400).json({ error: 'product_id is required' });
      }
      if (!Number.isInteger(quantity) || quantity <= 0) {
        return res.status(400).json({ error: 'quantity must be a positive integer' });
      }
      if (seen.has(productId)) {
        return res.status(400).json({ error: `Duplicate product_id: ${productId}` });
      }
      // #896 stage 2 §5/§16 — a Plan may configure two of the five actions
      // since #997; `Fixed discount` and `Fixed Price` are a 400 here and a
      // CHECK violation in SQL, so the dropdown is never what enforces it, and
      // `percentage_discount` is a 400 unless it is exactly what this line
      // already stores (#997 §6/§7 — retired, not deleted).
      const parsed = parseProductBenefitInput('plan', item, storedBenefits.get(productId));
      if (parsed.error) return res.status(400).json({ error: parsed.error });
      // #918 — the Session Benefit's renewal Frequency, on the one section that
      // has the column. A value sent to the other two is ignored rather than
      // refused: the editor is shared, and no row there could store one.
      const frequency = category === 'session'
        ? parseSessionBenefitFrequencyInput(item)
        : { keep: true as const };
      if (frequency.error) return res.status(400).json({ error: frequency.error });
      // #1184 stage 2 — the line's own Mandatory Yes/No, on all three sections.
      const mandatoryInput = parsePlanBenefitMandatoryInput(item);
      if (mandatoryInput.error) return res.status(400).json({ error: mandatoryInput.error });
      // #2490 stage 3 / #4338 — the line's own Direct Adjustment, on all three sections.
      const directInput = parseDirectAdjustmentInput(item);
      if (directInput.error) return res.status(400).json({ error: directInput.error });
      seen.add(productId);
      productIds.push(productId);
      submitted.push({
        product_id: productId, quantity, benefit: parsed.benefit,
        // Absent means the request named none, which is *keep what is stored* —
        // the same rule the `(action, value)` pair follows, and what stops a
        // quantity-only save clearing a configured Frequency.
        ...(frequency.keep ? {} : { frequency: frequency.frequency }),
        ...(mandatoryInput.keep ? {} : { mandatory: mandatoryInput.mandatory }),
        ...(directInput.keep ? {} : { direct_adjustment: directInput.adjustment ?? null }),
      });
    }

    if (productIds.length > 0) {
      // Only *newly* selected items must be active — an item already attached to
      // this plan stays selectable after it goes inactive elsewhere, so an
      // unrelated catalog change never 400s the whole save or silently drops a
      // pre-existing selection. Same rule as the Promotion benefits and
      // Suitable Membership Plans.
      const { rows: existingAssoc } = await db.query(
        `SELECT product_id FROM ${table} WHERE membership_plan_id = ? AND gym_id = ?`,
        [planId, gymId],
      );
      const existingIds = new Set<number>(existingAssoc.map((r: any) => r.product_id));

      const placeholders = productIds.map(() => '?').join(',');
      const { rows: products } = await db.query(
        `SELECT id, type, billing_frequency, status, one_per_member, online_product FROM products
         WHERE gym_id = ? AND deleted_at IS NULL AND id IN (${placeholders})`,
        [gymId, ...productIds],
      );
      if (products.length !== productIds.length) {
        return res.status(400).json({ error: 'One or more Products not found in this gym' });
      }
      const newlyInactive = products.find((si: any) => si.status !== 'active' && !existingIds.has(si.id));
      if (newlyInactive) {
        return res.status(400).json({ error: `Product ${newlyInactive.id} is not active in this gym` });
      }
      // #3744 stage 2: a newly selected Product must match the plan's location —
      // an Online product on an Online plan, a non-online one on a physical plan.
      // A line the plan already holds is kept, like an item gone inactive.
      const wrongLocation = products.find((si: any) => !productFitsPlanLocation(si, online) && !existingIds.has(si.id));
      if (wrongLocation) {
        return res.status(400).json({
          code: 'product_location_mismatch',
          error: online
            ? `Product ${wrongLocation.id} is not an Online product and cannot be added to an Online plan`
            : `Product ${wrongLocation.id} is an Online product and cannot be added to a plan at a physical center`,
        });
      }
      const mismatched = products.find((si: any) => classifyProduct(si) !== category);
      if (mismatched) {
        return res.status(400).json({ error: `Product ${mismatched.id} does not belong in the '${category}' category` });
      }
      // #3629: the quantity of a One per Member Product is not configurable — it is
      // normalised to 1 (one per member) rather than refused, so a client that predates
      // the rule keeps saving the section.
      const onePerMember = new Set<number>(
        products.filter((si: any) => isOnePerMemberFlag(si.one_per_member)).map((si: any) => Number(si.id)),
      );
      for (const item of submitted) item.quantity = planBenefitQuantity(onePerMember.has(item.product_id), item.quantity);
    }

    // #893 §7: the client cannot drop a mandatory item, whatever it sends.
    // Preserving it rather than 400ing is the ticket's own alternative and is
    // what makes §5 work — the first save of any section is when an existing
    // Plan picks up an item that became mandatory after it was configured.
    // A mandatory item the client *did* send passes through untouched, quantity
    // included (§4), and §8's no-duplicates rule is the merge's `has` check.
    const mandatory = mandatoryItemsForCategory(await loadMandatoryProducts(gymId, online), category, online);
    const toWrite = withMandatoryBenefits(submitted, mandatory);

    const callerMemberId = await getCallerMembershipId(req);
    try {
      await db.transaction(async (tx) => {
        // #896 stage 2: a replace-all must not rewrite what it was not asked
        // about — a line the request named no treatment for keeps the one it is
        // stored with, which is also what a mandatory item re-added by
        // `withMandatoryBenefits()` gets, so preserving an item can never
        // change what it costs.
        const { rows: stored } = await tx.query(
          `SELECT product_id, \`action\`, \`value\`, mandatory,
                  direct_adjustment_action, direct_adjustment_value${isSessionSection ? ', frequency' : ''} FROM ${table}
            WHERE membership_plan_id = ? AND gym_id = ? FOR UPDATE`,
          [planId, gymId],
        );
        const kept = new Map<number, ProductBenefit>(
          stored.map((r: any) => [Number(r.product_id), shapeProductBenefitRow('plan', r)]),
        );
        // #918: and the Frequency it is stored with, for the same replace-all
        // reason — a save that never mentions it must not clear it.
        const keptFrequency = new Map<number, SessionBenefitFrequency | null>(
          stored.map((r: any) => [Number(r.product_id), toSessionBenefitFrequency(r.frequency)]),
        );
        // #1184 stage 2: and its Mandatory flag, for the same replace-all reason.
        const keptMandatory = new Map<number, boolean>(
          stored.map((r: any) => [Number(r.product_id), toPlanBenefitMandatory(r.mandatory)]),
        );
        // #2490 stage 3 / #4338: and its Direct Adjustment, for the same replace-all reason.
        const keptDirect = new Map<number, DirectAdjustment | null>(
          stored.map((r: any) => [Number(r.product_id),
            toDirectAdjustment(r.direct_adjustment_action, r.direct_adjustment_value)]),
        );
        // #3306: the Products' own frequencies, for every line written (a mandatory
        // item re-added by `withMandatoryBenefits()` included).
        const productFrequency = new Map<number, string | null>();
        if (isSessionSection && toWrite.length > 0) {
          const ids = toWrite.map((i) => i.product_id);
          const { rows: freqRows } = await tx.query(
            `SELECT id, billing_frequency FROM products WHERE gym_id = ? AND id IN (${ids.map(() => '?').join(',')})`,
            [gymId, ...ids],
          );
          for (const r of freqRows as any[]) productFrequency.set(Number(r.id), r.billing_frequency ?? null);
        }
        await tx.query(`DELETE FROM ${table} WHERE membership_plan_id = ? AND gym_id = ?`, [planId, gymId]);
        for (const item of toWrite) {
          const direct = item.direct_adjustment !== undefined
            ? item.direct_adjustment
            : (keptDirect.get(item.product_id) ?? null);
          const directCols = directAdjustmentColumns(direct);
          const mandatoryFlag = item.mandatory !== undefined
            ? item.mandatory
            : (keptMandatory.get(item.product_id) ?? DEFAULT_PLAN_BENEFIT_MANDATORY);
          const benefit = item.benefit ?? kept.get(item.product_id) ?? NO_PRODUCT_BENEFIT;
          // #3306: a Session Product that names a renewing period decides it, whatever
          // the request sent or the line held; otherwise the Plan's own choice stands.
          const frequency = effectiveSessionFrequency(
            productFrequency.get(item.product_id),
            item.frequency !== undefined ? item.frequency : (keptFrequency.get(item.product_id) ?? null),
          );
          await tx.query(
            `INSERT INTO ${table}
               (gym_id, membership_plan_id, product_id, quantity, \`action\`, \`value\`,
                mandatory, direct_adjustment_action, direct_adjustment_value,
                created_by_membership_id${isSessionSection ? ', frequency' : ''})
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?${isSessionSection ? ', ?' : ''})`,
            [
              gymId, planId, item.product_id, item.quantity, benefit.action, benefit.value,
              mandatoryFlag ? 1 : 0, directCols.action, directCols.value, callerMemberId,
              ...(isSessionSection ? [frequency] : []),
            ],
          );
        }
      });
      recordAudit(req, { action: 'update', entityType: 'membership_plan', entityId: planId, next: { [`${category}_benefits`]: toWrite } });
      res.json(withPlanBenefitPrices(
        mergeMandatoryBenefits(await loadPlanBenefits(table, planId, gymId), mandatory)));
    } catch (err) { next(err); }
  });
}
