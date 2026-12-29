/**
 * #4830 — each billing document type has its own number series.
 *
 * 1. `invoice_sequences`: the last number spent per gym, series (`S`, `SR`, `F`,
 *    `FR`) and year. Until now the next number was the highest one among the
 *    rows, so deleting invoices (the dev billing reset) handed the same numbers
 *    out again; an invoice's object key is now named after its number, so a
 *    number must never come back. Seeded with the highest number of each
 *    series; `issueInvoiceNumber()` still takes the higher of the counter and
 *    the rows, for what the previous release issues while this one deploys.
 *
 * 2. `invoices.document_type` and `invoices.series`, the type and series kept
 *    beside the number. STORED generated columns, so they can never disagree
 *    with the row they describe and existing rows get them here with nothing
 *    rewritten. An `R-` rectifying invoice issued before this migration keeps
 *    its number and reads series `R`.
 *
 * No issued number changes. Repeatable (guarded). `down` forgets the numbers of
 * deleted invoices: once invoices have been issued with this release, roll back
 * the application and leave the schema.
 */
const hasColumn = (knex, column) => knex.schema.hasColumn('invoices', column);

exports.up = async (knex) => {
  if (!(await knex.schema.hasTable('invoice_sequences'))) {
    await knex.raw(`CREATE TABLE invoice_sequences (
      gym_id CHAR(36) NOT NULL,
      series VARCHAR(4) NOT NULL,
      year SMALLINT UNSIGNED NOT NULL,
      last_seq INT UNSIGNED NOT NULL DEFAULT 0,
      PRIMARY KEY (gym_id, series, year),
      CONSTRAINT chk_invoice_sequences_series CHECK (series IN ('S','SR','F','FR')),
      CONSTRAINT fk_invoice_sequences_gym FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  }
  if (!(await hasColumn(knex, 'document_type'))) {
    await knex.raw(`ALTER TABLE invoices
      ADD COLUMN document_type VARCHAR(40) GENERATED ALWAYS AS
        (CONCAT(IF(related_invoice_id IS NULL, '', 'rectifying_'), invoice_type, '_invoice')) STORED`);
  }
  if (!(await hasColumn(knex, 'series'))) {
    await knex.raw(`ALTER TABLE invoices
      ADD COLUMN series VARCHAR(30) GENERATED ALWAYS AS (SUBSTRING_INDEX(fiscal_number, '-', 1)) STORED`);
  }
  // An old `R-` rectifying invoice belongs to none of the four series.
  await knex.raw(`INSERT INTO invoice_sequences (gym_id, series, year, last_seq)
    SELECT gym_id, series, fiscal_year, MAX(CAST(SUBSTRING_INDEX(fiscal_number, '-', -1) AS UNSIGNED))
      FROM invoices
     WHERE fiscal_year IS NOT NULL AND series IN ('S','SR','F','FR')
     GROUP BY gym_id, series, fiscal_year
    ON DUPLICATE KEY UPDATE last_seq = GREATEST(last_seq, VALUES(last_seq))`);
};

exports.down = async (knex) => {
  if (await hasColumn(knex, 'series')) await knex.raw('ALTER TABLE invoices DROP COLUMN series');
  if (await hasColumn(knex, 'document_type')) await knex.raw('ALTER TABLE invoices DROP COLUMN document_type');
  await knex.raw('DROP TABLE IF EXISTS invoice_sequences');
};
