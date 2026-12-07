/**
 * #3992 — an imported Product may be deleted, and importing its template again
 * creates a new copy.
 *
 * Two UNIQUE keys made a gym's Product per template, and per `is_product`
 * charge type, unique for ever: `products_gym_base_product_unique (gym_id,
 * base_product_id)` (#1851, migration 299) and `products_gym_id_charge_type_unique
 * (gym_id, charge_type_id)` (migration 214's name for the `gym_charges` key). A
 * soft-deleted copy kept holding its slot, so a template whose copy was deleted
 * could never be imported again — which is exactly what #3992 asks for (§4: a
 * fresh, independent copy, never the deleted one restored).
 *
 * Both keys now apply to **live** rows only, through VIRTUAL generated columns
 * that are NULL once `deleted_at` is set (migration 183's device): a gym still
 * holds at most one live Product per template and per charge type, which is
 * what `INSERT IGNORE` in `insertProductFromTemplate()` relies on to make a
 * repeated or concurrent import a no-op, while any number of deleted copies may
 * sit beside the live one with their history intact.
 *
 * The new keys are added before the old ones are dropped, so the `gym_id`
 * foreign key always has an index whose first column is `gym_id`. The
 * `charge_type_id` and `base_product_id` foreign keys have indexes of their own
 * (neither column was the first of the old keys). No row is changed.
 */

const TABLE = 'products';

async function hasIndex(knex, name) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1`,
    [TABLE, name],
  );
  return rows.length > 0;
}

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn(TABLE, 'live_charge_type_id'))) {
    await knex.raw(`
      ALTER TABLE ${TABLE}
        ADD COLUMN live_charge_type_id INT UNSIGNED GENERATED ALWAYS AS (
          IF(deleted_at IS NULL, charge_type_id, NULL)
        ) VIRTUAL,
        ADD COLUMN live_base_product_id INT UNSIGNED GENERATED ALWAYS AS (
          IF(deleted_at IS NULL, base_product_id, NULL)
        ) VIRTUAL,
        ADD UNIQUE KEY products_gym_live_charge_type_unique (gym_id, live_charge_type_id),
        ADD UNIQUE KEY products_gym_live_base_product_unique (gym_id, live_base_product_id)
    `);
  }
  if (await hasIndex(knex, 'products_gym_id_charge_type_unique')) {
    await knex.raw(`ALTER TABLE ${TABLE} DROP INDEX products_gym_id_charge_type_unique`);
  }
  if (await hasIndex(knex, 'products_gym_base_product_unique')) {
    await knex.raw(`ALTER TABLE ${TABLE} DROP INDEX products_gym_base_product_unique`);
  }
};

// One-way: once a deleted copy may sit beside a live one, the all-rows keys
// could not be put back without failing on those duplicates.
exports.down = async () => {};
