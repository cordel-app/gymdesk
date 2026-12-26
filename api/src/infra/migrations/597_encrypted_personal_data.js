/**
 * #4784 — room for the encrypted document number and notes of Members and Staff.
 *
 * The encrypted form is `enc:v1:` + base64 of IV, tag and ciphertext (up to 4 bytes per
 * character), so the columns are widened:
 *   members.nif_nie_passport VARCHAR(20)   → VARCHAR(255)
 *   members.notes            VARCHAR(3000) → TEXT
 *   staff.national_id        VARCHAR(100)  → VARCHAR(600)
 *   staff.notes              TEXT          → MEDIUMTEXT
 * The lengths a person may type are the API's (`PROTECTED_COLUMNS`). `*_hash` is the keyed hash
 * the complete-number search compares; NULL while the value is plain. It has no index: every
 * search is already inside one gym.
 *
 * Schema only: a migration has no access to `PERSONAL_DATA_ENCRYPTION_KEY`. The stored rows are
 * encrypted by `scripts/encrypt-personal-data.ts`, and a plain one keeps working until then.
 *
 * Unlike 588, `up` rebuilds both tables (their types change), blocking writes while each is copied.
 *
 * `down` refuses, before changing anything, while a value is encrypted (in the records or in the
 * audit log: the code before this one would show it as text) or longer than the old columns.
 * Each statement can run again: MySQL commits DDL implicitly.
 */
exports.config = { transaction: false };

const HASHES = [['members', 'nif_nie_passport'], ['staff', 'national_id']];
const HASH_TYPE = 'CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL';

exports.up = async (knex) => {
  await knex.raw('ALTER TABLE members MODIFY COLUMN nif_nie_passport VARCHAR(255) NULL, MODIFY COLUMN notes TEXT NULL');
  await knex.raw('ALTER TABLE staff MODIFY COLUMN national_id VARCHAR(600) NULL, MODIFY COLUMN notes MEDIUMTEXT NULL');
  for (const [table, column] of HASHES) {
    if (!(await knex.schema.hasColumn(table, `${column}_hash`))) {
      await knex.raw(`ALTER TABLE ${table} ADD COLUMN ${column}_hash ${HASH_TYPE}`);
    }
  }
};

exports.down = async (knex) => {
  for (const [table, column] of HASHES) {
    const [rows] = await knex.raw(
      `SELECT COUNT(*) AS n FROM ${table} WHERE ${column} REGEXP '^enc:v[0-9]+:' OR notes REGEXP '^enc:v[0-9]+:'`);
    if (Number(rows[0].n) > 0) {
      throw new Error(`Cannot roll back: ${rows[0].n} ${table} rows hold encrypted personal data`);
    }
  }
  const [audit] = await knex.raw(
    `SELECT COUNT(*) AS n FROM audit_logs
      WHERE entity_type IN ('member', 'staff')
        AND (JSON_UNQUOTE(JSON_EXTRACT(previous_values, '$.notes')) REGEXP '^enc:v[0-9]+:'
          OR JSON_UNQUOTE(JSON_EXTRACT(new_values, '$.notes')) REGEXP '^enc:v[0-9]+:')`);
  if (Number(audit[0].n) > 0) {
    throw new Error(`Cannot roll back: ${audit[0].n} audit entries hold encrypted personal data`);
  }
  const [wide] = await knex.raw(
    `SELECT (SELECT COUNT(*) FROM members WHERE CHAR_LENGTH(nif_nie_passport) > 20 OR CHAR_LENGTH(notes) > 3000)
          + (SELECT COUNT(*) FROM staff WHERE CHAR_LENGTH(national_id) > 100 OR LENGTH(notes) > 65535) AS n`);
  if (Number(wide[0].n) > 0) {
    throw new Error(`Cannot roll back: ${wide[0].n} rows hold values longer than the old columns`);
  }
  for (const [table, column] of HASHES) {
    if (await knex.schema.hasColumn(table, `${column}_hash`)) {
      await knex.raw(`ALTER TABLE ${table} DROP COLUMN ${column}_hash`);
    }
  }
  await knex.raw('ALTER TABLE members MODIFY COLUMN nif_nie_passport VARCHAR(20) NULL, MODIFY COLUMN notes VARCHAR(3000) NULL');
  await knex.raw('ALTER TABLE staff MODIFY COLUMN national_id VARCHAR(100) NULL, MODIFY COLUMN notes TEXT NULL');
};
