/**
 * #4783 — when the personal data of a deleted Member or Staff record was removed.
 *
 *  - `personal_data_erased_at`: the first step ran (photo, notes, address, training, nutrition…).
 *    The record can no longer be restored.
 *  - `personal_data_anonymized_at`: the second step ran (name, email, phone, document number).
 *
 * `members.email` was unique over every row, deleted ones included, and until now a returning
 * Member was restored. An erased record cannot be, so its email must not stop the same person
 * from registering again: the unique key moves to `live_email`, which is the email until the
 * record is erased and NULL afterwards. Every row is un-erased when this runs, so the new key
 * accepts exactly what the old one did. `email` keeps a plain index for its lookups.
 *
 * Each statement is guarded: MySQL commits DDL implicitly, so a run that stops half way resumes.
 */
const COLUMNS = ['personal_data_erased_at', 'personal_data_anonymized_at'];

exports.config = { transaction: false };

async function hasIndex(knex, name) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'members' AND INDEX_NAME = ? LIMIT 1`, [name]);
  return rows.length > 0;
}

exports.up = async (knex) => {
  for (const table of ['members', 'staff']) {
    for (const column of COLUMNS) {
      if (!(await knex.schema.hasColumn(table, column))) {
        await knex.raw(`ALTER TABLE ${table} ADD COLUMN ${column} DATETIME NULL`);
      }
    }
  }
  if (!(await knex.schema.hasColumn('members', 'live_email'))) {
    await knex.raw(`ALTER TABLE members ADD COLUMN live_email VARCHAR(255)
      GENERATED ALWAYS AS (IF(personal_data_erased_at IS NULL, email, NULL)) VIRTUAL`);
  }
  if (!(await hasIndex(knex, 'members_live_email_unique'))) {
    await knex.raw('ALTER TABLE members ADD UNIQUE KEY members_live_email_unique (live_email)');
  }
  if (!(await hasIndex(knex, 'members_email_index'))) {
    await knex.raw('ALTER TABLE members ADD KEY members_email_index (email)');
  }
  if (await hasIndex(knex, 'members_email_unique')) {
    await knex.raw('ALTER TABLE members DROP INDEX members_email_unique');
  }
};

exports.down = async (knex) => {
  // Without the marks an erased record would look restorable, and its email could clash.
  for (const table of ['members', 'staff']) {
    if (!(await knex.schema.hasColumn(table, COLUMNS[0]))) continue;
    const [rows] = await knex.raw(`SELECT COUNT(*) AS n FROM ${table} WHERE personal_data_erased_at IS NOT NULL`);
    if (Number(rows[0].n) > 0) {
      throw new Error(`Cannot roll back: ${rows[0].n} ${table} rows have had their personal data erased`);
    }
  }
  if (!(await hasIndex(knex, 'members_email_unique'))) {
    await knex.raw('ALTER TABLE members ADD UNIQUE KEY members_email_unique (email)');
  }
  if (await hasIndex(knex, 'members_email_index')) await knex.raw('ALTER TABLE members DROP INDEX members_email_index');
  if (await hasIndex(knex, 'members_live_email_unique')) {
    await knex.raw('ALTER TABLE members DROP INDEX members_live_email_unique');
  }
  if (await knex.schema.hasColumn('members', 'live_email')) await knex.raw('ALTER TABLE members DROP COLUMN live_email');
  for (const table of ['members', 'staff']) {
    for (const column of COLUMNS) {
      if (await knex.schema.hasColumn(table, column)) await knex.raw(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    }
  }
};
