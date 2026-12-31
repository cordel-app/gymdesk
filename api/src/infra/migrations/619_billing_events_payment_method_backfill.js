/**
 * #4904 — give every Billing Event still `scheduled` the payment method it will be collected with.
 *
 * Since #4904 an event is written with its payer's Default Payment Method and the billing run reads
 * `billing_events.payment_method` only. The scheduled events written before hold NULL ("follow the
 * payer's default"), so each takes the default its payer has now, which is what the run would have
 * used. The payer is the recorded one, else the beneficiary's Family Owner, else the beneficiary
 * (`eventPayerSql()`). No stored preference is Automated (`resolveDefaultPaymentMethod()`).
 *
 * Left alone: an event that already holds a method (chosen by staff, #4896, or moved with a changed
 * default, #4897), every other status, and an event whose payer's stored default is not one of the
 * four methods: it stays NULL and is counted in the output, never given a guessed one.
 *
 * Idempotent: it only fills NULL. DML only, so it commits with its `knex_migrations` row. `down`
 * is a no-op: a filled value cannot be told apart from one a writer recorded.
 */
const METHODS = ['automated', 'members_app', 'cash', 'card'];

exports.up = async (knex) => {
  await knex.raw(`
    UPDATE billing_events be
      JOIN members payer ON payer.gym_id = be.gym_id
       AND payer.id = COALESCE(be.payer_member_id,
             (SELECT fo.member_id FROM family_members fm
                JOIN family_members fo ON fo.family_id = fm.family_id AND fo.is_owner = 1
               WHERE fm.member_id = be.member_id AND fm.gym_id = be.gym_id),
             be.member_id)
       SET be.payment_method = COALESCE(NULLIF(TRIM(payer.default_payment_method), ''), 'automated')
     WHERE be.status = 'scheduled'
       AND be.payment_method IS NULL
       AND COALESCE(NULLIF(TRIM(payer.default_payment_method), ''), 'automated') IN (${METHODS.map(() => '?').join(', ')})
  `, METHODS);
  const [[left]] = await knex.raw(
    "SELECT COUNT(*) AS n FROM billing_events WHERE status = 'scheduled' AND payment_method IS NULL");
  if (Number(left.n) > 0) {
    console.warn(`#4904: ${left.n} scheduled billing event(s) have no payer with a valid default payment method and were left without one`);
  }
};

exports.down = async () => {
  // Nothing to undo: a filled method cannot be told apart from a recorded one.
};
