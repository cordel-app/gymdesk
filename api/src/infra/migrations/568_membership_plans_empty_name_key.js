/**
 * #4362 stage 3 — a Membership Plan's base (English) Name may be empty.
 *
 * Since the owner's Option A on #4397, a plan created with its Name only in
 * Spanish or Catalan keeps `membership_plans.name` as `''` (no language's text
 * is copied into another; readers resolve it through `domain/planDisplayName.ts`).
 * `membership_plans_gym_name_unique (gym_id, name)` (migration 004) made `''`
 * a name like any other, so a gym could hold only one such plan.
 *
 * The key now applies to a non-empty base name only, through a VIRTUAL
 * generated column that is NULL for an empty one (migration 183's device): two
 * plans of one gym still cannot share an English name, while any number may
 * have none. Like the old key it covers soft-deleted rows, so nothing about
 * named plans changes.
 *
 * The new key is added before the old one is dropped, so the `gym_id` foreign
 * key always has an index whose first column is `gym_id`. No row is changed.
 */

const TABLE = 'membership_plans';

async function hasIndex(knex, name) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1`,
    [TABLE, name],
  );
  return rows.length > 0;
}

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn(TABLE, 'name_unique_key'))) {
    const [cols] = await knex.raw(
      `SELECT CHARACTER_MAXIMUM_LENGTH AS len, CHARACTER_SET_NAME AS cs, COLLATION_NAME AS coll
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'name'`,
      [TABLE],
    );
    const len = Number(cols[0]?.len) || 255;
    // The key compares names exactly as `name` does (the old key's collation).
    const charset = cols[0]?.cs ? ` CHARACTER SET ${cols[0].cs} COLLATE ${cols[0].coll}` : '';
    await knex.raw(`
      ALTER TABLE ${TABLE}
        ADD COLUMN name_unique_key VARCHAR(${len})${charset} GENERATED ALWAYS AS (NULLIF(name, '')) VIRTUAL,
        ADD UNIQUE KEY membership_plans_gym_name_key_unique (gym_id, name_unique_key)
    `);
  }
  if (await hasIndex(knex, 'membership_plans_gym_name_unique')) {
    await knex.raw(`ALTER TABLE ${TABLE} DROP INDEX membership_plans_gym_name_unique`);
  }
};

// One-way: once two plans of a gym may both have an empty base name, the
// all-names key could not be put back without failing on them.
exports.down = async () => {};
