/**
 * #4521: the Recurring Bookings run log counts booking occurrences and records
 * the HTTP status of every scheduled execution.
 *
 *   updated        INT UNSIGNED NULL — existing bookings the run changed (Pre-booked
 *                  sessions confirmed or released by `settlePrebookings()`). NULL on
 *                  every row written before this migration, which is what tells a
 *                  run that counted booking occurrences (`processed = created +
 *                  updated + skipped + failed`) from an older one whose `processed`
 *                  counted Members.
 *   http_status    SMALLINT UNSIGNED NULL — the status `POST /recurring-bookings/run`
 *                  answered with. NULL on older rows and while a run is in progress.
 *   skipped_reason VARCHAR(40) NULL — why a `skipped` row did no work.
 *
 * `status` gains `skipped`: a scheduled call refused because the feature is off,
 * today's run already completed or another run is in progress is now a row too.
 * The run guard reads only `completed` and `in_progress` rows, so a `skipped` row
 * never blocks or unblocks a run. The CHECK is widened on this table only;
 * `billing_run_log` keeps its three statuses. `skipped_reason` is bounded by
 * `chk_recurring_booking_run_log_skipped_reason` (`SkippedRunReason` in
 * `api/src/infra/run-log.ts`). Re-entrant. `down()` deletes the `skipped` rows so the
 * narrowed CHECK validates: lossy by design.
 */
const TABLE = 'recurring_booking_run_log';
const CHECK = 'chk_recurring_booking_run_log_status';
const REASON_CHECK = 'chk_recurring_booking_run_log_skipped_reason';

const hasConstraint = async (knex, name) => {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ? LIMIT 1`, [TABLE, name]);
  return rows.length > 0;
};

const hasColumn = async (knex, column) => {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1`, [TABLE, column]);
  return rows.length > 0;
};

const checkClause = async (knex) => {
  const [rows] = await knex.raw(
    `SELECT cc.CHECK_CLAUSE AS clause
       FROM information_schema.CHECK_CONSTRAINTS cc
       JOIN information_schema.TABLE_CONSTRAINTS tc
         ON tc.CONSTRAINT_SCHEMA = cc.CONSTRAINT_SCHEMA AND tc.CONSTRAINT_NAME = cc.CONSTRAINT_NAME
      WHERE tc.CONSTRAINT_SCHEMA = DATABASE() AND tc.TABLE_NAME = ? AND tc.CONSTRAINT_NAME = ? LIMIT 1`,
    [TABLE, CHECK]);
  return rows.length > 0 ? String(rows[0].clause) : null;
};

const COLUMNS = [
  ['updated', 'INT UNSIGNED NULL'],
  ['http_status', 'SMALLINT UNSIGNED NULL'],
  ['skipped_reason', 'VARCHAR(40) NULL'],
];

exports.up = async (knex) => {
  for (const [column, type] of COLUMNS) {
    if (!(await hasColumn(knex, column))) {
      await knex.raw(`ALTER TABLE ${TABLE} ADD COLUMN ${column} ${type}`);
    }
  }
  const clause = await checkClause(knex);
  if (clause === null || !clause.includes('skipped')) {
    if (clause !== null) await knex.raw(`ALTER TABLE ${TABLE} DROP CHECK ${CHECK}`);
    await knex.raw(
      `ALTER TABLE ${TABLE} ADD CONSTRAINT ${CHECK} CHECK (status IN ('in_progress','completed','failed','skipped'))`,
    );
  }
  if (!(await hasConstraint(knex, REASON_CHECK))) {
    await knex.raw(
      `ALTER TABLE ${TABLE} ADD CONSTRAINT ${REASON_CHECK} CHECK (skipped_reason IS NULL OR skipped_reason IN ('feature_disabled','already_completed_today','in_progress'))`,
    );
  }
};

exports.down = async (knex) => {
  if (await hasConstraint(knex, REASON_CHECK)) await knex.raw(`ALTER TABLE ${TABLE} DROP CHECK ${REASON_CHECK}`);
  await knex.raw(`DELETE FROM ${TABLE} WHERE status = 'skipped'`);
  const clause = await checkClause(knex);
  if (clause === null || clause.includes('skipped')) {
    if (clause !== null) await knex.raw(`ALTER TABLE ${TABLE} DROP CHECK ${CHECK}`);
    await knex.raw(
      `ALTER TABLE ${TABLE} ADD CONSTRAINT ${CHECK} CHECK (status IN ('in_progress','completed','failed'))`,
    );
  }
  for (const [column] of [...COLUMNS].reverse()) {
    if (await hasColumn(knex, column)) await knex.raw(`ALTER TABLE ${TABLE} DROP COLUMN ${column}`);
  }
};
