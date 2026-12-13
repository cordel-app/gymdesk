/**
 * #4338 / #4339 stage 3 — retire the percentage-only Direct Discount columns.
 *
 * Migrations 564 and 565 gave every line that carried `direct_discount_percent` (#1521, #2490
 * stage 3) the Direct Adjustment pair (`direct_adjustment_action` / `_value`), and each
 * `per_member` fee row (#2945's `fee_direct_discount_percent`) the pair
 * `fee_direct_adjustment_action` / `_value`. Since stage 1 the writers kept the old percentage in
 * step beside the pair and the readers fell back to it only for a row the backfill had not
 * reached. Nothing reads or writes the old columns any more, so they go.
 *
 * Before dropping, the backfill is repeated (idempotent: it only fills a pair that is still NULL)
 * so a row written between the two migrations with the percentage alone keeps its meaning. Then:
 *
 *   - `direct_discount_percent` is dropped from the three Product snapshot tables, the three
 *     Membership Plan catalogue line tables and the three plan snapshot line tables;
 *   - `fee_direct_discount_percent` is dropped from `plan_snapshot_beneficiaries`.
 *
 * `direct_discount_amount` (what a one-time purchase's adjustment took off, #1521) is a different
 * figure and stays. No CHECK references the dropped columns (the legacy tables that carried one
 * were dropped by migration 415).
 *
 * `down` re-adds the columns and refills them from the pair (a percentage only), which is exactly
 * what the stage 1/2 writers stored there.
 */
const LINE_TABLES = [
  'product_oneoff_snapshots', 'product_session_snapshots', 'product_periodical_snapshots',
  'membership_plan_session', 'membership_plan_oneoff', 'membership_plan_periodical',
  'plan_session_snapshots', 'plan_oneoff_snapshots', 'plan_periodical_snapshots',
];
const FEE_TABLE = 'plan_snapshot_beneficiaries';

exports.up = async (knex) => {
  for (const table of LINE_TABLES) {
    if (!(await knex.schema.hasColumn(table, 'direct_discount_percent'))) continue;
    await knex.raw(`UPDATE ${table}
        SET direct_adjustment_action = 'percentage_discount', direct_adjustment_value = direct_discount_percent
      WHERE direct_adjustment_action IS NULL AND direct_discount_percent IS NOT NULL AND direct_discount_percent > 0`);
    await knex.raw(`ALTER TABLE ${table} DROP COLUMN direct_discount_percent`);
  }
  if (await knex.schema.hasColumn(FEE_TABLE, 'fee_direct_discount_percent')) {
    await knex.raw(`UPDATE ${FEE_TABLE}
        SET fee_direct_adjustment_action = IF(fee_direct_discount_percent > 0, 'percentage_discount', 'no_adjustment'),
            fee_direct_adjustment_value = IF(fee_direct_discount_percent > 0, fee_direct_discount_percent, NULL)
      WHERE fee_direct_adjustment_action IS NULL AND fee_direct_discount_percent IS NOT NULL`);
    await knex.raw(`ALTER TABLE ${FEE_TABLE} DROP COLUMN fee_direct_discount_percent`);
  }
};

exports.down = async (knex) => {
  for (const table of LINE_TABLES) {
    if (await knex.schema.hasColumn(table, 'direct_discount_percent')) continue;
    await knex.raw(`ALTER TABLE ${table} ADD COLUMN direct_discount_percent DECIMAL(5,2) NULL`);
    await knex.raw(`UPDATE ${table} SET direct_discount_percent = direct_adjustment_value
      WHERE direct_adjustment_action = 'percentage_discount' AND direct_adjustment_value > 0`);
  }
  if (!(await knex.schema.hasColumn(FEE_TABLE, 'fee_direct_discount_percent'))) {
    await knex.raw(`ALTER TABLE ${FEE_TABLE} ADD COLUMN fee_direct_discount_percent DECIMAL(5,2) NULL`);
    await knex.raw(`UPDATE ${FEE_TABLE}
        SET fee_direct_discount_percent = IF(fee_direct_adjustment_action = 'percentage_discount', fee_direct_adjustment_value, 0)
      WHERE fee_direct_adjustment_action IN ('percentage_discount', 'no_adjustment')`);
  }
};
