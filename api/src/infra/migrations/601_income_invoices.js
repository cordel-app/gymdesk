/**
 * #4828 stage 2 — Finance → Income → Invoices.
 *
 * `payments.invoices` is the section's own feature flag, seeded on: the list only
 * shows invoices the gym has already issued. It sits under `payments` (Income), so
 * turning the group off turns it off too.
 *
 * `invoices_gym_issued_idx` serves the list: one gym's invoices, newest first, with
 * an optional range of issue dates. Repeatable (guarded).
 */
const INDEX = 'invoices_gym_issued_idx';

const hasIndex = async (knex) => {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'invoices' AND INDEX_NAME = ? LIMIT 1`, [INDEX]);
  return rows.length > 0;
};

exports.up = async (knex) => {
  await knex.raw(
    "INSERT IGNORE INTO feature_flags (feature_key, enabled, modified_at) VALUES ('payments.invoices', 1, UTC_TIMESTAMP())");
  if (!(await hasIndex(knex))) {
    await knex.raw(`ALTER TABLE invoices ADD INDEX ${INDEX} (gym_id, issued_at)`);
  }
};

exports.down = async (knex) => {
  if (await hasIndex(knex)) await knex.raw(`ALTER TABLE invoices DROP INDEX ${INDEX}`);
  await knex('feature_flags').where({ feature_key: 'payments.invoices' }).del();
};
