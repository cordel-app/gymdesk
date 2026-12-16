/**
 * #2125 M6a — who an assignment covers, read straight from its plan snapshot's
 * `plan_snapshot_beneficiaries`.
 *
 * This is the definition the `user_membership_members` view carried (migration 388), moved into the
 * code so the view can be dropped (migration 407): the latest plan snapshot of each assignment (the
 * snapshot's own `anchor_plan_snapshot_id`) and that snapshot's beneficiaries, with the view's columns. It is a derived table, used as
 * `FROM ${ASSIGNMENT_BENEFICIARIES} umm` or `JOIN ${ASSIGNMENT_BENEFICIARIES} umm ON …`, and the one
 * place that spelling lives: a reader asks it, never `plan_snapshot_beneficiaries` through a second
 * "which snapshot is the assignment's" rule.
 *
 * #4471 stage 11: a snapshot's assignment is its own `anchor_plan_snapshot_id`; a snapshot that names
 * none covers no assignment. There is no fallback to the linking set's first plan, which named another
 * plan's assignment for every further plan of a multi-plan set.
 *
 * Columns: `user_membership_id`, `gym_id`, `member_id`, `is_owner`, `created_at`.
 */
const SNAPSHOT_ASSIGNMENT = 's.anchor_plan_snapshot_id';

export const ASSIGNMENT_BENEFICIARIES = `(
  SELECT DISTINCT x.user_membership_id AS user_membership_id,
         b.gym_id AS gym_id, b.member_id AS member_id, b.is_owner AS is_owner, b.created_at AS created_at,
         b.fee_direct_adjustment_action AS fee_direct_adjustment_action,
         b.fee_direct_adjustment_value AS fee_direct_adjustment_value
    FROM (SELECT a.id, a.gym_id, a.user_membership_id,
                 ROW_NUMBER() OVER (PARTITION BY a.gym_id, a.user_membership_id ORDER BY a.id DESC) AS rn
            FROM (SELECT s.id, s.gym_id, ${SNAPSHOT_ASSIGNMENT} AS user_membership_id
                    FROM plan_snapshots s
                   WHERE EXISTS (SELECT 1 FROM product_set_plan_snapshots j
                                   JOIN product_sets ps ON ps.id = j.product_set_id AND ps.gym_id = s.gym_id
                                  WHERE j.plan_snapshot_id = s.id)) a
           WHERE a.user_membership_id IS NOT NULL) x
    JOIN plan_snapshot_beneficiaries b ON b.plan_snapshot_id = x.id AND b.gym_id = x.gym_id
   WHERE x.rn = 1)`;
