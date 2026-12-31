/**
 * #4898 — an exercise log holds every metric an exercise can be configured to record, and a
 * repeated save of the same entry stores it once.
 *
 * `exercise_log_sets` had columns for weight, reps and RPE only (duration is the log's own
 * `exercise_logs.duration_seconds`). The other five Recorded Metrics get theirs; units are in the
 * names, pace being seconds per kilometre. NULL means the metric was not recorded, which is true
 * of every existing row. Ranges are validated by `api/src/domain/exerciseMetrics.ts`.
 *
 * `exercise_logs.entry_key` is the key the Members App generates once per entry, unique per
 * member (as `mass_communications.send_key` is per gym). NULL for older rows and staff readings.
 *
 * `down` refuses while a row holds one of the new metrics: dropping the columns would lose it.
 * It discards `entry_key`, which only tells a repeated save apart.
 */
const SETS = 'exercise_log_sets';
const LOGS = 'exercise_logs';
const COLUMNS = ['distance_meters', 'pace_seconds', 'speed_kmh', 'calories', 'rest_seconds'];

exports.up = async (knex) => {
  // One statement per table, so a failed run leaves neither half-changed.
  if (!(await knex.schema.hasColumn(SETS, COLUMNS[0]))) {
    await knex.raw(`ALTER TABLE ${SETS}
      ADD COLUMN distance_meters DECIMAL(8,2) NULL,
      ADD COLUMN pace_seconds SMALLINT UNSIGNED NULL,
      ADD COLUMN speed_kmh DECIMAL(5,2) NULL,
      ADD COLUMN calories SMALLINT UNSIGNED NULL,
      ADD COLUMN rest_seconds SMALLINT UNSIGNED NULL`);
  }
  if (!(await knex.schema.hasColumn(LOGS, 'entry_key'))) {
    await knex.raw(`ALTER TABLE ${LOGS}
      ADD COLUMN entry_key VARCHAR(64) NULL,
      ADD UNIQUE KEY exercise_logs_member_entry_key (member_id, entry_key)`);
  }
};

exports.down = async (knex) => {
  if (await knex.schema.hasColumn(SETS, COLUMNS[0])) {
    const [rows] = await knex.raw(
      `SELECT COUNT(*) AS n FROM ${SETS} WHERE ${COLUMNS.map((c) => `${c} IS NOT NULL`).join(' OR ')}`,
    );
    if (Number(rows[0].n) > 0) {
      throw new Error(`Cannot roll back ${SETS}: ${rows[0].n} rows hold a metric that would be lost`);
    }
    await knex.raw(`ALTER TABLE ${SETS} ${COLUMNS.map((c) => `DROP COLUMN ${c}`).join(', ')}`);
  }
  if (await knex.schema.hasColumn(LOGS, 'entry_key')) {
    // The member FK needs an index on member_id: keep a plain one if the unique key was serving it.
    const [fk] = await knex.raw(
      `SELECT COUNT(*) AS n FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'member_id'
          AND SEQ_IN_INDEX = 1 AND INDEX_NAME <> 'exercise_logs_member_entry_key'`, [LOGS],
    );
    const keep = Number(fk[0].n) === 0 ? 'ADD KEY exercise_logs_member_id_foreign (member_id), ' : '';
    await knex.raw(`ALTER TABLE ${LOGS} ${keep}DROP KEY exercise_logs_member_entry_key, DROP COLUMN entry_key`);
  }
};
