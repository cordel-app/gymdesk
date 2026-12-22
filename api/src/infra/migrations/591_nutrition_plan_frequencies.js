/**
 * #4699 — weekly frequencies of a Nutrition Plan.
 *
 * 1. `restrictions_frequency` on the template and on the assigned plan: the one frequency all of
 *    the plan's Dietary Restrictions share. A restriction never had a frequency of its own and
 *    was always counted every day, so every existing plan gets `daily` (the DEFAULT). The rows'
 *    `applies_all_days` flag is not a frequency (it names no number of days) and is left alone.
 * 2. `frequency` of a goal takes one of seven values. `weekly` becomes `1_per_week`; `daily`
 *    stays; any other text, which no screen could write, becomes `daily`, the column's DEFAULT.
 *
 * Safe to run again after a partial failure: MySQL commits each ALTER on its own.
 * `down` refuses while a plan's restrictions have a frequency that dropping the column would lose.
 */
const FREQUENCIES = ['daily', '6_per_week', '5_per_week', '4_per_week', '3_per_week', '2_per_week', '1_per_week'];
const IN_LIST = FREQUENCIES.map((f) => `'${f}'`).join(', ');

const PLAN_TABLES = [
  ['nutrition_plan_templates', 'chk_npt_restrictions_frequency'],
  ['member_nutrition_plans', 'chk_mnp_restrictions_frequency'],
];
const GOAL_TABLES = [
  ['nutrition_plan_template_goals', 'chk_nptg_frequency'],
  ['member_nutrition_plan_goals', 'chk_mnpg_frequency'],
];

const hasCheck = async (knex, table, name) => {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ? AND CONSTRAINT_TYPE = 'CHECK'`,
    [table, name]);
  return rows.length > 0;
};

exports.up = async (knex) => {
  for (const [table, check] of PLAN_TABLES) {
    if (await knex.schema.hasColumn(table, 'restrictions_frequency')) continue;
    await knex.raw(`ALTER TABLE ${table}
      ADD COLUMN restrictions_frequency VARCHAR(20) NOT NULL DEFAULT 'daily',
      ADD CONSTRAINT ${check} CHECK (restrictions_frequency IN (${IN_LIST}))`);
  }
  for (const [table, check] of GOAL_TABLES) {
    await knex.raw(`UPDATE ${table}
        SET frequency = CASE WHEN LOWER(TRIM(frequency)) = 'weekly' THEN '1_per_week' ELSE 'daily' END
      WHERE BINARY frequency NOT IN (${IN_LIST})`);
    if (!(await hasCheck(knex, table, check))) {
      await knex.raw(`ALTER TABLE ${table} ADD CONSTRAINT ${check} CHECK (frequency IN (${IN_LIST}))`);
    }
  }
};

exports.down = async (knex) => {
  for (const [table] of PLAN_TABLES) {
    if (!(await knex.schema.hasColumn(table, 'restrictions_frequency'))) continue;
    const [rows] = await knex.raw(`SELECT COUNT(*) AS n FROM ${table} WHERE restrictions_frequency <> 'daily'`);
    if (Number(rows[0].n) > 0) {
      throw new Error(`Cannot roll back ${table}: ${rows[0].n} plans have a dietary restrictions frequency that would be lost`);
    }
  }
  for (const [table, check] of GOAL_TABLES) {
    if (await hasCheck(knex, table, check)) await knex.raw(`ALTER TABLE ${table} DROP CHECK ${check}`);
    // The other values fit the old free-text column as they are.
    await knex.raw(`UPDATE ${table} SET frequency = 'weekly' WHERE frequency = '1_per_week'`);
  }
  for (const [table, check] of PLAN_TABLES) {
    if (!(await knex.schema.hasColumn(table, 'restrictions_frequency'))) continue;
    await knex.raw(`ALTER TABLE ${table} DROP CHECK ${check}, DROP COLUMN restrictions_frequency`);
  }
};
