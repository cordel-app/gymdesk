/**
 * #4896 — the payment method staff chose for one scheduled Billing Event.
 *
 * `billing_events.payment_method` holds the option (`automated`, `members_app`, `cash` or `card`,
 * the vocabulary of `api/src/domain/memberDefaultPaymentMethod.ts`). NULL means nothing was chosen
 * for the event, which then follows its payer's Default Payment Method, as every existing event
 * does: no backfill. No CHECK (`ALTER TABLE billing_events ADD CONSTRAINT` rebuilds the ledger with
 * ALGORITHM=COPY), as for `members.default_payment_method` (migration 497): the route
 * validates the value, and a Product Set edit only copies one it already accepted.
 */
exports.up = async (knex) => {
  if (await knex.schema.hasColumn('billing_events', 'payment_method')) return;
  await knex.raw('ALTER TABLE billing_events ADD COLUMN payment_method VARCHAR(50) NULL, ALGORITHM=INSTANT');
};

exports.down = async (knex) => {
  if (!(await knex.schema.hasColumn('billing_events', 'payment_method'))) return;
  await knex.raw('ALTER TABLE billing_events DROP COLUMN payment_method');
};
