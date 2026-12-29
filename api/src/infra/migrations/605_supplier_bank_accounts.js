/**
 * #4828 stage 4 — the bank accounts of a gym's suppliers, and the key that encrypts their IBANs.
 *
 * `gym_encryption_keys` holds one random key per gym, never in plain text: `wrapped_key` is the
 * key encrypted by the application under `FINANCIAL_DATA_ENCRYPTION_KEY`. A gym's current key is
 * its highest version; `iban_key_version` says which one an account was encrypted with, and the
 * composite foreign key stops a key that is still in use from being deleted.
 *
 * `primary_supplier_id` is the supplier's id on its primary account and NULL on the others, so
 * its unique index allows at most one primary account per supplier. Accounts are deleted
 * physically, so there is no `deleted_at` pair; the audit log keeps who deleted one. A gym's hard
 * delete clears supplier_bank_accounts first, then gym_encryption_keys and suppliers.
 */
exports.config = { transaction: false };

exports.up = async (knex) => {
  await knex.raw(`CREATE TABLE IF NOT EXISTS gym_encryption_keys (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      gym_id CHAR(36) NOT NULL,
      version INT UNSIGNED NOT NULL,
      wrapped_key VARCHAR(255) NOT NULL,
      created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
      created_by VARCHAR(255) NULL,
      UNIQUE KEY gym_encryption_keys_gym_version_unique (gym_id, version),
      CONSTRAINT fk_gym_encryption_keys_gym FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE
    )`);
  await knex.raw(`CREATE TABLE IF NOT EXISTS supplier_bank_accounts (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      gym_id CHAR(36) NOT NULL,
      supplier_id INT UNSIGNED NOT NULL,
      account_holder VARCHAR(255) NOT NULL,
      iban_encrypted VARCHAR(255) NOT NULL,
      iban_key_version INT UNSIGNED NOT NULL,
      iban_last4 CHAR(4) NOT NULL,
      bic VARCHAR(11) NULL,
      is_primary TINYINT(1) NOT NULL DEFAULT 0,
      primary_supplier_id INT UNSIGNED GENERATED ALWAYS AS (IF(is_primary = 1, supplier_id, NULL)) VIRTUAL,
      verification_status VARCHAR(20) NOT NULL DEFAULT 'not_verified',
      verification_checked_at DATETIME NULL,
      verification_checked_by VARCHAR(255) NULL,
      last_viewed_at DATETIME NULL,
      last_viewed_by VARCHAR(255) NULL,
      created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
      created_by VARCHAR(255) NULL,
      modified_at DATETIME NULL,
      modified_by VARCHAR(255) NULL,
      UNIQUE KEY supplier_bank_accounts_primary_unique (primary_supplier_id),
      INDEX supplier_bank_accounts_supplier_index (gym_id, supplier_id),
      INDEX supplier_bank_accounts_key_index (gym_id, iban_key_version),
      CONSTRAINT chk_supplier_bank_accounts_is_primary CHECK (is_primary IN (0, 1)),
      CONSTRAINT chk_supplier_bank_accounts_verification_status CHECK (verification_status IN ('not_verified','verified','failed')),
      CONSTRAINT fk_supplier_bank_accounts_gym FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE,
      CONSTRAINT fk_supplier_bank_accounts_supplier FOREIGN KEY (gym_id, supplier_id) REFERENCES suppliers (gym_id, id),
      CONSTRAINT fk_supplier_bank_accounts_key FOREIGN KEY (gym_id, iban_key_version) REFERENCES gym_encryption_keys (gym_id, version)
    )`);
};

exports.down = async (knex) => {
  if (await knex.schema.hasTable('supplier_bank_accounts')) {
    const [rows] = await knex.raw('SELECT COUNT(*) AS n FROM supplier_bank_accounts');
    if (Number(rows[0].n) > 0) throw new Error(`Cannot roll back: ${rows[0].n} supplier bank accounts are recorded`);
  }
  await knex.schema.dropTableIfExists('supplier_bank_accounts');
  await knex.schema.dropTableIfExists('gym_encryption_keys');
};
