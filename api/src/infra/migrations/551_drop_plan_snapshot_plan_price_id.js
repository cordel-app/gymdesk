/**
 * #4078 — drop `plan_snapshots.plan_price_id`.
 *
 * The column recorded which `membership_plan_prices` row an assignment's fee
 * was taken from. It was written (Draft creation, *Apply new price to assigned
 * plans*, snapshot copies) and projected through the assignment configuration
 * overlay, but no code path read it to decide anything: the regular fee comes
 * from `membership_fee_price`, the Plan's price window and `base_price`
 * (`regularMembershipFee()`), and a reprice is decided from the live price
 * rows. The audit is on #3891 and #4078.
 *
 * No data is moved: the value only named a price row, whose price is already
 * frozen on the snapshot as `membership_fee_price` / `base_price`.
 *
 * `down()` re-adds the column, its FK and index, empty.
 *
 * Every step is guarded so a retry after a partial failure resumes (MySQL DDL
 * is not transactional).
 */

async function columnExists(knex) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'plan_snapshots' AND COLUMN_NAME = 'plan_price_id'`,
  );
  return rows.length > 0;
}

async function fkExists(knex) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.TABLE_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'plan_snapshots'
        AND CONSTRAINT_NAME = 'plan_snapshots_price_fk' AND CONSTRAINT_TYPE = 'FOREIGN KEY'`,
  );
  return rows.length > 0;
}

async function indexExists(knex) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'plan_snapshots' AND INDEX_NAME = 'plan_snapshots_price_fk'`,
  );
  return rows.length > 0;
}

exports.up = async function up(knex) {
  if (await fkExists(knex)) {
    await knex.raw('ALTER TABLE plan_snapshots DROP FOREIGN KEY plan_snapshots_price_fk');
  }
  if (await indexExists(knex)) {
    await knex.raw('ALTER TABLE plan_snapshots DROP INDEX plan_snapshots_price_fk');
  }
  if (await columnExists(knex)) {
    await knex.raw('ALTER TABLE plan_snapshots DROP COLUMN plan_price_id');
  }
};

exports.down = async function down(knex) {
  if (!(await columnExists(knex))) {
    await knex.raw('ALTER TABLE plan_snapshots ADD COLUMN plan_price_id INT UNSIGNED NULL AFTER schedule_id');
  }
  if (!(await indexExists(knex))) {
    await knex.raw('ALTER TABLE plan_snapshots ADD INDEX plan_snapshots_price_fk (plan_price_id)');
  }
  if (!(await fkExists(knex))) {
    await knex.raw(
      `ALTER TABLE plan_snapshots ADD CONSTRAINT plan_snapshots_price_fk
         FOREIGN KEY (plan_price_id) REFERENCES membership_plan_prices (id) ON DELETE SET NULL`,
    );
  }
};
