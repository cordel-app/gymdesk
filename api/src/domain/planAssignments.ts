/**
 * #2125 M6b-3 — a Membership Plan assignment read from `plan_snapshots`, the record that replaces
 * `user_memberships` (Oscar's option A).
 *
 * An assignment is the snapshots sharing one `anchor_plan_snapshot_id` (M6b-1). At any moment exactly one of
 * them says what the assignment is now, and this is the one place that says which:
 *
 *   1. the snapshot the owner's **Active** Product Set links. The Active set is the set the
 *      assignment lives in: a pause, a resume and a cancellation are written on its snapshot
 *      (M6b-2), and covered Members follow it. A Draft or Pending Payment set states no lifecycle
 *      of its own, so a copy such a set owns (a proposed change nobody committed) never answers
 *      for the running plan;
 *   2. otherwise the snapshot of the latest Product Set linking the assignment: a Draft-only
 *      assignment, or a closed one whose last set is superseded.
 *
 * A snapshot no Product Set links is not an assignment's state at all.
 *
 * Readers move onto this group by group; `plan-assignment-legacy-readers.unit.test.ts` pins the
 * `user_memberships` statements that are left, and that list may only shrink. Do not add a second
 * spelling of "which snapshot is the assignment's" beside this one.
 */
import { entitledAssignmentSql } from './assignmentStatus';

/** SQL for the id of the snapshot that states an assignment's current identity, dates and status. */
export const currentAssignmentSnapshotSql = (assignmentExpr: string, gymExpr: string): string =>
  `(SELECT cas.id FROM product_set_plan_snapshots caj
      JOIN plan_snapshots cas ON cas.id = caj.plan_snapshot_id
      JOIN product_sets cap ON cap.id = caj.product_set_id
     WHERE cas.anchor_plan_snapshot_id = ${assignmentExpr} AND cas.gym_id = ${gymExpr}
     ORDER BY (cap.status = 'active') DESC, cap.id DESC, cas.id DESC LIMIT 1)`;

/** Predicate: the `plan_snapshots` row `alias` is the current snapshot of its assignment. */
export const isCurrentAssignmentSnapshotSql = (alias = 'pa'): string =>
  `${alias}.id = ${currentAssignmentSnapshotSql(`${alias}.anchor_plan_snapshot_id`, `${alias}.gym_id`)}`;

/**
 * Predicate: the `plan_snapshots` row `alias` is an assignment that entitles its beneficiaries
 * today (`entitledAssignmentSql()`, #2659 stage 2, asked of the current snapshot).
 */
export const entitlingAssignmentSql = (alias = 'pa'): string =>
  `(${entitledAssignmentSql(alias)} AND ${isCurrentAssignmentSnapshotSql(alias)})`;

/**
 * Predicate: the assignment whose snapshot is `alias` covers a Member (one `?`: the member id).
 * Coverage is the snapshot's own `plan_snapshot_beneficiaries` (#2125 stage 21); the payer is not
 * a beneficiary unless the plan says so (stage 22). `memberExpr` defaults to a `?`; a correlated
 * reader passes a column (#3281's enrollment status).
 */
export const assignmentCoversMemberSql = (alias = 'pa', memberExpr = '?'): string =>
  `EXISTS (SELECT 1 FROM plan_snapshot_beneficiaries pab
            WHERE pab.plan_snapshot_id = ${alias}.id AND pab.gym_id = ${alias}.gym_id AND pab.member_id = ${memberExpr})`;

/**
 * #2125 M6b-10 — predicate: the `plan_snapshots` row `alias` is the current snapshot of the
 * assignment an assignment id (`anchor_plan_snapshot_id`) names. Routes, payment requests and audit rows still
 * name an assignment by that id, and every snapshot of one carries it
 * (`anchor_plan_snapshot_id`); one legacy id is exactly one `anchor_plan_snapshot_id` (M6b-1), so this
 * matches at most one row. For a reader that needs what never changes over an assignment's life
 * (its owner, its Membership Plan), so it holds whatever the assignment's status is. Since the
 * settle run (M6b-13) the current snapshot of a closed assignment carries its closed status, so a
 * reader may ask that status through it too (M6b-15: a staff-raised payment request).
 */
export const assignmentOfLegacyIdSql = (legacyIdExpr: string, alias = 'pa'): string =>
  `(${alias}.anchor_plan_snapshot_id = ${legacyIdExpr} AND ${isCurrentAssignmentSnapshotSql(alias)})`;

/**
 * #2125 M6b-37 — predicate: the `plan_snapshots` row `alias` is the current snapshot of the
 * assignment an anchor names (`plan_snapshots.anchor_plan_snapshot_id`, the id of its first snapshot). For a
 * reader that already holds the anchor (since N3b, `productSetPrimaryAssignmentSql()` of a Product Set):
 * it asks the assignment by its own identity rather than through the assignment id
 * (`assignmentOfLegacyIdSql()`), which is how a Product Set's readers stop reading
 * `product_sets.user_membership_id` before that column is dropped.
 */
export const assignmentOfAnchorSql = (anchorExpr: string, alias = 'pa'): string =>
  `(${alias}.anchor_plan_snapshot_id = ${anchorExpr} AND ${isCurrentAssignmentSnapshotSql(alias)})`;

/**
 * #2125 M6b-13 — the current snapshot of every assignment a Member **owns**, as rows shaped like
 * the `user_memberships` row they replace, for the readers that need a closed plan's status and
 * dates (the New Member rule, the enrollment status). Needs the settle run (M6b-6/7), which is
 * what makes a closed assignment's current snapshot carry its closed status and dates.
 *
 * `created_at` is the assignment's, not the snapshot's: the anchor snapshot (`anchor_plan_snapshot_id`) is
 * the assignment's first, while a lifecycle copy is written later and would date the assignment by
 * its last change. Alias `pa` is the current snapshot and `anc` its anchor; the caller adds its own
 * owner predicate on `pa.member_id`.
 */
export const OWNED_ASSIGNMENTS_FROM_SQL =
  `plan_snapshots pa JOIN plan_snapshots anc ON anc.id = pa.anchor_plan_snapshot_id AND anc.gym_id = pa.gym_id`;

/** Predicate over `OWNED_ASSIGNMENTS_FROM_SQL`: `pa` is the current snapshot of its assignment. */
export const OWNED_ASSIGNMENT_IS_CURRENT_SQL = isCurrentAssignmentSnapshotSql('pa');

/**
 * #2125 M6b-14 — one Member's owned assignments as a derived table shaped like the
 * `user_memberships` rows it replaces (`id` is the legacy id the routes still name, `created_at`
 * the assignment's, from its anchor), for the member's own plan reads: `GET /me/membership`'s
 * current plan, other live plans, Drafts and Past list, and the Payments forecast, which must pick
 * the same assignment through `MEMBER_CURRENT_ASSIGNMENT_ORDER`. Each assignment's current
 * snapshot; a snapshot that names no legacy row is left out, as it was when these read the table.
 * Binds two `?`: the gym id, then the member id. Use it as `FROM ${OWNED_ASSIGNMENT_ROWS_SQL} um`.
 */
// #3985: both row shapes below carry `current_plan_snapshot_id`, the snapshot an assignment's
// frozen Plan Name and Description are read from (`localizeSnapshotPlanNames()`).
export const OWNED_ASSIGNMENT_ROWS_SQL = `(
  SELECT pa.anchor_plan_snapshot_id AS id, pa.gym_id, pa.member_id, pa.membership_plan_id,
         pa.status, pa.starts_at, pa.ends_at, pa.closed_at, anc.created_at,
         pa.id AS current_plan_snapshot_id
    FROM ${OWNED_ASSIGNMENTS_FROM_SQL}
   WHERE pa.gym_id = ? AND pa.member_id = ? AND pa.anchor_plan_snapshot_id IS NOT NULL
     AND ${OWNED_ASSIGNMENT_IS_CURRENT_SQL})`;

/**
 * #2125 M6b-31 — the assignment's last modification, read off its snapshots. M6b-30 dual-writes
 * `modified_at` / `modified_by` onto a snapshot no other Product Set links (a copy carries its
 * source's), so the assignment's latest modifier is on whichever of its snapshots was written last,
 * not necessarily on the current one. One correlated subquery per column, over the snapshot
 * `alias`'s assignment: the latest non-null `modified_at`, ties to the latest snapshot.
 */
export const assignmentModifierSql = (column: 'modified_at' | 'modified_by', alias = 'pa'): string =>
  `(SELECT amod.${column} FROM plan_snapshots amod
     WHERE amod.anchor_plan_snapshot_id = ${alias}.anchor_plan_snapshot_id AND amod.gym_id = ${alias}.gym_id
     ORDER BY amod.modified_at IS NULL, amod.modified_at DESC, amod.id DESC LIMIT 1)`;

/**
 * #2125 M6b-31 — every assignment of one gym as its current snapshot, with what the Member card's
 * plan history reports beside the lifecycle: the assignment's creation (its anchor snapshot's
 * `created_at` / `created_by`, the anchor being the assignment's first snapshot, M6b-13's rule),
 * its last modification (`assignmentModifierSql()`) and the soft-delete pair of the current
 * snapshot. Shaped like the `user_memberships` row it replaces (`id` is the legacy id).
 * M6b-32: every column of that row, so `LIST_SELECT` (the assignments list and every write's
 * answer) reads it as `um.*`: `purchased_at` and `replace_on_activation` off the current snapshot,
 * and `replaces_user_membership_id` as the legacy id of the assignment the current snapshot's
 * `replaces_assignment_id` names.
 * Binds one `?`: the gym id. Use it as `FROM ${ASSIGNMENT_HISTORY_ROWS_SQL} um`.
 */
export const ASSIGNMENT_HISTORY_ROWS_SQL = `(
  SELECT pa.anchor_plan_snapshot_id AS id, pa.gym_id, pa.member_id, pa.membership_plan_id,
         pa.status, pa.starts_at, pa.ends_at, pa.closed_at, anc.created_at, anc.created_by,
         pa.id AS current_plan_snapshot_id,
         ${assignmentModifierSql('modified_at')} AS modified_at,
         ${assignmentModifierSql('modified_by')} AS modified_by,
         pa.deleted_at, pa.deleted_by,
         pa.purchased_at, pa.replace_on_activation,
         (SELECT rep.anchor_plan_snapshot_id FROM plan_snapshots rep
           WHERE rep.id = pa.replaces_assignment_id AND rep.gym_id = pa.gym_id) AS replaces_user_membership_id
    FROM ${OWNED_ASSIGNMENTS_FROM_SQL}
   WHERE pa.gym_id = ? AND pa.anchor_plan_snapshot_id IS NOT NULL
     AND ${OWNED_ASSIGNMENT_IS_CURRENT_SQL})`;

/**
 * #2125 M6b-17 — every assignment of one gym as a derived table shaped like the `user_memberships`
 * rows it replaces, each read from its current snapshot (`OWNED_ASSIGNMENT_ROWS_SQL` without the
 * owner bound), for a reader that scopes the assignments itself: the Billing Simulation's loader
 * (by owner or by legacy id). `id` is the legacy id the routes still name; a snapshot that names no
 * legacy row is left out. Binds one `?`: the gym id. Use it as `FROM ${GYM_ASSIGNMENT_ROWS_SQL} um`.
 */
export const GYM_ASSIGNMENT_ROWS_SQL = `(
  SELECT pa.anchor_plan_snapshot_id AS id, pa.gym_id, pa.member_id, pa.membership_plan_id,
         pa.status, pa.starts_at, pa.ends_at, pa.closed_at, anc.created_at
    FROM ${OWNED_ASSIGNMENTS_FROM_SQL}
   WHERE pa.gym_id = ? AND pa.anchor_plan_snapshot_id IS NOT NULL
     AND ${OWNED_ASSIGNMENT_IS_CURRENT_SQL})`;

/**
 * #4471 stage 1 — predicate: the `product_set_plan_snapshots` row `jAlias` of the Product Set
 * `setAlias` carries the assignment its plan snapshot names (`anchor_plan_snapshot_id`). A Product Set
 * carries the assignment of every plan snapshot it links, entitlement-only rows excepted (a plan carried
 * to its last paid day is not one of the set's plans); a set that is not yet Active (In Cart, Pending
 * Payment) does not carry an assignment another Product Set already holds — a snapshot it shares with
 * that set (a plain Draft linking the running plan unchanged) or a copy of one (a Draft that edited the
 * running plan, which opens its own assignment when it is activated) — because that assignment is the
 * running version's until this one is Active. The relation is read
 * off the data the set already holds: there is no flag and no primary assignment
 * (`projects_assignment` was dropped by migration 572).
 */
export const setCarriesAssignmentRowSql = (jAlias: string, setAlias: string): string =>
  `(${jAlias}.entitlement_only = 0 AND NOT (${setAlias}.status IN ('in_cart', 'pending_payment')
      AND ${assignmentHeldElsewhereSql(jAlias, setAlias)}))`;

/**
 * #4471 stage 1 — predicate: the assignment the plan snapshot of `product_set_plan_snapshots` row
 * `jAlias` of the set `setAlias` names is also held, as one of its plans, by the running version of
 * it: an Active Product Set or the set's own predecessor that links that snapshot, or another
 * snapshot of the same assignment, not for entitlement only (a plan cancelling at its period end that
 * a cart reactivates is the cart's). Superseded history further back holds nothing.
 */
const assignmentHeldElsewhereSql = (jAlias: string, setAlias: string): string =>
  `EXISTS (
      SELECT 1 FROM plan_snapshots ${jAlias}_own
        JOIN plan_snapshots ${jAlias}_oth ON ${jAlias}_oth.anchor_plan_snapshot_id = ${jAlias}_own.anchor_plan_snapshot_id
        JOIN product_set_plan_snapshots ${jAlias}_sh ON ${jAlias}_sh.plan_snapshot_id = ${jAlias}_oth.id
        /* a derived table, so a statement that updates product_sets may use this (MySQL error 1093) */
        JOIN (SELECT id, status FROM product_sets) ${jAlias}_hs ON ${jAlias}_hs.id = ${jAlias}_sh.product_set_id
       WHERE ${jAlias}_own.id = ${jAlias}.plan_snapshot_id
         AND ${jAlias}_sh.product_set_id <> ${jAlias}.product_set_id AND ${jAlias}_sh.entitlement_only = 0
         AND (${jAlias}_hs.status = 'active' OR ${jAlias}_hs.id <=> ${setAlias}.previous_product_set_id))`

/**
 * #4471 stage 1 — the assignment the Product Set `alias` opened on its primary plan itself: that plan's
 * anchor when no other Product Set holds the assignment, else NULL. For the projection, which runs as
 * the set becomes Active and must tell the version's own Draft assignment (activated in place) from a
 * predecessor's assignment the version links or copied (continued, or superseded by a new one).
 */
export const productSetOwnPrimaryAssignmentSql = (alias = 'ps'): string =>
  `(SELECT pso_s.anchor_plan_snapshot_id FROM product_set_plan_snapshots pso_j
      JOIN plan_snapshots pso_s ON pso_s.id = pso_j.plan_snapshot_id
     WHERE pso_j.product_set_id = ${alias}.id AND pso_j.entitlement_only = 0
       AND NOT ${assignmentHeldElsewhereSql('pso_j', alias)}
       AND pso_j.id = (SELECT MIN(pso_p.id) FROM product_set_plan_snapshots pso_p
                        WHERE pso_p.product_set_id = ${alias}.id AND pso_p.entitlement_only = 0))`

/**
 * #4471 stage 1 — the assignment of the Product Set `alias`'s primary plan snapshot (its first
 * non-entitlement row, the plan `product_sets.membership_plan_id` names), when the set carries it
 * (`setCarriesAssignmentRowSql()`); NULL otherwise. For the readers that still read one assignment per
 * Product Set — the structural primary plan that `product_sets.membership_plan_id` already names, which
 * the later stages of #4471 retire.
 */
export const productSetPrimaryAssignmentSql = (alias = 'ps'): string =>
  `(SELECT psa_s.anchor_plan_snapshot_id FROM product_set_plan_snapshots psa_j
      JOIN plan_snapshots psa_s ON psa_s.id = psa_j.plan_snapshot_id
     WHERE psa_j.product_set_id = ${alias}.id AND ${setCarriesAssignmentRowSql('psa_j', alias)}
       AND psa_j.id = (SELECT MIN(psp_j.id) FROM product_set_plan_snapshots psp_j
                        WHERE psp_j.product_set_id = ${alias}.id AND psp_j.entitlement_only = 0))`;

/**
 * #4471 stage 3 — predicate: the Product Set `alias` carries the assignment `legacyIdExpr` names on
 * *any* of its plans (`setCarriesAssignmentRowSql()`), whatever the set's status. For the per-assignment
 * edit paths (`⋮ → Edit`, an Active-set edit through the bridge), which act on that one assignment of the
 * set they find and leave the set's other plans linked as they are. `legacyIdExpr` is a column or a `?`.
 */
export const productSetCarryingAssignmentSql = (legacyIdExpr: string, alias = 'ps'): string =>
  `EXISTS (SELECT 1 FROM product_set_plan_snapshots pcy_j
             JOIN plan_snapshots pcy_s ON pcy_s.id = pcy_j.plan_snapshot_id
            WHERE pcy_j.product_set_id = ${alias}.id AND pcy_s.anchor_plan_snapshot_id = ${legacyIdExpr}
              AND ${setCarriesAssignmentRowSql('pcy_j', alias)})`;

/**
 * #2125 M6b-41 / #4471 stages 1-5 — predicate: the Product Set `alias` is a version of the assignment an
 * assignment id (`anchor_plan_snapshot_id`) names. For the lookups that are handed an assignment id and
 * want the set that is that assignment's version; `legacyIdExpr` is a column or a `?`.
 *
 * Since stage 5 it is the set carrying the assignment on *any* of its plans
 * (`productSetCarryingAssignmentSql()`), whatever the set's status: every plan of a set is an ordinary
 * assignment, so no lookup reaches a set only through its first plan. The writers handed the set act on
 * that one assignment of it — a cart's plan through its own snapshot (`planSnapshotOfAssignment()`,
 * stage 2), an edit through a new version copying that plan alone (stage 3), a cancellation through a
 * new version without that plan (`retireProjected()`, stage 5).
 */
export const productSetOfLegacyAssignmentSql = (legacyIdExpr: string, alias = 'ps'): string =>
  productSetCarryingAssignmentSql(legacyIdExpr, alias);

/**
 * #4471 stage 4 — every assignment the Product Set `alias` carries (`setCarriesAssignmentRowSql()`), as
 * a subquery of assignment ids (`anchor_plan_snapshot_id`) for `x IN ${...}`. For the readers that act
 * on the whole set's money and so on all of its plans alike — the set's derived billing values, the
 * pause the nightly run writes after failed days — with no plan of the set treated as the primary one.
 */
export const productSetCarriedAssignmentsSql = (alias = 'ps'): string =>
  `(SELECT pcd_s.anchor_plan_snapshot_id FROM product_set_plan_snapshots pcd_j
      JOIN plan_snapshots pcd_s ON pcd_s.id = pcd_j.plan_snapshot_id
     WHERE pcd_j.product_set_id = ${alias}.id AND pcd_s.anchor_plan_snapshot_id IS NOT NULL
       AND ${setCarriesAssignmentRowSql('pcd_j', alias)})`;

/**
 * #4471 stage 9 — the first assignment the Product Set `alias` carries (`productSetCarriedAssignmentsSql()`),
 * in the order the set links its plans; NULL when it carries none. Read over **every** plan of the set,
 * never its first one: a member's cart links the running plan unchanged first (a shared link, carried by
 * the Active set) and carries a plan staff assigned into it after it (#4434). For the readers that ask
 * whether an In Cart set holds an assignment staff opened (`linked_user_membership_id`, read by
 * `awaitsStaffSetup()` and the recurring-products Draft reuse) and need a value, not a predicate.
 */
export const productSetFirstCarriedAssignmentSql = (alias = 'ps'): string =>
  `(SELECT pfc_s.anchor_plan_snapshot_id FROM product_set_plan_snapshots pfc_j
      JOIN plan_snapshots pfc_s ON pfc_s.id = pfc_j.plan_snapshot_id
     WHERE pfc_j.product_set_id = ${alias}.id AND pfc_s.anchor_plan_snapshot_id IS NOT NULL
       AND ${setCarriesAssignmentRowSql('pfc_j', alias)}
     ORDER BY pfc_j.id LIMIT 1)`;

/**
 * #4471 stage 7 — predicate: the Product Set `alias` carries no assignment at all
 * (`productSetCarriedAssignmentsSql()` is empty) — a plain set of Products, or a Draft that only links
 * plans another version holds. Read over **every** plan of the set, never its first one, so a set whose
 * first plan is a shared link and whose second is its own assignment is not "plain".
 */
export const productSetCarriesNoAssignmentSql = (alias = 'ps'): string =>
  `NOT EXISTS ${productSetCarriedAssignmentsSql(alias)}`;

/**
 * #4401 / #4471 stage 3 — the running assignment the assignment whose anchor snapshot is `anchorExpr`
 * edits: an `⋮ → Edit` Draft owns a copy of the edited assignment's snapshot and is anchored on it, so
 * the copy's `copied_from_plan_snapshot_id` names a snapshot of the edited assignment. NULL for an
 * assignment frozen fresh (no lineage). Derived on read; nothing is stored. `gymExpr` scopes the read.
 */
export const editedAssignmentSql = (anchorExpr: string, gymExpr: string): string =>
  `(SELECT ed_src.anchor_plan_snapshot_id
      FROM plan_snapshots ed_anc JOIN plan_snapshots ed_src ON ed_src.id = ed_anc.copied_from_plan_snapshot_id
     WHERE ed_anc.id = ${anchorExpr} AND ed_anc.gym_id = ${gymExpr} AND ed_src.gym_id = ed_anc.gym_id
       AND ed_src.anchor_plan_snapshot_id IS NOT NULL AND ed_src.anchor_plan_snapshot_id <> ed_anc.id)`;

/**
 * #2125 M6b-42 — the assignment id of the Product Set `alias`'s primary plan; since #4471 stage 1
 * `productSetPrimaryAssignmentSql()` itself (the assignment id is the anchor's own id since N1).
 */
export const productSetLegacyAssignmentIdSql = (alias = 'ps'): string => productSetPrimaryAssignmentSql(alias);

/**
 * #2125 N3a — the value a new `payment_requests.anchor_plan_snapshot_id` is written with: the anchor
 * plan snapshot whose id is the assignment id bound to the first `?`, of the gym bound to the second,
 * or NULL where no snapshot of that gym anchors that id (an id read off a request body, a stale page).
 * Written inside the INSERT so a payment request can never name a snapshot that is not an anchor.
 */
export const ANCHOR_PLAN_SNAPSHOT_VALUE_SQL =
  `(SELECT pa_req.id FROM plan_snapshots pa_req
     WHERE pa_req.id = ? AND pa_req.gym_id = ? AND pa_req.anchor_plan_snapshot_id = pa_req.id)`;
