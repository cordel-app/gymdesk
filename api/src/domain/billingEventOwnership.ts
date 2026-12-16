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
 * The link lives on whichever Product Set currently projects the assignment, so
 * the scalar takes the owner's latest linked Product Set; a Billing Event of
 * a superseded version is still that contract's.
 *
 * #2125 M6b-38 — the link is read through the set's anchor
 * (`product_sets.plan_assignment_id`, M6b-36: the id of the assignment's first
 * plan snapshot), never through `product_sets.user_membership_id`, the column the
 * re-key drops. Both directions still speak the assignment id (`user_membership_id`) at
 * their edge (the scalar answers it, the predicate binds it), read off the anchor
 * snapshot's `anchor_plan_snapshot_id`, because every caller still names an
 * assignment by it.
 */
import { productSetCarriedAssignmentsSql, productSetCarryingAssignmentSql, productSetPrimaryAssignmentSql, setCarriesAssignmentRowSql } from './planAssignments';

/**
 * Scalar subquery: the assignment id (`anchor_plan_snapshot_id`) of the owner of `<alias>.product_set_id`, or NULL (a purchase, a verification with no set, a chain whose
 * versions are all plan-less). Usable in a SELECT list or a JOIN condition.
 */
export function eventAssignmentSql(alias = 'be'): string {
  return `(SELECT anc.anchor_plan_snapshot_id
             FROM product_sets p1
             JOIN product_sets p2
               ON p2.owner_member_id = p1.owner_member_id AND p2.gym_id = p1.gym_id
             JOIN plan_snapshots anc
               ON anc.id = ${productSetPrimaryAssignmentSql('p2')} AND anc.gym_id = p2.gym_id
            WHERE p1.id = ${alias}.product_set_id AND ${productSetPrimaryAssignmentSql('p2')} IS NOT NULL
            ORDER BY p2.id DESC
            LIMIT 1)`;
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
 * latest Product Set carrying any assignment carries — the same set `eventAssignmentSql()` reads, but
 * on all of its plans rather than one. For a covered Member following the Membership they are covered by
 * (#640), whichever plan of the set covers them.
 */
export function eventOfAssignmentInSql(alias: string, assignmentIdsSql: string): string {
  return `EXISTS (SELECT 1 FROM product_set_plan_snapshots eoa_j
                    JOIN product_sets eoa_p ON eoa_p.id = eoa_j.product_set_id
                    JOIN plan_snapshots eoa_s ON eoa_s.id = eoa_j.plan_snapshot_id
                   WHERE eoa_p.id = (SELECT eoa_p2.id FROM product_sets eoa_p1
                                       JOIN product_sets eoa_p2
                                         ON eoa_p2.owner_member_id = eoa_p1.owner_member_id AND eoa_p2.gym_id = eoa_p1.gym_id
                                      WHERE eoa_p1.id = ${alias}.product_set_id
                                        AND EXISTS ${productSetCarriedAssignmentsSql('eoa_p2')}
                                      ORDER BY eoa_p2.id DESC LIMIT 1)
                     AND ${setCarriesAssignmentRowSql('eoa_j', 'eoa_p')}
                     AND eoa_s.anchor_plan_snapshot_id IN (${assignmentIdsSql}))`;
}

export function eventsOfAssignmentParams(gymId: string, userMembershipId: number): [string, string, number] {
  return [gymId, gymId, userMembershipId];
}
