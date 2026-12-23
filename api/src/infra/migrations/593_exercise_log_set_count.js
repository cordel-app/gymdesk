/**
 * #4720 — one Register is one record: `exercise_log_sets.set_count` is how many identical
 * sets the row stands for (3 = three sets of its weight × reps).
 *
 * Every existing row was written as a single set, so the default of 1 is its exact meaning
 * and no row is rewritten. The bounds are `SET_COUNT_MAX` in `domain/exerciseSetCount.ts`.
 *
 * `down` refuses while a grouped row exists: dropping the column would turn its sets into one.
 */
const TABLE = 'exercise_log_sets';

exports.up = async (knex) => {
  if (await knex.schema.hasColumn(TABLE, 'set_count')) return;
  // One statement, so a failed run leaves neither the column nor the CHECK behind.
  await knex.raw(`ALTER TABLE ${TABLE}
    ADD COLUMN set_count TINYINT UNSIGNED NOT NULL DEFAULT 1 AFTER set_number,
    ADD CONSTRAINT els_set_count_check CHECK (set_count BETWEEN 1 AND 99)`);
};

exports.down = async (knex) => {
  if (!(await knex.schema.hasColumn(TABLE, 'set_count'))) return;
  const [rows] = await knex.raw(`SELECT COUNT(*) AS n FROM ${TABLE} WHERE set_count > 1`);
  if (Number(rows[0].n) > 0) {
    throw new Error(`Cannot roll back ${TABLE}: ${rows[0].n} rows hold more than one set and would lose them`);
  }
  await knex.raw(`ALTER TABLE ${TABLE} DROP CHECK els_set_count_check, DROP COLUMN set_count`);
};
