/**
 * #3597 — the billing run stores how many considered events it left unchanged.
 *
 * `billing_run_log.skipped` (INT, nullable) is written by `POST /billing/run` from
 * `executeDueScheduledEvents()`' own count. The Job Runs page derives Updated Items as
 * `processed - skipped` (`jobRunMetrics()`), so a due Scheduled event marked Overdue or
 * Failed counts as updated rather than skipped. NULL on every row written before this
 * migration, which keeps the old derivation (succeeded + waived) for them.
 *
 * No backfill. A nullable column appended last; MySQL 8 normally adds it with ALGORITHM=INSTANT.
 */
exports.up = async (knex) => {
  if (await knex.schema.hasColumn('billing_run_log', 'skipped')) return;
  await knex.raw('ALTER TABLE billing_run_log ADD COLUMN skipped INT NULL');
};

exports.down = async (knex) => {
  if (!(await knex.schema.hasColumn('billing_run_log', 'skipped'))) return;
  await knex.raw('ALTER TABLE billing_run_log DROP COLUMN skipped');
};
