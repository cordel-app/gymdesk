/**
 * #3739: a Staff member's Assigned Centers take the bulk communication picker's
 * shape. `staff.all_centers` assigns them to every center of the gym, centers
 * created later included, with no `staff_centers` rows (the rows are cleared when
 * the mode is chosen, as a Membership Plan's dynamic center modes keep none,
 * #2383); `staff.online_access` assigns them to Online (remote services), which is
 * not a `centers` row and combines with either center choice. Both default to 0,
 * so every existing staff member keeps exactly the specific centers they hold.
 * Booleans, no CHECK (a CHECK would rebuild the table under ALGORITHM=COPY for
 * nothing a TINYINT(1) cannot already say). Re-entrant.
 */
const hasColumn = async (knex, column) => {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'staff' AND COLUMN_NAME = ? LIMIT 1`, [column]);
  return rows.length > 0;
};

exports.up = async (knex) => {
  if (!(await hasColumn(knex, 'all_centers'))) {
    await knex.raw('ALTER TABLE staff ADD COLUMN all_centers TINYINT(1) NOT NULL DEFAULT 0');
  }
  if (!(await hasColumn(knex, 'online_access'))) {
    await knex.raw('ALTER TABLE staff ADD COLUMN online_access TINYINT(1) NOT NULL DEFAULT 0');
  }
};

exports.down = async (knex) => {
  if (await hasColumn(knex, 'online_access')) await knex.raw('ALTER TABLE staff DROP COLUMN online_access');
  if (await hasColumn(knex, 'all_centers')) await knex.raw('ALTER TABLE staff DROP COLUMN all_centers');
};
