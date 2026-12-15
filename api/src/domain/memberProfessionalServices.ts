import { assignmentLineVersionId } from '../api/assignment-config';
import { db } from '../infra/db';
import { applyConsumption, ConsumedTotal, SPEND_ORDER } from './serviceConsumption';
import { familyWalletOf, inList } from '../api/family-wallet';
import { applyAdjustmentsToGrants, netAdjustments, MANUAL_ADJUSTMENT_KIND, MANUAL_ADJUSTMENT_REFERENCE_ID } from './professionalServiceAdjustments';
import { entitlingAssignmentSql, isCurrentAssignmentSnapshotSql } from './planAssignments';
import { promotionHolderSql } from '../api/plan-snapshot-lines';
import { initialSessionAllowanceSql } from './sessionBenefitFrequency';
import { productNameSql } from './productDisplayName';

/**
 * #647 stage 1: "which Professional Services does this Member have sessions
 * for, and how many?".
 *
 * The ticket's eligibility rule pairs a `calendar_event`'s Professional
 * Service (migration 168) with the Member's side of the same link. There is
 * no Member↔Professional Service table and no "wallet" — per the answers on
 * the issue thread, a Member reaches a Professional Service *through the
 * Products they hold*, and the counts add up across sources:
 *
 *   > user purchases a 10 class package (personal training) and the
 *   > membership plan contains also 4 personal training sessions […] member
 *   > will have 14 sessions of personal training
 *
 * Three sources hold session-type Products today, and each resolves to
 * Professional Services through `product_professional_services` (#546,
 * migration 153):
 *
 *   1. `user_class_packages` — a purchased package. `sessions_remaining` is
 *      the live, already-decremented balance kept by `package-credits.ts`,
 *      so this source reports what is actually left, not what was bought.
 *   2. `promotion_session` — Session benefits granted by a Promotion applied
 *      to an active assignment (#550). Read live through
 *      `user_membership_promotions`, exactly like
 *      `api/src/api/billing-simulation.ts` does, because the
 *      `user_membership_promotion_session_snapshot` table (migration 156) is
 *      still not written by anything.
 *   3. `member_products_recurrent_snapshot` — Additional Services attached directly to
 *      an assignment (#631), counted only while their window is open and
 *      only when the attached Product is itself a session package.
 *
 *   4. `user_membership_session` — the Session Benefits of the Membership
 *      Plan itself (#635/#918), added by #1189 stage 2. Read from the
 *      **Assigned Plan snapshot**, never the live `membership_plan_session`
 *      catalogue (#635 §13–§17), and counted only while the assignment is
 *      `active` — a Draft, a Pending Payment row, a paused or a cancelled one
 *      grants nothing. A renewing Frequency (#918) adds its quantity again on each
 *      renewal (#1227 stage 2: the `plan_allowance_renewals` rows the nightly
 *      run writes), so the grant is `quantity` plus those, less what the consumption ledger (#1189 stage 3) has spent.
 *
 * **Overlapping counts are intentional.** A session package is linked to
 * Professional Services many-to-many (a mixed PT + Physiotherapy package is
 * the case migration 153 calls out), and nothing records how a bundle's
 * sessions split between them. The same credits therefore back every service
 * the item is linked to, so `sessions` answers "how many sessions could be
 * spent on this service", and summing the field across services can exceed
 * the number of credits the Member actually holds. Every grant is listed in
 * `sources` so a caller that needs the underlying balance can see it.
 */

/**
 * #1196: an assignment grants its sessions while it is `active` and, once
 * cancelled, until the paid-through date it was closed with (`ends_at`,
 * inclusive). Wallet kinds that belong to no assignment (a purchased package, a
 * staff correction) are untouched and stay open indefinitely.
 *
 * #2125 M6b-4: the plan's own sessions and a Promotion's read the assignment's current plan
 * snapshot through `entitlingAssignmentSql()`, the access readers' predicate. Since M6b-19 the
 * Additional Services leg (the Product Set's recurring lines) asks this of the assignment's current
 * snapshot too (`pa`), which carries a closed plan's status and paid-through `ends_at` since the
 * settle run (M6b-6/7).
 */
const ENTITLED_ASSIGNMENT_SQL = "(pa.status IN ('active', 'to_be_canceled') OR (pa.status IN ('active_cancel_at_period_end', 'to_be_reactivated', 'to_be_canceled_immediately', 'cancelled', 'superseded') AND pa.ends_at >= UTC_DATE()))";

export type ProfessionalServiceGrantKind =
  | 'class_package'
  | 'promotion_session'
  | 'membership_service'
  | 'plan_session'
  | 'product_purchase'
  | 'manual_adjustment';

/** One row as the three loader queries return it, before aggregation. */
export interface ProfessionalServiceGrantRow {
  professional_service_id: number;
  professional_service_name: string;
  kind: ProfessionalServiceGrantKind;
  /** Row id of the granting record — `user_class_packages.id`, `user_membership_promotions.id`, `member_products_recurrent_snapshot.id` (read as `product_periodical_snapshots.source_id`), the one-time purchase id (`product_session_snapshots.source_id`, #3646). */
  reference_id: number;
  product_id: number;
  product_name: string;
  sessions: number | string;
  /**
   * #2670 stage 2: the family member who holds the grant (the package's buyer, the
   * assignment's owner, the plan's beneficiary). A family wallet holds every member's
   * grants, and the same plan line covering two members is two grants — the sum the
   * members held before the wallet became the family's. Absent on a manual-adjustment
   * row, which is the family's own.
   */
  holder_member_id?: number;
  /**
   * #4138: the last date (inclusive, `YYYY-MM-DD`) a renewing source keeps granting —
   * a cancelling plan's or recurring line's `ends_at`, today for a plan that does not
   * auto-renew (`ends_after_cycle`). `null` = open-ended. Set on `plan_session` and
   * `membership_service` rows only; read by `replenishmentExpected()`.
   */
  renews_until?: string | Date | null;
}

export interface ProfessionalServiceGrant {
  kind: ProfessionalServiceGrantKind;
  reference_id: number;
  product_id: number;
  product_name: string;
  sessions: number;
}

export interface MemberProfessionalService {
  professional_service_id: number;
  name: string;
  /** Sessions spendable on this service. See the overlap note above. */
  sessions: number;
  sources: ProfessionalServiceGrant[];
}

/**
 * Fold grant rows into one entry per Professional Service.
 *
 * Pure — the SQL lives in `loadMemberProfessionalServiceGrants` below, so the
 * counting rules are unit-testable without a database.
 *
 * A grant is identified by (kind, reference_id, product_id) and counted
 * once per Professional Service. The de-duplication is what makes the result
 * independent of JOIN fan-out: two `products` rows tracing back to the same
 * `class_packages` row, or a grant row returned twice by a widening join, must
 * not double the Member's session count.
 *
 * Rows with a non-positive session count are dropped — a consumed package or
 * a zero-quantity benefit grants nothing, and listing it as a source with
 * `sessions: 0` would suggest the service is available when it is not.
 */
export function aggregateProfessionalServiceGrants(
  rows: ProfessionalServiceGrantRow[],
): MemberProfessionalService[] {
  const byService = new Map<number, MemberProfessionalService>();
  const seen = new Set<string>();

  for (const row of rows) {
    const sessions = Number(row.sessions);
    // #1986: a debt (negative manual-adjustment row) is kept; every other
    // non-positive row grants nothing and is dropped.
    if (!Number.isFinite(sessions)) continue;
    if (sessions <= 0 && !(sessions < 0 && row.kind === 'manual_adjustment')) continue;

    const key = `${row.professional_service_id}:${row.kind}:${row.reference_id}:${row.product_id}:${row.holder_member_id ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);

    let entry = byService.get(row.professional_service_id);
    if (!entry) {
      entry = {
        professional_service_id: row.professional_service_id,
        name: row.professional_service_name,
        sessions: 0,
        sources: [],
      };
      byService.set(row.professional_service_id, entry);
    }
    entry.sessions += sessions;
    entry.sources.push({
      kind: row.kind,
      reference_id: row.reference_id,
      product_id: row.product_id,
      product_name: row.product_name,
      sessions,
    });
  }

  return [...byService.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The Session Benefit lines of the live plans the named members are beneficiaries of, one row
 * per (line, beneficiary, linked Professional Service). One spelling, read by the wallet's
 * `plan_session` grants and by the weekly allowance of the Professional Services Schedule
 * (#3090 stage 4), so the two cannot disagree about which lines a member holds.
 * Params: the member ids, then the gym id.
 */
export function planSessionLinesFromSql(memberIn: string): string {
  return `FROM plan_snapshots pa
     JOIN plan_snapshot_beneficiaries umm
       ON umm.plan_snapshot_id = pa.id AND umm.gym_id = pa.gym_id AND umm.member_id IN ${memberIn}
     JOIN plan_session_snapshots umss
       ON umss.plan_snapshot_id = pa.id AND umss.gym_id = pa.gym_id
      -- #3750: a line held per member (#2657) is that member's sessions alone; an unsplit line
      -- (a Shared Product, or one committed before the split) is every beneficiary's.
      AND (umss.assigned_member_id IS NULL OR umss.assigned_member_id = umm.member_id)
     JOIN products gc ON gc.id = umss.product_id
     JOIN product_professional_services sips
       ON sips.product_id = gc.id AND sips.gym_id = pa.gym_id
     JOIN professional_services ps
       ON ps.id = sips.professional_service_id AND ps.deleted_at IS NULL
     JOIN gym_professional_services gps
       ON gps.professional_service_id = ps.id AND gps.gym_id = pa.gym_id AND gps.status = 'active'
     WHERE pa.gym_id = ? AND ${entitlingAssignmentSql('pa')}
       AND pa.starts_at <= UTC_DATE()
       AND (pa.ends_at IS NULL OR pa.ends_at >= UTC_DATE())`;
}

/** One plan Session Benefit line a member holds, per Professional Service it grants. */
export interface PlanSessionAllowanceLine {
  professional_service_id: number;
  quantity: number;
  frequency: string | null;
}

/**
 * #3090 stage 4: the plan Session Benefit lines this one member holds (their own, not the
 * family's), with each line's quantity and renewal Frequency (#918).
 */
export async function loadPlanSessionAllowanceLines(
  gymId: string,
  memberId: number,
): Promise<PlanSessionAllowanceLine[]> {
  const { rows } = await db.query<PlanSessionAllowanceLine>(
    `SELECT ps.id AS professional_service_id, umss.quantity, umss.frequency
     ${planSessionLinesFromSql('(?)')}`,
    [memberId, gymId],
  );
  return rows.map((r) => ({
    professional_service_id: Number(r.professional_service_id),
    quantity: Number(r.quantity),
    frequency: r.frequency ?? null,
  }));
}

/**
 * Every session-type Product the Member currently holds, expanded to
 * the Professional Services that deliver it.
 *
 * Only services that are visible to the gym and *enabled* for it
 * (`gym_professional_services.status = 'active'`) are returned, matching
 * `validateProfessionalServiceId()` in `professionalServices.ts`: a service
 * the gym has switched off must not make a slot eligible.
 *
 * `products` is not filtered on `deleted_at` — a package stays spendable
 * after the catalogue item behind it is retired, the same rule
 * `billing-simulation.ts` applies to granted items.
 */
export async function loadMemberProfessionalServiceGrants(
  gymId: string,
  memberId: number,
): Promise<ProfessionalServiceGrantRow[]> {
  // #2670 stage 2: the wallet is the Family's — every member's grants, the family's ledger.
  const wallet = await familyWalletOf(db, gymId, memberId);
  const ids = wallet.memberIds;
  const IN = inList(ids);
  // Resolving the Product behind a purchased package through
  // MIN(gc.id) rather than a plain join: `products.class_package_id` (the
  // traceability FK added by migration 103) carries no uniqueness
  // constraint, so a join could return the same package once per
  // duplicated catalogue row.
  const { rows: packageRows } = await db.query<ProfessionalServiceGrantRow>(
    `SELECT ps.id           AS professional_service_id,
            ps.name         AS professional_service_name,
            'class_package' AS kind,
            ucp.id          AS reference_id,
            gc.id           AS product_id,
            ${productNameSql('gc')}         AS product_name,
            ucp.sessions_remaining AS sessions,
            ucp.member_id   AS holder_member_id
     FROM user_class_packages ucp
     JOIN products gc
       ON gc.id = (SELECT MIN(gc2.id) FROM products gc2
                   WHERE gc2.class_package_id = ucp.class_package_id AND gc2.gym_id = ucp.gym_id)
     JOIN product_professional_services sips
       ON sips.product_id = gc.id AND sips.gym_id = ucp.gym_id
     JOIN professional_services ps
       ON ps.id = sips.professional_service_id AND ps.deleted_at IS NULL
     JOIN gym_professional_services gps
       ON gps.professional_service_id = ps.id AND gps.gym_id = ucp.gym_id AND gps.status = 'active'
     WHERE ucp.gym_id = ? AND ucp.member_id IN ${IN} AND ucp.status = 'active'
       AND ucp.sessions_remaining > 0 AND ucp.expires_at >= UTC_DATE()`,
    [gymId, ...ids],
  );

  // #3026 stage 3b: the applications are the plan snapshot's own `plan_promotion_snapshots` rows.
  // reference_id is the *application* (its legacy id, `source_id`), not
  // the benefit row: the same Promotion applied to two active assignments
  // grants its sessions twice, and keying on the benefit row would collapse
  // them into one.
  const { rows: promotionRows } = await db.query<ProfessionalServiceGrantRow>(
    `SELECT ps.id               AS professional_service_id,
            ps.name             AS professional_service_name,
            'promotion_session' AS kind,
            COALESCE(pps.source_id, pps.id) AS reference_id,
            gc.id               AS product_id,
            ${productNameSql('gc')}             AS product_name,
            psn.quantity        AS sessions,
            pa.member_id        AS holder_member_id
     FROM plan_snapshots pa
     JOIN plan_promotion_snapshots pps
       ON pps.plan_snapshot_id = ${promotionHolderSql('pa.id')} AND pps.gym_id = pa.gym_id
      AND pps.status IN ('applied', 'superseded')
     JOIN promotion_session psn
       ON psn.promotion_id = pps.promotion_id AND psn.gym_id = pa.gym_id
     JOIN products gc ON gc.id = psn.product_id
     JOIN product_professional_services sips
       ON sips.product_id = gc.id AND sips.gym_id = pa.gym_id
     JOIN professional_services ps
       ON ps.id = sips.professional_service_id AND ps.deleted_at IS NULL
     JOIN gym_professional_services gps
       ON gps.professional_service_id = ps.id AND gps.gym_id = pa.gym_id AND gps.status = 'active'
     WHERE pa.gym_id = ? AND pa.member_id IN ${IN} AND ${entitlingAssignmentSql('pa')}`,
    [gymId, ...ids],
  );

  // `products.units` is the number of sessions a Session item bundles
  // (migration 103 copies `class_packages.number_of_sessions` into it), so an
  // attachment of quantity 2 of a 10-session item is 20 sessions.
  //
  // #2126 stage 3j: the lines are read from `product_periodical_snapshots`, kept
  // equal to each version's recurring lines by stage 2's dual-write. The grant is
  // still identified by the legacy line id (`source_id`), which is what the
  // consumption ledger's `source_reference_id` holds for this kind.
  const { rows: serviceRows } = await db.query<ProfessionalServiceGrantRow>(
    `SELECT ps.id                 AS professional_service_id,
            ps.name               AS professional_service_name,
            'membership_service'  AS kind,
            umsv.source_id        AS reference_id,
            gc.id                 AS product_id,
            ${productNameSql('gc')}               AS product_name,
            umsv.quantity * COALESCE(gc.units, 1) AS sessions,
            pa.member_id          AS holder_member_id,
            LEAST(COALESCE(umsv.ends_at, pa.ends_at), COALESCE(pa.ends_at, umsv.ends_at)) AS renews_until
     FROM plan_snapshots pa
     JOIN product_set_periodical_snapshots umsvl
       ON umsvl.product_set_id = ${assignmentLineVersionId('pa.anchor_plan_snapshot_id')}
     JOIN product_periodical_snapshots umsv
       ON umsv.id = umsvl.product_periodical_snapshot_id AND umsv.gym_id = pa.gym_id
          AND umsv.source_id IS NOT NULL
     JOIN products gc ON gc.id = umsv.product_id AND gc.type = 'sessions'
     JOIN product_professional_services sips
       ON sips.product_id = gc.id AND sips.gym_id = pa.gym_id
     JOIN professional_services ps
       ON ps.id = sips.professional_service_id AND ps.deleted_at IS NULL
     JOIN gym_professional_services gps
       ON gps.professional_service_id = ps.id AND gps.gym_id = pa.gym_id AND gps.status = 'active'
     WHERE pa.gym_id = ? AND pa.member_id IN ${IN} AND pa.anchor_plan_snapshot_id IS NOT NULL
       AND ${ENTITLED_ASSIGNMENT_SQL} AND ${isCurrentAssignmentSnapshotSql('pa')}
       AND umsv.starts_at <= UTC_DATE()
       AND (umsv.ends_at IS NULL OR umsv.ends_at >= UTC_DATE())`,
    [gymId, ...ids],
  );

  // #3646: a paid one-time Sessions Product (`product_session_snapshots`, the purchase's frozen
  // copy) grants its units × quantity to the member it is for (`assigned_member_id`, the
  // purchaser by default, #2609) while it is valid. Only `active` counts — a purchase in the
  // cart, awaiting payment or whose payment failed or was cancelled grants nothing — and the
  // grant is derived on read, so a repeated payment completion cannot credit it twice. A
  // cancellation keeps it until its `valid_until` (#1693). The reference is the purchase id
  // (`source_id`), which the consumption ledger then holds.
  const { rows: purchaseRows } = await db.query<ProfessionalServiceGrantRow>(
    `SELECT ps.id               AS professional_service_id,
            ps.name             AS professional_service_name,
            'product_purchase'  AS kind,
            pss.source_id       AS reference_id,
            gc.id               AS product_id,
            pss.product_name    AS product_name,
            COALESCE(pss.units, 1) * pss.quantity AS sessions,
            COALESCE(pss.assigned_member_id, pss.member_id) AS holder_member_id
     FROM product_session_snapshots pss
     JOIN products gc ON gc.id = pss.product_id
     JOIN product_professional_services sips
       ON sips.product_id = gc.id AND sips.gym_id = pss.gym_id
     JOIN professional_services ps
       ON ps.id = sips.professional_service_id AND ps.deleted_at IS NULL
     JOIN gym_professional_services gps
       ON gps.professional_service_id = ps.id AND gps.gym_id = pss.gym_id AND gps.status = 'active'
     WHERE pss.gym_id = ? AND pss.source_id IS NOT NULL AND pss.status = 'active'
       AND COALESCE(pss.assigned_member_id, pss.member_id) IN ${IN}
       AND (pss.valid_until IS NULL OR pss.valid_until >= UTC_DATE())`,
    [gymId, ...ids],
  );

  const { rows: planRows } = await db.query<ProfessionalServiceGrantRow>(
    `SELECT ps.id             AS professional_service_id,
            ps.name           AS professional_service_name,
            'plan_session'    AS kind,
            umss.id           AS reference_id,
            gc.id             AS product_id,
            ${productNameSql('gc')}           AS product_name,
            ${initialSessionAllowanceSql('pa.starts_at', 'umss.frequency', 'umss.quantity')}
              + COALESCE((SELECT SUM(par.quantity) FROM plan_allowance_renewals par
                                      WHERE par.plan_session_snapshot_id = umss.id), 0) AS sessions,
            umm.member_id     AS holder_member_id,
            IF(pa.ends_after_cycle = 1, UTC_DATE(), pa.ends_at) AS renews_until
     ${planSessionLinesFromSql(IN)}`,
    [...ids, gymId],
  );

  // #1189 stage 3: the sessions already spent from the grants that carry no
  // counter of their own. A returned row (`returned_at`) no longer counts.
  // #2670 stage 2: a grant's spends are the rows naming its holder (`member_id`); the
  // manual-adjustment grant is the family's, so its spends are the family's rows.
  const { rows: consumed } = await db.query<ConsumedTotal>(
    `SELECT psc.source_kind, psc.source_reference_id, psc.professional_service_id, ps.name,
            IF(psc.source_kind = 'manual_adjustment', NULL, psc.member_id) AS member_id, COUNT(*) AS consumed
       FROM professional_service_consumptions psc
       JOIN professional_services ps ON ps.id = psc.professional_service_id
      WHERE psc.gym_id = ? AND psc.returned_at IS NULL
        AND psc.source_kind <> 'class_package'
        AND ${walletLedgerScope('psc', wallet.familyId, IN)}
      GROUP BY psc.source_kind, psc.source_reference_id, psc.professional_service_id, ps.name,
               IF(psc.source_kind = 'manual_adjustment', NULL, psc.member_id)`,
    [gymId, ...walletLedgerParams(wallet.familyId, ids)],
  );

  // #1227 stage 1: staff corrections are one more source of the same balance.
  // Consumption is applied to the derived grants first, then the net
  // adjustment per service is folded in, then the sessions spent from the
  // manual-adjustment grant itself are taken off it.
  const { rows: adjustments } = await db.query(
    `SELECT psa.professional_service_id, psa.delta, ps.name
       FROM professional_service_adjustments psa
       JOIN professional_services ps ON ps.id = psa.professional_service_id AND ps.deleted_at IS NULL
       JOIN gym_professional_services gps
         ON gps.professional_service_id = ps.id AND gps.gym_id = psa.gym_id AND gps.status = 'active'
      WHERE psa.gym_id = ? AND ${walletAdjustmentScope('psa', wallet.familyId, IN)}`,
    [gymId, ...walletAdjustmentParams(wallet.familyId, ids)],
  );
  const derived = applyConsumption(
    [...packageRows, ...promotionRows, ...serviceRows, ...purchaseRows, ...planRows],
    consumed.filter((c) => c.source_kind !== MANUAL_ADJUSTMENT_KIND),
  );
  const manualConsumed = consumed.filter((c) => c.source_kind === MANUAL_ADJUSTMENT_KIND);
  if (adjustments.length === 0 && manualConsumed.length === 0) return derived;
  const names = new Map<number, string>(adjustments.map((a: { professional_service_id: number; name: string }) => [a.professional_service_id, a.name]));
  const withAdjustments = applyAdjustmentsToGrants(derived, netAdjustments(adjustments), names, SPEND_ORDER);
  // #1986: sessions spent against a service the Member had no balance on (a
  // staff booking that accepted a negative balance) are consumption of the
  // manual-adjustment grant at reference 0. Where no such grant exists they are
  // a debt, reported as one negative row so the balance reads below zero and a
  // later purchase or correction pays it off.
  const withDebt = [...withAdjustments];
  for (const c of manualConsumed) {
    if (Number(c.source_reference_id) !== MANUAL_ADJUSTMENT_REFERENCE_ID) continue;
    const serviceId = Number(c.professional_service_id);
    if (!Number.isInteger(serviceId) || serviceId <= 0) continue;
    if (withDebt.some((r) => r.professional_service_id === serviceId && r.kind === MANUAL_ADJUSTMENT_KIND)) continue;
    withDebt.push({
      professional_service_id: serviceId,
      professional_service_name: c.name ?? '',
      kind: MANUAL_ADJUSTMENT_KIND,
      reference_id: MANUAL_ADJUSTMENT_REFERENCE_ID,
      product_id: 0,
      product_name: '',
      sessions: 0,
    });
  }
  return applyConsumption(withDebt, manualConsumed);
}

/**
 * #2670 stage 2: which ledger rows (consumptions, reservations) belong to a wallet. A
 * grant's rows follow its holder (`member_id IN` the family), so a grant and its spends
 * move together; the family's own manual-adjustment rows are the family's (`family_id`).
 */
export function walletLedgerScope(alias: string, familyId: number | null, memberIn: string): string {
  return familyId != null
    ? `((${alias}.source_kind <> 'manual_adjustment' AND ${alias}.member_id IN ${memberIn})
        OR (${alias}.source_kind = 'manual_adjustment'
            AND (${alias}.family_id = ? OR (${alias}.family_id IS NULL AND ${alias}.member_id IN ${memberIn}))))`
    : `${alias}.member_id IN ${memberIn}`;
}

export function walletLedgerParams(familyId: number | null, memberIds: number[]): unknown[] {
  return familyId != null ? [...memberIds, familyId, ...memberIds] : [...memberIds];
}

/**
 * #2670 stage 2: the staff corrections of a wallet are the family's (`family_id`); a row
 * written with no family (a writer predating the column) is its member's.
 */
export function walletAdjustmentScope(alias: string, familyId: number | null, memberIn: string): string {
  return familyId != null
    ? `(${alias}.family_id = ? OR (${alias}.family_id IS NULL AND ${alias}.member_id IN ${memberIn}))`
    : `${alias}.member_id IN ${memberIn}`;
}

export function walletAdjustmentParams(familyId: number | null, memberIds: number[]): unknown[] {
  return familyId != null ? [familyId, ...memberIds] : [...memberIds];
}

/** The Member's Professional Services with their session counts, ready to serve. */
export async function resolveMemberProfessionalServices(
  gymId: string,
  memberId: number,
): Promise<MemberProfessionalService[]> {
  return aggregateProfessionalServiceGrants(await loadMemberProfessionalServiceGrants(gymId, memberId));
}
