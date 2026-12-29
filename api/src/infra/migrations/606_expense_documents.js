/**
 * #4833 stage 3 — `expense_documents`: the invoices, receipts and proofs of payment attached to an
 * expense. The row is the metadata; the file is an object of the private bucket named by
 * `storage_key` (`domain/expenseDocuments.ts` builds it).
 *
 * The composite key `(gym_id, expense_id)` stops a document pointing at another gym's expense. An
 * expense with documents cannot be removed physically (RESTRICT), as with its payments.
 * So a gym's hard delete clears expense_documents before expenses.
 */
exports.config = { transaction: false };

exports.up = async (knex) => {
  await knex.raw(`CREATE TABLE IF NOT EXISTS expense_documents (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      gym_id CHAR(36) NOT NULL,
      expense_id INT UNSIGNED NOT NULL,
      document_type VARCHAR(20) NOT NULL,
      file_name VARCHAR(255) NOT NULL,
      content_type VARCHAR(50) NOT NULL,
      size_bytes INT UNSIGNED NOT NULL,
      storage_key VARCHAR(500) NOT NULL,
      created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
      created_by VARCHAR(255) NULL,
      modified_at DATETIME NULL,
      modified_by VARCHAR(255) NULL,
      deleted_at DATETIME NULL,
      deleted_by VARCHAR(255) NULL,
      UNIQUE KEY expense_documents_storage_key_unique (storage_key),
      INDEX expense_documents_expense_index (gym_id, expense_id),
      CONSTRAINT chk_expense_documents_document_type CHECK (
        document_type IN ('invoice','receipt','payment_proof','other')),
      CONSTRAINT chk_expense_documents_content_type CHECK (
        content_type IN ('application/pdf','image/jpeg','image/png','image/webp')),
      CONSTRAINT fk_expense_documents_gym FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE,
      CONSTRAINT fk_expense_documents_expense FOREIGN KEY (gym_id, expense_id) REFERENCES expenses (gym_id, id)
    )`);
};

exports.down = async (knex) => {
  if (await knex.schema.hasTable('expense_documents')) {
    const [rows] = await knex.raw('SELECT COUNT(*) AS n FROM expense_documents');
    if (Number(rows[0].n) > 0) throw new Error(`Cannot roll back: ${rows[0].n} expense documents are recorded`);
  }
  await knex.schema.dropTableIfExists('expense_documents');
};
