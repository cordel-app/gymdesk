/**
 * #4563 — a manual adjustment reason states the figure it applied: `Manual adjustment: €10.00 fixed
 * discount`, `Manual adjustment: Fixed price €25.00`.
 *
 * `value` is the engine's own figure, and for a Fixed Discount / Fixed Price on a Product stored
 * VAT-exclusive it is the net amount the line's unit price is stored in (`adjustmentInStoredBasis()`),
 * not the VAT-inclusive amount staff typed. `gross_value` is that VAT-inclusive amount per unit, the
 * one both apps print. Set only on a `manual_adjustment` reason whose action is `fixed_discount` or
 * `fixed_price` (`lineReasons()`); NULL on every other reason. Written only by `writeEventLines()`
 * with the reason, never rewritten.
 *
 * No backfill: a reason written before this migration did not record the typed amount, and
 * re-deriving it from the net figure can be a cent off, so it keeps reading its label without one.
 */
const TABLE = 'billing_event_line_reasons';

exports.up = async (knex) => {
  if (await knex.schema.hasColumn(TABLE, 'gross_value')) return;
  await knex.raw(`
    ALTER TABLE ${TABLE}
      ADD COLUMN gross_value DECIMAL(10,2) NULL AFTER value,
      ADD CONSTRAINT chk_belr_gross_value CHECK (gross_value IS NULL OR gross_value >= 0)
  `);
};

exports.down = async (knex) => {
  if (!(await knex.schema.hasColumn(TABLE, 'gross_value'))) return;
  await knex.raw(`ALTER TABLE ${TABLE} DROP CHECK chk_belr_gross_value, DROP COLUMN gross_value`);
};
