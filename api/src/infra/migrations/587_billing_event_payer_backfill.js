/**
 * #4669 — record the payer of the Billing Events written before every writer did.
 *
 * `billing_events.payer_member_id` (migration 345) is the Member who pays the event: the
 * Family Owner in force when it was written (`payerForNewEvent()`). Every writer records it
 * now, but rows written before #4645 stage 2 (and the Save & Pay initial events and card
 * verifications until #4669) hold NULL. The Billing Events list names the recorded payer and
 * nothing else, so this fills NULL **only where the payer is certain**, never overwriting a
 * recorded one, and leaves the rest NULL for staff to see as *Not recorded*:
 *
 *   1. An event with a completed payment: the payer that payment itself recorded
 *      (`COALESCE(pr.payer_member_id, pr.member_id)`, `recordedPayerSql()` over the request:
 *      NULL there meant "the request's own member paid", migration 345), latest payment first.
 *   2. An open obligation (`scheduled`, `pending`, `failed`, `overdue`, never cancelled) with
 *      no completed payment: the beneficiary's current Family Owner, else the beneficiary —
 *      `payerMemberSql()`, which is exactly whose card the nightly run, Retry and Pay now
 *      already charge for it (`eventPayerSql()`), so recording it changes no charge.
 *
 * Everything else — a cancelled, waived, expired or paid event with no completed payment of
 * its own — has no record of who paid it, and guessing from today's family would rewrite
 * history: it stays NULL. A payer is always a Member of the event's gym.
 *
 * DML only, so both UPDATEs and Knex's `knex_migrations` row commit in the one
 * per-migration transaction (knexfile.cjs keeps transactions on). `down` is a no-op: a
 * filled value cannot be told apart from one a writer recorded, and either is correct.
 */
exports.up = async (knex) => {
  // 1. Settled events: the payer their completed payment recorded.
  await knex.raw(`
    UPDATE billing_events be
       SET be.payer_member_id = (
             SELECT COALESCE(pr.payer_member_id, pr.member_id)
               FROM payment_requests pr
               JOIN members pm ON pm.id = COALESCE(pr.payer_member_id, pr.member_id) AND pm.gym_id = be.gym_id
              WHERE pr.billing_event_id = be.id AND pr.status = 'completed'
                AND COALESCE(pr.transaction_type, 'payment') <> 'refund'
              ORDER BY pr.created_at DESC, pr.id DESC
              LIMIT 1)
     WHERE be.payer_member_id IS NULL
       AND EXISTS (SELECT 1 FROM payment_requests pr
                     JOIN members pm ON pm.id = COALESCE(pr.payer_member_id, pr.member_id) AND pm.gym_id = be.gym_id
                    WHERE pr.billing_event_id = be.id AND pr.status = 'completed'
                      AND COALESCE(pr.transaction_type, 'payment') <> 'refund')
  `);

  // 2. Open obligations: whose card is charged for them today.
  await knex.raw(`
    UPDATE billing_events be
       SET be.payer_member_id = COALESCE(
             (SELECT fo.member_id FROM family_members fm
                JOIN family_members fo ON fo.family_id = fm.family_id AND fo.is_owner = 1
               WHERE fm.member_id = be.member_id AND fm.gym_id = be.gym_id),
             be.member_id)
     WHERE be.payer_member_id IS NULL
       AND be.member_id IS NOT NULL
       AND be.cancelled_at IS NULL
       AND be.status IN ('scheduled', 'pending', 'failed', 'overdue')
       AND EXISTS (SELECT 1 FROM members pm
                    WHERE pm.gym_id = be.gym_id
                      AND pm.id = COALESCE(
                            (SELECT fo.member_id FROM family_members fm
                               JOIN family_members fo ON fo.family_id = fm.family_id AND fo.is_owner = 1
                              WHERE fm.member_id = be.member_id AND fm.gym_id = be.gym_id),
                            be.member_id))
  `);
};

exports.down = async () => {
  // Nothing to undo: a filled payer cannot be told apart from a recorded one, and both are correct.
};
