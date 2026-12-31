/**
 * #4886 — how a supplier is paid, kept apart at each level so that a later change of one never
 * rewrites the others.
 *
 *  - `suppliers.default_payment_method`: what the forms propose (`payment_terms_days` is from
 *    migration 604).
 *  - `recurring_expenses.payment_method`: the template's own, copied to each expense.
 *  - `expenses.payment_method` / `payment_terms_days`: the expense's own.
 *
 * Existing rows keep NULL, which means not stated. Each ALTER is one guarded statement: MySQL
 * commits DDL implicitly, so a run that stops half way resumes.
 */
exports.config = { transaction: false };

const METHODS = "('bank_transfer','direct_debit','card','cash','other')";

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('suppliers', 'default_payment_method'))) {
    await knex.raw(`ALTER TABLE suppliers
      ADD COLUMN default_payment_method VARCHAR(30) NULL AFTER category_id,
      ADD CONSTRAINT chk_suppliers_default_payment_method CHECK (default_payment_method IN ${METHODS})`);
  }
  if (!(await knex.schema.hasColumn('recurring_expenses', 'payment_method'))) {
    await knex.raw(`ALTER TABLE recurring_expenses
      ADD COLUMN payment_method VARCHAR(30) NULL AFTER end_date,
      ADD CONSTRAINT chk_recurring_expenses_payment_method CHECK (payment_method IN ${METHODS})`);
  }
  if (!(await knex.schema.hasColumn('expenses', 'payment_method'))) {
    await knex.raw(`ALTER TABLE expenses
      ADD COLUMN payment_method VARCHAR(30) NULL AFTER due_date,
      ADD COLUMN payment_terms_days INT UNSIGNED NULL AFTER payment_method,
      ADD CONSTRAINT chk_expenses_payment_method CHECK (payment_method IN ${METHODS})`);
  }
};

exports.down = async (knex) => {
  const drops = [
    ['expenses', 'payment_method', 'chk_expenses_payment_method', ['payment_method', 'payment_terms_days']],
    ['recurring_expenses', 'payment_method', 'chk_recurring_expenses_payment_method', ['payment_method']],
    ['suppliers', 'default_payment_method', 'chk_suppliers_default_payment_method', ['default_payment_method']],
  ];
  const present = [];
  for (const drop of drops) if (await knex.schema.hasColumn(drop[0], drop[1])) present.push(drop);
  // Every table is checked before any of them changes.
  for (const [table, , , columns] of present) {
    const [rows] = await knex.raw(`SELECT COUNT(*) AS n FROM ${table} WHERE ${columns.map((c) => `${c} IS NOT NULL`).join(' OR ')}`);
    if (Number(rows[0].n) > 0) throw new Error(`Cannot roll back: ${rows[0].n} rows of ${table} have payment details`);
  }
  for (const [table, , check, columns] of present) {
    await knex.raw(`ALTER TABLE ${table} DROP CHECK ${check}, ${columns.map((c) => `DROP COLUMN ${c}`).join(', ')}`);
  }
};
