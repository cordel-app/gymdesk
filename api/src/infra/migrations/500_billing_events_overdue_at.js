/**
 * #3566 — a due Billing Event the billing run does not collect is marked Overdue.
 *
 * `billing_events.overdue_at` (DATETIME, nullable) records when the billing run found
 * a due event (scheduled, failed or already overdue) whose payer's Default Payment
 * Method is not Automated (#3497) and therefore attempted nothing. It is written only
 * by `executeDueScheduledEvents()` and cleared there when the run attempts a charge.
 * The status *Overdue* is derived from it on read (`ledgerEventStatus()`), never stored
 * as an `event_type` (no CHECK change): the event stays the obligation it was, with no
 * `payment_requests` row, so both payment status fields stay NULL.
 *
 * No backfill. A nullable column appended last; MySQL 8 normally adds it with ALGORITHM=INSTANT.
 */
exports.up = async (knex) => {
  if (await knex.schema.hasColumn('billing_events', 'overdue_at')) return;
  await knex.raw('ALTER TABLE billing_events ADD COLUMN overdue_at DATETIME NULL');
};

exports.down = async (knex) => {
  if (!(await knex.schema.hasColumn('billing_events', 'overdue_at'))) return;
  await knex.raw('ALTER TABLE billing_events DROP COLUMN overdue_at');
};
