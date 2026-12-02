/**
 * #3827: an Assigned Nutrition Plan's name carries no dates, and a Training Plan
 * assignment's dates are named like every other plan's.
 *
 * 1. `member_nutrition_plans.name` held a version's boundaries as a suffix
 *    (`Cut [2026-12-03 - Open End]`, `Cut [2026-10-01 - 2026-10-22]`), beside the
 *    `start_date` / `end_date` columns the activation already wrote with the same values.
 *    A recognized suffix is moved into the date columns and removed from the name: the
 *    start date always, a finite end date always, and `Open End` clears nothing a row
 *    already holds (an active version's `end_date` is NULL already; a version completed
 *    without being renamed holds the real end date its completion stamped, which the
 *    stale `Open End` must not erase). A name with no recognized suffix, and its dates,
 *    are left exactly as they are, so running this twice changes nothing.
 * 2. `member_training_plans.valid_from` / `valid_to` are renamed `start_date` / `end_date`.
 *    Its `name` is not rewritten, and `training_plans` is not touched.
 */
const NUTRITION = 'member_nutrition_plans';
const ASSIGNMENTS = 'member_training_plans';

// `<base> [YYYY-MM-DD - YYYY-MM-DD|Open End]` at the very end of the name, the shape
// versionedNutritionPlanName() wrote. Parsed here rather than CAST in SQL, so a suffix
// naming an impossible date is skipped instead of failing the deploy under strict mode.
const SUFFIX_RE = /^(.*\S)\s*\[(\d{4}-\d{2}-\d{2}) - (\d{4}-\d{2}-\d{2}|Open End)\]\s*$/;

function isRealDate(value) {
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

exports.up = async (knex) => {
  const [rows] = await knex.raw(
    `SELECT id, name FROM ${NUTRITION} WHERE name LIKE ?`, ['%]'],
  );
  for (const row of rows) {
    const m = SUFFIX_RE.exec(row.name ?? '');
    if (!m) continue;
    const [, base, start, end] = m;
    if (!isRealDate(start) || (end !== 'Open End' && !isRealDate(end))) continue;
    if (end === 'Open End') {
      await knex.raw(`UPDATE ${NUTRITION} SET name = ?, start_date = ? WHERE id = ?`, [base, start, row.id]);
    } else {
      await knex.raw(`UPDATE ${NUTRITION} SET name = ?, start_date = ?, end_date = ? WHERE id = ?`, [base, start, end, row.id]);
    }
  }

  if (await knex.schema.hasColumn(ASSIGNMENTS, 'valid_from')) {
    await knex.raw(`ALTER TABLE ${ASSIGNMENTS} RENAME COLUMN valid_from TO start_date`);
  }
  if (await knex.schema.hasColumn(ASSIGNMENTS, 'valid_to')) {
    await knex.raw(`ALTER TABLE ${ASSIGNMENTS} RENAME COLUMN valid_to TO end_date`);
  }
};

exports.down = async (knex) => {
  // The column rename is reversible; the names moved into the date columns are not
  // put back (the dates are still there, and the suffix was a copy of them).
  if (await knex.schema.hasColumn(ASSIGNMENTS, 'start_date')) {
    await knex.raw(`ALTER TABLE ${ASSIGNMENTS} RENAME COLUMN start_date TO valid_from`);
  }
  if (await knex.schema.hasColumn(ASSIGNMENTS, 'end_date')) {
    await knex.raw(`ALTER TABLE ${ASSIGNMENTS} RENAME COLUMN end_date TO valid_to`);
  }
};
