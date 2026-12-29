/**
 * #4833 stage 4 — recurring expenses, and the supplier of an expense.
 *
 *  - `recurring_expenses`: the template of an expense that repeats: a schedule (`frequency` every
 *    `interval_count`, from `start_date`, until `end_date` or for ever) and the occurrence that
 *    comes next. It is a forecast, not an expense: no total of expenses reads it.
 *  - `recurring_expense_lines`: its lines, shaped as `expense_lines`.
 *  - `expenses.recurring_expense_id` / `occurrence_date`: the template an expense was generated
 *    from and the occurrence it stands for. Both are set or neither.
 *  - `expenses.supplier_id`: optional.
 *  - the *Recurring Expenses* tab's flag, which starts as its section's is.
 *
 * The composite keys `(gym_id, …)` stop a row pointing at another gym's. A gym's hard delete
 * clears expenses first, then recurring_expense_lines and recurring_expenses, then suppliers and
 * expense_categories.
 *
 * Each statement is guarded: MySQL commits DDL implicitly, so a run that stops half way resumes.
 */
exports.config = { transaction: false };

const FLAG = 'finance.expenses.expenses.recurring';
const PARENT = 'finance.expenses.expenses';

const AUDIT = `
      created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
      created_by VARCHAR(255) NULL,
      modified_at DATETIME NULL,
      modified_by VARCHAR(255) NULL,
      deleted_at DATETIME NULL,
      deleted_by VARCHAR(255) NULL`;

exports.up = async (knex) => {
  await knex.raw(`CREATE TABLE IF NOT EXISTS recurring_expenses (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      gym_id CHAR(36) NOT NULL,
      number VARCHAR(100) NULL,
      name VARCHAR(255) NOT NULL,
      supplier_id INT UNSIGNED NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      frequency VARCHAR(20) NOT NULL,
      interval_count INT UNSIGNED NOT NULL DEFAULT 1,
      start_date DATE NOT NULL,
      next_occurrence_date DATE NOT NULL,
      end_date DATE NULL,
      payment_terms_days INT UNSIGNED NULL,
      notes TEXT NULL,${AUDIT},
      UNIQUE KEY recurring_expenses_gym_id_unique (gym_id, id),
      INDEX recurring_expenses_gym_next_index (gym_id, next_occurrence_date),
      INDEX recurring_expenses_supplier_index (gym_id, supplier_id),
      CONSTRAINT chk_recurring_expenses_status CHECK (status IN ('active','inactive')),
      CONSTRAINT chk_recurring_expenses_frequency CHECK (frequency IN ('weekly','monthly','yearly')),
      CONSTRAINT chk_recurring_expenses_schedule CHECK (
        interval_count BETWEEN 1 AND 99 AND next_occurrence_date >= start_date
        AND (end_date IS NULL OR end_date >= start_date)),
      CONSTRAINT fk_recurring_expenses_gym FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE,
      CONSTRAINT fk_recurring_expenses_supplier FOREIGN KEY (gym_id, supplier_id) REFERENCES suppliers (gym_id, id)
    )`);

  await knex.raw(`CREATE TABLE IF NOT EXISTS recurring_expense_lines (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      gym_id CHAR(36) NOT NULL,
      recurring_expense_id INT UNSIGNED NOT NULL,
      category_id INT UNSIGNED NULL,
      position INT UNSIGNED NOT NULL DEFAULT 0,
      description VARCHAR(500) NOT NULL,
      quantity DECIMAL(12,3) NOT NULL DEFAULT 1,
      unit_price DECIMAL(14,4) NOT NULL,
      discount_percent DECIMAL(5,2) NOT NULL DEFAULT 0,
      base_amount DECIMAL(12,2) NOT NULL,
      tax_rate DECIMAL(5,2) NOT NULL,
      tax_amount DECIMAL(12,2) NOT NULL,
      deductible_tax_rate DECIMAL(5,2) NOT NULL,
      deductible_tax_amount DECIMAL(12,2) NOT NULL,${AUDIT},
      INDEX recurring_expense_lines_owner_index (gym_id, recurring_expense_id),
      INDEX recurring_expense_lines_category_index (gym_id, category_id),
      CONSTRAINT chk_recurring_expense_lines_amounts CHECK (
        quantity > 0 AND unit_price >= 0 AND base_amount >= 0
        AND discount_percent BETWEEN 0 AND 100 AND tax_rate BETWEEN 0 AND 100
        AND deductible_tax_rate BETWEEN 0 AND 100
        AND deductible_tax_amount BETWEEN 0 AND tax_amount),
      CONSTRAINT fk_recurring_expense_lines_gym FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE,
      CONSTRAINT fk_recurring_expense_lines_owner FOREIGN KEY (gym_id, recurring_expense_id)
        REFERENCES recurring_expenses (gym_id, id) ON DELETE CASCADE,
      CONSTRAINT fk_recurring_expense_lines_category FOREIGN KEY (gym_id, category_id) REFERENCES expense_categories (gym_id, id)
    )`);

  // One statement, so the columns and their keys arrive together.
  if (!(await knex.schema.hasColumn('expenses', 'recurring_expense_id'))) {
    await knex.raw(`ALTER TABLE expenses
      ADD COLUMN supplier_id INT UNSIGNED NULL AFTER name,
      ADD COLUMN recurring_expense_id INT UNSIGNED NULL AFTER supplier_id,
      ADD COLUMN occurrence_date DATE NULL AFTER recurring_expense_id,
      ADD INDEX expenses_supplier_index (gym_id, supplier_id),
      ADD INDEX expenses_recurring_index (gym_id, recurring_expense_id, occurrence_date),
      ADD CONSTRAINT chk_expenses_occurrence CHECK ((recurring_expense_id IS NULL) = (occurrence_date IS NULL)),
      ADD CONSTRAINT fk_expenses_supplier FOREIGN KEY (gym_id, supplier_id) REFERENCES suppliers (gym_id, id),
      ADD CONSTRAINT fk_expenses_recurring FOREIGN KEY (gym_id, recurring_expense_id) REFERENCES recurring_expenses (gym_id, id)`);
  }

  const parent = await knex('feature_flags').where({ feature_key: PARENT }).first();
  await knex.raw(
    `INSERT IGNORE INTO feature_flags (feature_key, enabled, modified_at) VALUES ('${FLAG}', ?, UTC_TIMESTAMP())`,
    [parent ? parent.enabled : 0],
  );
};

exports.down = async (knex) => {
  if (await knex.schema.hasTable('recurring_expenses')) {
    const [rows] = await knex.raw('SELECT COUNT(*) AS n FROM recurring_expenses');
    if (Number(rows[0].n) > 0) throw new Error(`Cannot roll back: ${rows[0].n} recurring expenses are recorded`);
  }
  if (await knex.schema.hasColumn('expenses', 'recurring_expense_id')) {
    const [rows] = await knex.raw('SELECT COUNT(*) AS n FROM expenses WHERE supplier_id IS NOT NULL');
    if (Number(rows[0].n) > 0) throw new Error(`Cannot roll back: ${rows[0].n} expenses have a supplier`);
    await knex.raw(`ALTER TABLE expenses
      DROP FOREIGN KEY fk_expenses_recurring, DROP FOREIGN KEY fk_expenses_supplier, DROP CHECK chk_expenses_occurrence,
      DROP INDEX expenses_recurring_index, DROP INDEX expenses_supplier_index,
      DROP COLUMN occurrence_date, DROP COLUMN recurring_expense_id, DROP COLUMN supplier_id`);
  }
  await knex.schema.dropTableIfExists('recurring_expense_lines');
  await knex.schema.dropTableIfExists('recurring_expenses');
  await knex('feature_flags').where({ feature_key: FLAG }).del();
};
