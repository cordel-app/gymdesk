/**
 * #4662 — Workouts' `scheduled_weekday` becomes Monday-first: 0=Monday … 6=Sunday,
 * the numbering Nutrition days already use (#4661). Until now it was Sunday-first
 * (0=Sunday … 6=Saturday).
 *
 * The two columns that store it are converted in place so every workout keeps the
 * day it was scheduled on: new = (old + 6) % 7, so Sunday 0 → 6 and Monday 1 → 0.
 * NULL ("listed every day", #1709) is the column's only special value and stays NULL.
 * Soft-deleted rows are converted too, so a restored workout keeps its day.
 *
 *   - training_plan_template_workouts.scheduled_weekday (templates, System rows included)
 *   - workouts.scheduled_weekday (Assigned Training Plans, drafts and history included)
 *
 * The range does not change (0..6), so the CHECK keeps its rule; it is renamed so the
 * renamed constraint marks a converted table. A re-run after a partial failure finds the
 * new name and leaves that table alone, so no row is shifted twice. Nutrition's weekday
 * columns are not touched.
 */
const TABLES = [
  { table: 'training_plan_template_workouts', oldCheck: 'tptw_weekday_check', newCheck: 'tptw_weekday_monday_first_check' },
  { table: 'workouts', oldCheck: 'workouts_weekday_check', newCheck: 'workouts_weekday_monday_first_check' },
];

const hasCheck = (knex, table, name) =>
  knex.raw(
    `SELECT COUNT(*) AS cnt FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?`,
    [table, name],
  ).then(([rows]) => Number(rows[0].cnt) > 0);

async function swapCheck(knex, table, from, to) {
  const drop = (await hasCheck(knex, table, from)) ? `DROP CHECK ${from}, ` : '';
  await knex.raw(
    `ALTER TABLE ${table} ${drop}ADD CONSTRAINT ${to} ` +
    'CHECK (scheduled_weekday IS NULL OR scheduled_weekday BETWEEN 0 AND 6)',
  );
}

exports.up = async (knex) => {
  for (const { table, oldCheck, newCheck } of TABLES) {
    if (await hasCheck(knex, table, newCheck)) continue;
    await knex.raw(
      `UPDATE ${table} SET scheduled_weekday = (scheduled_weekday + 6) % 7 WHERE scheduled_weekday IS NOT NULL`,
    );
    await swapCheck(knex, table, oldCheck, newCheck);
  }
};

exports.down = async (knex) => {
  for (const { table, oldCheck, newCheck } of TABLES) {
    if (!(await hasCheck(knex, table, newCheck))) continue;
    await knex.raw(
      `UPDATE ${table} SET scheduled_weekday = (scheduled_weekday + 1) % 7 WHERE scheduled_weekday IS NOT NULL`,
    );
    await swapCheck(knex, table, newCheck, oldCheck);
  }
};
