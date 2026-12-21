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
 * The range does not change (0..6), so the existing CHECKs (tptw_weekday_check,
 * workouts_weekday_check) stay as they are. The conversion is not idempotent (a second
 * run would shift every row again), so this migration deliberately holds **no DDL**:
 * a DDL statement would commit implicitly in MySQL and split it. With DML only, both
 * UPDATEs and Knex's own `knex_migrations` row commit in the one per-migration
 * transaction (knexfile.cjs keeps transactions on), so the conversion is applied
 * exactly once or not at all. Do not add a schema change here. Nutrition's weekday
 * columns are not touched.
 */
const TABLES = ['training_plan_template_workouts', 'workouts'];

exports.up = async (knex) => {
  for (const table of TABLES) {
    await knex.raw(
      `UPDATE ${table} SET scheduled_weekday = (scheduled_weekday + 6) % 7 WHERE scheduled_weekday IS NOT NULL`,
    );
  }
};

exports.down = async (knex) => {
  for (const table of TABLES) {
    await knex.raw(
      `UPDATE ${table} SET scheduled_weekday = (scheduled_weekday + 1) % 7 WHERE scheduled_weekday IS NOT NULL`,
    );
  }
};
