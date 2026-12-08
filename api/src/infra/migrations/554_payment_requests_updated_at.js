/**
 * #4123 — a Payment Transaction's **Last Updated** is `payment_requests.updated_at`.
 *
 * It is the last time the transaction's persisted data was created or
 * changed, by anyone or anything (staff, the member, the nightly run, a
 * webhook, a provider read-back), so it is the database's own clock:
 * `DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`, the shape
 * `calendar_events.updated_at` (migration 082) and
 * `calendar_event_bookings.updated_at` (migration 132) already have. Every
 * pooled connection runs on UTC (#3952), so the value is a UTC instant.
 *
 * It is deliberately not `modified_at` / `modified_by` (#1182): those name who
 * made a business change and are written only by the business writers, while
 * a technical write (a page token consumed, a Billing Event link) moves no
 * modifier but does change the transaction's data. The one write that changes
 * nothing yet must still advance it — a successful provider read-back whose
 * answer repeats what is stored — is `touchProcessedProviderResponse()`
 * (`api/payment-transaction-updated-at.ts`), which sets it explicitly.
 *
 * Backfill: the latest known change of each existing row, its `modified_at`
 * when it has one, else its `created_at` (setting the column explicitly
 * suppresses ON UPDATE). Nothing else is rewritten.
 */
exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('payment_requests', 'updated_at'))) {
    await knex.raw(
      `ALTER TABLE payment_requests
         ADD COLUMN updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP`);
  }
  // Outside the guard, so a run that added the column and failed before the
  // backfill is repaired by the next run (knex records the migration only once
  // it succeeds, so this never runs again after that).
  await knex.raw(
    `UPDATE payment_requests
        SET updated_at = COALESCE(GREATEST(modified_at, created_at), modified_at, created_at, updated_at)`);
};

exports.down = async (knex) => {
  if (!(await knex.schema.hasColumn('payment_requests', 'updated_at'))) return;
  await knex.raw('ALTER TABLE payment_requests DROP COLUMN updated_at');
};
