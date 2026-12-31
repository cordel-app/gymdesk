/**
 * #4906 — keep the automatic retries stopped on events the previous rule had already given up on.
 *
 * Until #4906 the billing run stopped after two failed days and paused the plan. The new schedule
 * makes six retries, counted from the attempt rows, so without a mark every such event would start
 * being charged again on the first run after the deploy, however old it is. The backfill stamps
 * `auto_retry_stopped_at` on them (`failed_billing`, not cancelled, provider attempts on two or more
 * distinct UTC days: the previous rule exactly), and the run never retries a stamped event. Staff
 * collect it with Retry, Pay now or a manual payment, as before.
 *
 * No writer sets the column afterwards: under the new schedule, exhaustion is read off the attempts.
 * Idempotent: the backfill only fills NULL, and runs only when the column is added here, so a re-run
 * cannot stamp an event that is following the new schedule.
 */
exports.up = async (knex) => {
  if (await knex.schema.hasColumn('billing_events', 'auto_retry_stopped_at')) return;
  await knex.raw('ALTER TABLE billing_events ADD COLUMN auto_retry_stopped_at DATETIME NULL, ALGORITHM=INSTANT');
  await knex.raw(`
    UPDATE billing_events be
      JOIN (SELECT billing_event_id
              FROM payment_requests
             WHERE billing_event_id IS NOT NULL AND method = 'provider'
             GROUP BY billing_event_id
            HAVING COUNT(DISTINCT DATE(created_at)) >= 2) tried ON tried.billing_event_id = be.id
       SET be.auto_retry_stopped_at = UTC_TIMESTAMP()
     WHERE be.event_type = 'failed_billing'
       AND be.cancelled_at IS NULL
       AND be.auto_retry_stopped_at IS NULL
  `);
};

exports.down = async (knex) => {
  if (!(await knex.schema.hasColumn('billing_events', 'auto_retry_stopped_at'))) return;
  await knex.raw('ALTER TABLE billing_events DROP COLUMN auto_retry_stopped_at');
};
