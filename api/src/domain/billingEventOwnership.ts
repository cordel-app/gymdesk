/**
 * #1325 PR 3d — which assignment a Billing Event belongs to.
 *
 * `billing_events.user_membership_id` is gone (migration 256): a money row
 * belongs to a ProductSet (`product_set_id`, 3b's CHECK), and the operational
 * assignment is a projection of the chain's Active version
 * (`product_sets.user_membership_id`, 3a). So "the events of assignment X" and
 * "the assignment of event E" are both answered through the **owner's Product
 * Sets** — #2125 M5d-2 dropped `root_product_set_id`, and an owner holds one
 * history of Product Sets (one Active at a time) — and this module is the one
 * place either question is spelled in SQL. A reader that joined
 * `user_memberships` on a column of the event would be a second answer.
 *
 * An event belongs to the plans its owner's latest Product Set carrying any
 * assignment carries; a Billing Event of a superseded version is still that
 * contract's. Since #4471 stage 6 no plan of that set stands for it: the scalar
 * names an assignment only when the set carries exactly one, and a reader that
 * acts on the event's plans reads every one of them.
 *
 * #2125 M6b-38 — the link is read through the set's anchor
 * (`product_sets.plan_assignment_id`, M6b-36: the id of the assignment's first
 * plan snapshot), never through `product_sets.user_membership_id`, the column the
 * re-key drops. Both directions still speak the assignment id (`user_membership_id`) at
 * their edge (the scalar answers it, the predicate binds it), read off the anchor
 * snapshot's `anchor_plan_snapshot_id`, because every caller still names an
 * assignment by it.
 */
import { productSetCarriedAssignmentsSql, productSetCarryingAssignmentSql, setCarriesAssignmentRowSql } from './planAssignments';

/**
 * #4471 stage 6 — scalar subquery: the id of the owner's latest Product Set carrying any assignment,
 * for the event `<alias>` (an event is its owner's, so a Billing Event of a superseded version is still
 * that contract's). NULL for a purchase, a verification with no set, or a chain whose versions are all
 * plan-less.
 */
function eventOwnerSetSql(alias: string, p1: string, p2: string): string {
  return `(SELECT ${p2}.id FROM product_sets ${p1}
             JOIN product_sets ${p2}
               ON ${p2}.owner_member_id = ${p1}.owner_member_id AND ${p2}.gym_id = ${p1}.gym_id
            WHERE ${p1}.id = ${alias}.product_set_id AND EXISTS ${productSetCarriedAssignmentsSql(p2)}
            ORDER BY ${p2}.id DESC LIMIT 1)`;
}

/**
 * Scalar subquery: the assignment id (`anchor_plan_snapshot_id`) a Billing Event `<alias>` belongs to,
 * or NULL. Usable in a SELECT list or a JOIN condition.
 *
 * #4471 stage 6: an event is the money of its owner's latest Product Set carrying any assignment
 * (`eventOwnerSetSql()`), and it names one assignment only when that set carries exactly one. An event
 * of a set carrying several plans is the whole set's — no plan of it is the primary one — so the scalar
 * is NULL there, and a reader that acts on the event's plans reads all of them
 * (`eventCarriedAssignmentsSql()`). NULL also for a purchase, a verification with no set, or a chain
 * whose versions are all plan-less.
 */
export function eventAssignmentSql(alias = 'be'): string {
  return `(SELECT CASE WHEN COUNT(DISTINCT eas_s.anchor_plan_snapshot_id) = 1
                       THEN MIN(eas_s.anchor_plan_snapshot_id) END
             FROM product_set_plan_snapshots eas_j
             JOIN product_sets eas_p ON eas_p.id = eas_j.product_set_id
             JOIN plan_snapshots eas_s ON eas_s.id = eas_j.plan_snapshot_id
            WHERE eas_p.id = ${eventOwnerSetSql(alias, 'eas_p1', 'eas_p2')}
              AND eas_s.anchor_plan_snapshot_id IS NOT NULL
              AND ${setCarriesAssignmentRowSql('eas_j', 'eas_p')})`;
}

/**
 * #4471 stage 6 — every assignment the Billing Event `<alias>` belongs to, as a subquery of assignment
 * ids for `x IN ${...}`: all the assignments its owner's latest Product Set carrying any assignment
 * carries (`eventOwnerSetSql()`), the same set `eventAssignmentSql()` reads. For the readers that act on
 * every plan an event pays for alike — the pause after a rejected Retry, as the nightly run's after
 * failed days (stage 4).
 */
export function eventCarriedAssignmentsSql(alias = 'be'): string {
  return `(SELECT eca_s.anchor_plan_snapshot_id FROM product_set_plan_snapshots eca_j
             JOIN product_sets eca_p ON eca_p.id = eca_j.product_set_id
             JOIN plan_snapshots eca_s ON eca_s.id = eca_j.plan_snapshot_id
            WHERE eca_p.id = ${eventOwnerSetSql(alias, 'eca_p1', 'eca_p2')}
              AND eca_s.anchor_plan_snapshot_id IS NOT NULL
              AND ${setCarriesAssignmentRowSql('eca_j', 'eca_p')})`;
}

/**
 * Predicate: the event is on a Product Set of the owner whose Product Sets carry assignment `?` — on any
 * of their plans (#4471 stage 4: a set's further plan is the owner's as much as its first one,
 * `productSetCarryingAssignmentSql()`). Binds three parameters, in this order: `gymId, gymId, userMembershipId`.
 */
export function eventsOfAssignmentSql(alias = 'be'): string {
  return `${alias}.product_set_id IN (
            SELECT ps.id FROM product_sets ps
             WHERE ps.gym_id = ? AND ps.owner_member_id IN (
                     SELECT p2.owner_member_id FROM product_sets p2
                      WHERE p2.gym_id = ? AND ${productSetCarryingAssignmentSql('?', 'p2')}))`;
}

/**
 * #4471 stage 4 — predicate: the event belongs to one of the assignments `assignmentIdsSql` lists (a
 * subquery of assignment ids). An event is its owner's, so it belongs to every assignment that the owner's
 * latest Product Set carrying any assignment carries (`eventOwnerSetSql()`), the set
 * `eventAssignmentSql()` reads. For a covered Member following the Membership they are covered by
 * (#640), whichever plan of the set covers them.
 */
export function eventOfAssignmentInSql(alias: string, assignmentIdsSql: string): string {
  return `EXISTS (SELECT 1 FROM product_set_plan_snapshots eoa_j
                    JOIN product_sets eoa_p ON eoa_p.id = eoa_j.product_set_id
                    JOIN plan_snapshots eoa_s ON eoa_s.id = eoa_j.plan_snapshot_id
                   WHERE eoa_p.id = ${eventOwnerSetSql(alias, 'eoa_p1', 'eoa_p2')}
                     AND ${setCarriesAssignmentRowSql('eoa_j', 'eoa_p')}
                     AND eoa_s.anchor_plan_snapshot_id IN (${assignmentIdsSql}))`;
}

export function eventsOfAssignmentParams(gymId: string, userMembershipId: number): [string, string, number] {
  return [gymId, gymId, userMembershipId];
}
