/**
 * #4522 — the Billing Run persists the standard job counters in its run log.
 *
 * `billing_run_log` already stores `processed`, `failed` and `skipped` (migrations 193, 501);
 * this adds the three outcomes it lacked — `created`, `updated` and `deleted` — written by
 * `POST /billing/run` from `billingRunMetrics()` so that, for every row written from now on,
 * `processed = created + updated + skipped + failed + deleted` over the day's candidate set.
 * `created` and `deleted` are always 0 (the run never creates nor deletes a Billing Event);
 * they are stored so the row carries every standard counter, as the issue asks.
 *
 * Nullable, no backfill: NULL on every row written before this migration, for which the Job
 * Runs page derives the outcomes from the counters those rows have (`billingRunLogMetrics()`).
 * Nullable columns appended last; MySQL 8 normally adds them with ALGORITHM=INSTANT.
 * Re-entrant.
 */
const TABLE = 'billing_run_log';
const COLUMNS = ['created', 'updated', 'deleted'];

exports.up = async (knex) => {
  for (const column of COLUMNS) {
    if (!(await knex.schema.hasColumn(TABLE, column))) {
      await knex.raw(`ALTER TABLE ${TABLE} ADD COLUMN ${column} INT NULL`);
    }
  }
};

exports.down = async (knex) => {
  for (const column of [...COLUMNS].reverse()) {
    if (await knex.schema.hasColumn(TABLE, column)) {
      await knex.raw(`ALTER TABLE ${TABLE} DROP COLUMN ${column}`);
    }
  }
};
