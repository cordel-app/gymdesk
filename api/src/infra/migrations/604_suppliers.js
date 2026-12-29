/**
 * #4828 stage 3 — Finance → Expenses → Suppliers: who the gym buys from.
 *
 * `category_id` is one of the gym's `expense_categories` (migration 602): the category its
 * expenses usually go to. The composite keys `(gym_id, …)` stop a row pointing at another
 * gym's; `suppliers_gym_id_unique` is what a supplier's bank accounts and an expense will
 * reference. A category in use cannot be removed physically (RESTRICT), so a gym's hard
 * delete clears suppliers before expense_categories.
 */
exports.config = { transaction: false };

exports.up = async (knex) => {
  await knex.raw(`CREATE TABLE IF NOT EXISTS suppliers (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      gym_id CHAR(36) NOT NULL,
      supplier_type VARCHAR(20) NOT NULL,
      name VARCHAR(255) NOT NULL,
      legal_name VARCHAR(255) NULL,
      tax_id VARCHAR(50) NULL,
      tax_country_code CHAR(2) NULL,
      email VARCHAR(255) NULL,
      phone VARCHAR(50) NULL,
      website VARCHAR(255) NULL,
      address_line_1 VARCHAR(255) NULL,
      address_line_2 VARCHAR(255) NULL,
      postal_code VARCHAR(20) NULL,
      city VARCHAR(100) NULL,
      region VARCHAR(100) NULL,
      country_code CHAR(2) NULL,
      category_id INT UNSIGNED NULL,
      payment_terms_days INT UNSIGNED NULL,
      currency_code CHAR(3) NULL,
      notes TEXT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
      created_by VARCHAR(255) NULL,
      modified_at DATETIME NULL,
      modified_by VARCHAR(255) NULL,
      deleted_at DATETIME NULL,
      deleted_by VARCHAR(255) NULL,
      UNIQUE KEY suppliers_gym_id_unique (gym_id, id),
      INDEX suppliers_gym_name_index (gym_id, name),
      INDEX suppliers_gym_tax_id_index (gym_id, tax_id),
      INDEX suppliers_category_index (gym_id, category_id),
      CONSTRAINT chk_suppliers_supplier_type CHECK (supplier_type IN ('company','individual')),
      CONSTRAINT chk_suppliers_status CHECK (status IN ('active','inactive')),
      CONSTRAINT fk_suppliers_gym FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE,
      CONSTRAINT fk_suppliers_category FOREIGN KEY (gym_id, category_id) REFERENCES expense_categories (gym_id, id)
    )`);
};

exports.down = async (knex) => {
  if (await knex.schema.hasTable('suppliers')) {
    const [rows] = await knex.raw('SELECT COUNT(*) AS n FROM suppliers');
    if (Number(rows[0].n) > 0) throw new Error(`Cannot roll back: ${rows[0].n} suppliers are recorded`);
  }
  await knex.schema.dropTableIfExists('suppliers');
};
