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
// versionedNutritionPlanName() wrote.
const SUFFIX_RE = '^(.*\\S)[[:space:]]*\\[([0-9]{4}-[0-9]{2}-[0-9]{2}) - ([0-9]{4}-[0-9]{2}-[0-9]{2}|Open End)\\][[:space:]]*$';

exports.up = async (knex) => {
  await knex.raw(
    `UPDATE ${NUTRITION}
        SET start_date = CAST(REGEXP_REPLACE(name, ?, '$2') AS DATE),
            end_date   = IF(REGEXP_REPLACE(name, ?, '$3') = 'Open End', end_date,
                            CAST(REGEXP_REPLACE(name, ?, '$3') AS DATE)),
            name       = REGEXP_REPLACE(name, ?, '$1')
      WHERE name REGEXP ?`,
    [SUFFIX_RE, SUFFIX_RE, SUFFIX_RE, SUFFIX_RE, SUFFIX_RE],
  );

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
