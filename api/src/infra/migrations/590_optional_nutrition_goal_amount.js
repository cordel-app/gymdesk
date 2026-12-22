/**
 * #4698 — a Nutrition Plan goal's Quantity and Unit are optional: *Fasting* has neither.
 *
 * `quantity` and `unit` become nullable on both goal tables; NULL means "not given". No stored
 * value changes and no DEFAULT is added besides NULL.
 *
 * `down` refuses while a goal without one of them exists: the columns could only become
 * NOT NULL again by inventing an amount.
 */
const TABLES = ['nutrition_plan_template_goals', 'member_nutrition_plan_goals'];

const setNullability = async (knex, nullability) => {
  for (const table of TABLES) {
    await knex.raw(
      `ALTER TABLE ${table}
         MODIFY COLUMN quantity DECIMAL(8,2) ${nullability},
         MODIFY COLUMN unit VARCHAR(50) ${nullability}`);
  }
};

exports.up = (knex) => setNullability(knex, 'NULL');

exports.down = async (knex) => {
  // Both tables are checked before either is altered: MySQL commits each ALTER on its own.
  for (const table of TABLES) {
    const [rows] = await knex.raw(`SELECT COUNT(*) AS n FROM ${table} WHERE quantity IS NULL OR unit IS NULL`);
    if (Number(rows[0].n) > 0) {
      throw new Error(`Cannot roll back ${table}: ${rows[0].n} goals have no quantity or no unit`);
    }
  }
  await setNullability(knex, 'NOT NULL');
};
