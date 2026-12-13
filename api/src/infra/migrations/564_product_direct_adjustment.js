/**
 * #4339 stage 1 — a Product line's Direct Adjustment.
 *
 * A Member Product line (a one-time purchase in `product_oneoff_snapshots` /
 * `product_session_snapshots`, a recurring line in `product_periodical_snapshots`) carried
 * only a percentage (`direct_discount_percent`, #1521). It now carries one of five actions
 * (`domain/lineDirectAdjustment.ts` is the one vocabulary and the one place the arithmetic
 * lives):
 *
 *   direct_adjustment_action  NULL = no adjustment | 'waive' | 'percentage_discount'
 *                             | 'fixed_discount' | 'fixed_price'
 *   direct_adjustment_value   the percentage, or the VAT-inclusive amount per unit
 *
 * NULL means none, which is what every row read as before; no CHECK (`ADD CONSTRAINT`
 * rebuilds the table, and the writers judge the value through `parseDirectAdjustmentInput()`).
 * The backfill gives every row that held a percentage the same meaning as an explicit
 * `percentage_discount`, so an existing direct discount keeps its meaning; nothing else moves.
 * `direct_discount_percent` stays and is still written for a percentage until stage 3 drops it.
 */
const TABLES = ['product_oneoff_snapshots', 'product_session_snapshots', 'product_periodical_snapshots'];

exports.up = async (knex) => {
  for (const table of TABLES) {
    if (!(await knex.schema.hasColumn(table, 'direct_adjustment_action'))) {
      await knex.raw(`ALTER TABLE ${table}
        ADD COLUMN direct_adjustment_action VARCHAR(30) NULL,
        ADD COLUMN direct_adjustment_value DECIMAL(10,2) NULL, ALGORITHM=INSTANT`);
    }
    await knex.raw(`UPDATE ${table}
        SET direct_adjustment_action = 'percentage_discount', direct_adjustment_value = direct_discount_percent
      WHERE direct_adjustment_action IS NULL AND direct_discount_percent IS NOT NULL AND direct_discount_percent > 0`);
  }
};

exports.down = async (knex) => {
  for (const table of TABLES) {
    if (await knex.schema.hasColumn(table, 'direct_adjustment_action')) {
      await knex.raw(`ALTER TABLE ${table} DROP COLUMN direct_adjustment_action, DROP COLUMN direct_adjustment_value`);
    }
  }
};
