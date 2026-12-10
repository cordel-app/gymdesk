/**
 * #4206 stage 5 — Merchandise a Promotion applied to a Membership Plan grants.
 *
 * A Plan Promotion's granted Products are the `plan_promotion_oneoff_product_snapshots` rows of
 * its application. A granted Merchandise Product the plan carries no line for is an item the
 * member receives only because of the Promotion, so it gets its own delivery instance in
 * `plan_merchandise_grants` (one grant that a plan line of the same Product already tracks is the
 * plan's, stage 3). Two columns say where a grant came from:
 *
 * 1. `promotion_id` (NULL = the plan's own line; FK `ON DELETE RESTRICT`, like
 *    `plan_promotion_snapshots.promotion_id`): the Promotion that granted it. The name shown is
 *    the grant's frozen `product_name`; the Promotion's name is read live, display only. The FK must
 *    stay RESTRICT: MySQL refuses CASCADE / SET NULL on the base column of a STORED generated column.
 * 2. `grant_source_key` (STORED, `IFNULL(promotion_id, 0)`): joins the UNIQUE key, so one plan line
 *    and one Promotion of the same Product for the same member are two instances while a repeated
 *    activation still adds nothing. The new key is added before the old one is dropped, so the
 *    anchor FK always has an index starting with its column.
 *
 * No backfill here: `npm run merchandise:grant-plans` (stage 3's operator script) runs the grant
 * function, which now covers Promotion grants too.
 */
const TABLE = 'plan_merchandise_grants';

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn(TABLE, 'promotion_id'))) {
    await knex.raw(`
      ALTER TABLE ${TABLE}
        ADD COLUMN promotion_id INT UNSIGNED NULL AFTER product_id,
        ADD COLUMN grant_source_key INT UNSIGNED GENERATED ALWAYS AS (IFNULL(promotion_id, 0)) STORED AFTER promotion_id,
        ADD KEY pmg_promotion_index (promotion_id),
        ADD CONSTRAINT pmg_promotion_fk FOREIGN KEY (promotion_id) REFERENCES promotions (id)`);
  }
  const [keys] = await knex.raw(`SHOW INDEX FROM ${TABLE} WHERE Key_name = 'pmg_assignment_source_key'`);
  if (keys.length === 0) {
    await knex.raw(`
      ALTER TABLE ${TABLE}
        ADD UNIQUE KEY pmg_assignment_source_key (anchor_plan_snapshot_id, product_id, member_id, grant_source_key)`);
  }
  const [old] = await knex.raw(`SHOW INDEX FROM ${TABLE} WHERE Key_name = 'pmg_assignment_product_member_key'`);
  if (old.length > 0) await knex.raw(`ALTER TABLE ${TABLE} DROP KEY pmg_assignment_product_member_key`);
};

exports.down = async (knex) => {
  if (await knex.schema.hasColumn(TABLE, 'promotion_id')) {
    await knex.raw(`DELETE FROM ${TABLE} WHERE promotion_id IS NOT NULL`);
    const [old] = await knex.raw(`SHOW INDEX FROM ${TABLE} WHERE Key_name = 'pmg_assignment_product_member_key'`);
    if (old.length === 0) {
      await knex.raw(`ALTER TABLE ${TABLE} ADD UNIQUE KEY pmg_assignment_product_member_key (anchor_plan_snapshot_id, product_id, member_id)`);
    }
    const [src] = await knex.raw(`SHOW INDEX FROM ${TABLE} WHERE Key_name = 'pmg_assignment_source_key'`);
    if (src.length > 0) await knex.raw(`ALTER TABLE ${TABLE} DROP KEY pmg_assignment_source_key`);
    await knex.raw(`
      ALTER TABLE ${TABLE}
        DROP FOREIGN KEY pmg_promotion_fk,
        DROP KEY pmg_promotion_index,
        DROP COLUMN grant_source_key,
        DROP COLUMN promotion_id`);
  }
};
