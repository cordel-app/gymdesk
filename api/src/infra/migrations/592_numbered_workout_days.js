/**
 * #4719 — numbered workout days (Day 1 … Day 7) beside the weekdays.
 *
 * 1. `numbered_day` on the two tables that schedule a workout: templates (System rows
 *    included) and Assigned Training Plans. It is its own column, never a value of
 *    `scheduled_weekday`, whose meaning does not change (0=Monday … 6=Sunday, NULL = every
 *    day). A workout has one or the other: `*_day_kind_check`. Every existing row keeps
 *    NULL, so no stored plan changes.
 * 2. `member_workout_selections`: the numbered workout a member chose for a date, one per
 *    plan and date. Rows are hard-deleted when the member changes an unstarted choice, so
 *    there is no soft-delete column.
 *
 * Each step is checked first: MySQL commits every ALTER on its own, so a run that failed
 * half way can be repeated. `down` refuses while a numbered workout exists, because
 * dropping the column would turn it into one listed every day.
 */
const TABLES = [
  ['training_plan_template_workouts', 'tptw'],
  ['workouts', 'workouts'],
];

exports.up = async (knex) => {
  for (const [table, prefix] of TABLES) {
    if (await knex.schema.hasColumn(table, 'numbered_day')) continue;
    await knex.raw(`ALTER TABLE ${table}
      ADD COLUMN numbered_day TINYINT UNSIGNED NULL AFTER scheduled_weekday,
      ADD CONSTRAINT ${prefix}_numbered_day_check CHECK (numbered_day IS NULL OR numbered_day BETWEEN 1 AND 7),
      ADD CONSTRAINT ${prefix}_day_kind_check CHECK (numbered_day IS NULL OR scheduled_weekday IS NULL)`);
  }
  // One statement: Knex's createTable adds each FK and key in its own ALTER, so a retry could skip them.
  await knex.raw(`CREATE TABLE IF NOT EXISTS member_workout_selections (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    gym_id CHAR(36) NOT NULL,
    member_id INT UNSIGNED NOT NULL,
    training_plan_id INT UNSIGNED NOT NULL,
    workout_id INT UNSIGNED NOT NULL,
    selected_date DATE NOT NULL,
    created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
    UNIQUE KEY mws_plan_date_unique (training_plan_id, selected_date),
    KEY mws_member_date_index (gym_id, member_id, selected_date),
    CONSTRAINT mws_gym_fk FOREIGN KEY (gym_id) REFERENCES gyms(id) ON DELETE CASCADE,
    CONSTRAINT mws_member_fk FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE,
    CONSTRAINT mws_plan_fk FOREIGN KEY (training_plan_id) REFERENCES training_plans(id) ON DELETE CASCADE,
    CONSTRAINT mws_workout_fk FOREIGN KEY (workout_id) REFERENCES workouts(id) ON DELETE CASCADE
  )`);
};

exports.down = async (knex) => {
  for (const [table] of TABLES) {
    if (!(await knex.schema.hasColumn(table, 'numbered_day'))) continue;
    const [rows] = await knex.raw(`SELECT COUNT(*) AS n FROM ${table} WHERE numbered_day IS NOT NULL`);
    if (Number(rows[0].n) > 0) {
      throw new Error(`Cannot roll back ${table}: ${rows[0].n} workouts are on a numbered day that would be lost`);
    }
  }
  await knex.schema.dropTableIfExists('member_workout_selections');
  for (const [table, prefix] of TABLES) {
    if (!(await knex.schema.hasColumn(table, 'numbered_day'))) continue;
    await knex.raw(`ALTER TABLE ${table}
      DROP CHECK ${prefix}_day_kind_check, DROP CHECK ${prefix}_numbered_day_check, DROP COLUMN numbered_day`);
  }
};
