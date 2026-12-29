/**
 * #4833 stage 1 — Finance → Expenses → Expenses: what the gym spends.
 *
 *  - `expense_categories`: per gym, seeded with the initial list for every existing gym
 *    (`seedExpenseCategories()` does it for a gym created later). `live_name` keeps a name
 *    unique among the gym's live categories.
 *  - `expenses`: the header of an expense or received invoice.
 *  - `expense_lines`: its concepts. The tax, and the part of it that is deductible, are
 *    stored on the line as they were, so a later change of a rate never rewrites them.
 *  - `expense_payments`: total or partial payments.
 *
 * Totals and the payment status are read from the lines and payments, never stored. The
 * composite keys `(gym_id, …)` stop a row pointing at another gym's. An expense with payments
 * cannot be removed physically (RESTRICT).
 * So a gym's hard delete clears expense_payments, expense_lines, expenses and expense_categories first.
 *
 * Each statement is guarded: MySQL commits DDL implicitly, so a run that stops half way resumes.
 */
exports.config = { transaction: false };

// Mirrored in domain/expenseCategories.ts (`DEFAULT_EXPENSE_CATEGORIES`).
const CATEGORIES = [
  'Rent & Lease', 'Utilities', 'Equipment', 'Maintenance & Repairs', 'Cleaning',
  'Software & Subscriptions', 'Marketing & Advertising', 'Insurance', 'Professional Services',
  'Office Supplies', 'Taxes & Fees', 'Travel & Transport', 'Financial Expenses', 'Bank Fees',
  'Merchandise', 'Other',
];

const AUDIT = `
      created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
      created_by VARCHAR(255) NULL,
      modified_at DATETIME NULL,
      modified_by VARCHAR(255) NULL,
      deleted_at DATETIME NULL,
      deleted_by VARCHAR(255) NULL`;

exports.up = async (knex) => {
  await knex.raw(`CREATE TABLE IF NOT EXISTS expense_categories (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      gym_id CHAR(36) NOT NULL,
      name VARCHAR(100) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'active',${AUDIT},
      live_name VARCHAR(100) GENERATED ALWAYS AS (IF(deleted_at IS NULL, name, NULL)) VIRTUAL,
      UNIQUE KEY expense_categories_gym_id_unique (gym_id, id),
      UNIQUE KEY expense_categories_live_name_unique (gym_id, live_name),
      CONSTRAINT chk_expense_categories_status CHECK (status IN ('active','inactive')),
      CONSTRAINT fk_expense_categories_gym FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE
    )`);

  await knex.raw(`CREATE TABLE IF NOT EXISTS expenses (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      gym_id CHAR(36) NOT NULL,
      number VARCHAR(100) NULL,
      name VARCHAR(255) NOT NULL,
      issue_date DATE NOT NULL,
      due_date DATE NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'draft',
      notes TEXT NULL,${AUDIT},
      UNIQUE KEY expenses_gym_id_unique (gym_id, id),
      INDEX expenses_gym_issue_date_index (gym_id, issue_date),
      INDEX expenses_gym_due_date_index (gym_id, due_date),
      CONSTRAINT chk_expenses_status CHECK (status IN ('draft','confirmed','cancelled')),
      CONSTRAINT fk_expenses_gym FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE
    )`);

  await knex.raw(`CREATE TABLE IF NOT EXISTS expense_lines (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      gym_id CHAR(36) NOT NULL,
      expense_id INT UNSIGNED NOT NULL,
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
      INDEX expense_lines_expense_index (gym_id, expense_id),
      INDEX expense_lines_category_index (gym_id, category_id),
      CONSTRAINT chk_expense_lines_amounts CHECK (
        quantity > 0 AND unit_price >= 0 AND base_amount >= 0
        AND discount_percent BETWEEN 0 AND 100 AND tax_rate BETWEEN 0 AND 100
        AND deductible_tax_rate BETWEEN 0 AND 100
        AND deductible_tax_amount BETWEEN 0 AND tax_amount),
      CONSTRAINT fk_expense_lines_gym FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE,
      CONSTRAINT fk_expense_lines_expense FOREIGN KEY (gym_id, expense_id) REFERENCES expenses (gym_id, id) ON DELETE CASCADE,
      CONSTRAINT fk_expense_lines_category FOREIGN KEY (gym_id, category_id) REFERENCES expense_categories (gym_id, id)
    )`);

  await knex.raw(`CREATE TABLE IF NOT EXISTS expense_payments (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      gym_id CHAR(36) NOT NULL,
      expense_id INT UNSIGNED NOT NULL,
      payment_date DATE NOT NULL,
      amount DECIMAL(12,2) NOT NULL,
      payment_method VARCHAR(20) NOT NULL,
      reference VARCHAR(255) NULL,${AUDIT},
      INDEX expense_payments_expense_index (gym_id, expense_id),
      CONSTRAINT chk_expense_payments_amount CHECK (amount > 0),
      CONSTRAINT chk_expense_payments_payment_method CHECK (
        payment_method IN ('bank_transfer','direct_debit','card','cash','other')),
      CONSTRAINT fk_expense_payments_gym FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE,
      CONSTRAINT fk_expense_payments_expense FOREIGN KEY (gym_id, expense_id) REFERENCES expenses (gym_id, id)
    )`);

  for (const name of CATEGORIES) {
    await knex.raw(
      "INSERT IGNORE INTO expense_categories (gym_id, name, created_by) SELECT id, ?, 'System' FROM gyms",
      [name],
    );
  }
};

exports.down = async (knex) => {
  if (await knex.schema.hasTable('expenses')) {
    const [rows] = await knex.raw('SELECT COUNT(*) AS n FROM expenses');
    if (Number(rows[0].n) > 0) throw new Error(`Cannot roll back: ${rows[0].n} expenses are recorded`);
  }
  await knex.schema.dropTableIfExists('expense_payments');
  await knex.schema.dropTableIfExists('expense_lines');
  await knex.schema.dropTableIfExists('expenses');
  await knex.schema.dropTableIfExists('expense_categories');
};
