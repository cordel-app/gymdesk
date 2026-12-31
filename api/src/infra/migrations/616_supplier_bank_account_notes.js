/**
 * #4883 — `supplier_bank_accounts.notes`: a short optional remark on one account. Existing rows
 * keep NULL. One guarded statement, because MySQL commits DDL implicitly.
 */
const TABLE = 'supplier_bank_accounts';

exports.config = { transaction: false };

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn(TABLE, 'notes'))) {
    await knex.raw(`ALTER TABLE ${TABLE} ADD COLUMN notes VARCHAR(500) NULL AFTER bic`);
  }
};

exports.down = async (knex) => {
  if (!(await knex.schema.hasColumn(TABLE, 'notes'))) return;
  const [rows] = await knex.raw(`SELECT COUNT(*) AS n FROM ${TABLE} WHERE notes IS NOT NULL`);
  if (Number(rows[0].n) > 0) throw new Error(`Cannot roll back: ${rows[0].n} supplier bank accounts have notes`);
  await knex.raw(`ALTER TABLE ${TABLE} DROP COLUMN notes`);
};
