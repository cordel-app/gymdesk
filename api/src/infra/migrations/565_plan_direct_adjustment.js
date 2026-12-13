/**
 * #4338 stage 1 — a Membership Plan line's Direct Adjustment.
 *
 * #4339 (migration 564) gave a Member Product line the five-action Direct Adjustment
 * (`domain/lineDirectAdjustment.ts`). This migration gives the plan side the same pair:
 *
 *   - the Membership Plan catalogue lines (`membership_plan_{session,oneoff,periodical}`,
 *     the owner's answer on #4338: the catalogue's percentage becomes the pair too, and a
 *     frozen plan copies it);
 *   - the Assigned Plan's own lines (`plan_{session,oneoff,periodical}_snapshots`);
 *   - each beneficiary's Membership Fee line of a `per_member` plan
 *     (`plan_snapshot_beneficiaries.fee_direct_adjustment_action` / `_value`, beside #2945's
 *     `fee_direct_discount_percent`).
 *
 *   *_action  NULL = no adjustment | 'waive' | 'percentage_discount' | 'fixed_discount' | 'fixed_price'
 *   *_value   the percentage, or the VAT-inclusive amount per unit
 *
 * The shared Membership Fee's adjustment is the Personal Membership Fee Benefit pair already
 * stored on the plan snapshot (`personal_fee_benefit_action` VARCHAR(30), no CHECK): widening
 * it to the five actions needs no DDL.
 *
 * NULL means none, which is what every row read as before; no CHECK (`ADD CONSTRAINT` rebuilds
 * the table under ALGORITHM=COPY; the writers judge the value through
 * `parseDirectAdjustmentInput()`). The backfill gives every row holding a percentage an explicit
 * `percentage_discount` of the same value, so an existing direct discount keeps its meaning.
 * The legacy percentage columns stay (still written for a percentage) until stage 3 drops them.
 */
const LINE_TABLES = [
  'membership_plan_session', 'membership_plan_oneoff', 'membership_plan_periodical',
  'plan_session_snapshots', 'plan_oneoff_snapshots', 'plan_periodical_snapshots',
];
const FEE_TABLE = 'plan_snapshot_beneficiaries';

exports.up = async (knex) => {
  for (const table of LINE_TABLES) {
    if (!(await knex.schema.hasColumn(table, 'direct_adjustment_action'))) {
      await knex.raw(`ALTER TABLE ${table}
        ADD COLUMN direct_adjustment_action VARCHAR(30) NULL,
        ADD COLUMN direct_adjustment_value DECIMAL(10,2) NULL, ALGORITHM=INSTANT`);
    }
    await knex.raw(`UPDATE ${table}
        SET direct_adjustment_action = 'percentage_discount', direct_adjustment_value = direct_discount_percent
      WHERE direct_adjustment_action IS NULL AND direct_discount_percent IS NOT NULL AND direct_discount_percent > 0`);
  }
  if (!(await knex.schema.hasColumn(FEE_TABLE, 'fee_direct_adjustment_action'))) {
    await knex.raw(`ALTER TABLE ${FEE_TABLE}
      ADD COLUMN fee_direct_adjustment_action VARCHAR(30) NULL,
      ADD COLUMN fee_direct_adjustment_value DECIMAL(10,2) NULL, ALGORITHM=INSTANT`);
  }
  // #2945: NULL follows the shared benefit, a percentage replaces it, 0 = none for that fee.
  // 'no_adjustment' keeps "none for this fee" apart from "follow the shared benefit" (NULL).
  await knex.raw(`UPDATE ${FEE_TABLE}
      SET fee_direct_adjustment_action = IF(fee_direct_discount_percent > 0, 'percentage_discount', 'no_adjustment'),
          fee_direct_adjustment_value = IF(fee_direct_discount_percent > 0, fee_direct_discount_percent, NULL)
    WHERE fee_direct_adjustment_action IS NULL AND fee_direct_discount_percent IS NOT NULL`);
};

exports.down = async (knex) => {
  for (const table of LINE_TABLES) {
    if (await knex.schema.hasColumn(table, 'direct_adjustment_action')) {
      await knex.raw(`ALTER TABLE ${table} DROP COLUMN direct_adjustment_action, DROP COLUMN direct_adjustment_value`);
    }
  }
  if (await knex.schema.hasColumn(FEE_TABLE, 'fee_direct_adjustment_action')) {
    await knex.raw(`ALTER TABLE ${FEE_TABLE} DROP COLUMN fee_direct_adjustment_action, DROP COLUMN fee_direct_adjustment_value`);
  }
};
