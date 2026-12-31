/**
 * #4877 — a Trial Guest is a booking row with no Member.
 *
 * `calendar_event_bookings.member_id` becomes nullable and the row carries the
 * guest's own details, so the guest holds a place in every count that already
 * reads the table, and deleting the row removes everything known about them.
 *
 * `chk_ceb_attendee`: a row belongs to a Member or names a guest, never both and
 * never neither. No row changes: every existing booking has a Member and no guest.
 *
 * `down` deletes the guest rows (they cannot exist without the nullable column).
 */
const TABLE = 'calendar_event_bookings';
const CHECK = 'chk_ceb_attendee';

async function memberIsNullable(knex) {
  const [rows] = await knex.raw(
    `SELECT IS_NULLABLE AS nullable FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${TABLE}' AND COLUMN_NAME = 'member_id'`);
  return rows[0].nullable === 'YES';
}

async function hasCheck(knex) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${TABLE}' AND CONSTRAINT_NAME = '${CHECK}'`);
  return rows.length > 0;
}

const GUEST_COLUMNS = {
  guest_name: 'VARCHAR(255) NULL',
  guest_phone: 'VARCHAR(40) NULL',
  guest_email: 'VARCHAR(255) NULL',
  guest_remarks: 'VARCHAR(1000) NULL',
};

exports.up = async (knex) => {
  if (!(await memberIsNullable(knex))) {
    await knex.raw(`ALTER TABLE ${TABLE} MODIFY COLUMN member_id INT UNSIGNED NULL`);
  }
  for (const [column, type] of Object.entries(GUEST_COLUMNS)) {
    if (!(await knex.schema.hasColumn(TABLE, column))) {
      await knex.raw(`ALTER TABLE ${TABLE} ADD COLUMN ${column} ${type}`);
    }
  }
  if (!(await hasCheck(knex))) {
    await knex.raw(`ALTER TABLE ${TABLE} ADD CONSTRAINT ${CHECK} CHECK ((member_id IS NULL) <> (guest_name IS NULL))`);
  }
};

exports.down = async (knex) => {
  if (await memberIsNullable(knex)) await knex.raw(`DELETE FROM ${TABLE} WHERE member_id IS NULL`);
  if (await hasCheck(knex)) await knex.raw(`ALTER TABLE ${TABLE} DROP CHECK ${CHECK}`);
  for (const column of Object.keys(GUEST_COLUMNS)) {
    if (await knex.schema.hasColumn(TABLE, column)) await knex.raw(`ALTER TABLE ${TABLE} DROP COLUMN ${column}`);
  }
  if (await memberIsNullable(knex)) {
    await knex.raw(`ALTER TABLE ${TABLE} MODIFY COLUMN member_id INT UNSIGNED NOT NULL`);
  }
};
