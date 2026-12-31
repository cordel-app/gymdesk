import { planSnapshotInheritedSql } from './plan-snapshot-lines';

/**
 * #2887 — which plans of a cancelled Product Set are past Membership Plans.
 *
 * #2747 lists a Product Set cancelled while it awaited its first payment under
 * Past, because a plan chosen and never paid has no assignment row to read as
 * history. But a Pending Payment set is not always a new plan: a cart that only
 * added Products (#2746) carries the member's running plan along, linked from
 * the previous set or copied from it. Cancelling that cart cancels no plan — the
 * plan is still the Active assignment — so listing the set under Past counted
 * the running plan a second time, and the Past count disagreed with what the
 * member actually ended.
 *
 * A past plan is therefore a plan snapshot the cancelled set itself added: not
 * inherited from the previous set (`planSnapshotInheritedSql()`, the one
 * derivation of "carried over") and naming no assignment
 * (`anchor_plan_snapshot_id`), since an assignment is already a row of the
 * history. #4881 stage 3: the list is of **plans**, one row per such snapshot,
 * each with its own Membership Plan, name and start date. It used to be one row
 * per set, read off the set's first plan, so a set cancelled with two new plans
 * listed one of them and a set whose first plan was an assignment listed that
 * plan instead of the one that ended. Used by both readers of the list — the
 * Member card's configuration read and the Members App's `GET /me/membership` —
 * so the two cannot disagree. Binds nothing; it expects the set aliased `ps`,
 * and names the plan snapshot `cps`.
 */
export const CANCELLED_PLANS_JOIN_SQL = `JOIN product_set_plan_snapshots cpj ON cpj.product_set_id = ps.id AND cpj.entitlement_only = 0
           JOIN plan_snapshots cps ON cps.id = cpj.plan_snapshot_id AND cps.gym_id = ps.gym_id`;

export const CANCELLED_PLANS_SQL = `ps.status = 'cancelled'
        AND cps.membership_plan_id IS NOT NULL
        AND cps.anchor_plan_snapshot_id IS NULL
        AND NOT ${planSnapshotInheritedSql('cps', 'ps.id')}`;
