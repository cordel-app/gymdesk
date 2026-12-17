/**
 * #4580 — a gym's Application Modules (Training, Nutrition, Calendar, Bookings,
 * Products, Goals), switched on or off from Cordel → Gyms → [Gym] → Modules.
 *
 * `gyms.disabled_modules` is a JSON array of the module keys that are off
 * (`api/src/domain/gymModules.ts` is the list). NULL means every module is on,
 * which is what every existing gym had, so the column is added with no backfill
 * and no gym's behaviour changes.
 *
 * Guarded so a retry after a partial failure resumes (MySQL DDL is not
 * transactional).
 */

async function columnExists(knex) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'gyms' AND COLUMN_NAME = 'disabled_modules'`,
  );
  return rows.length > 0;
}

exports.up = async function up(knex) {
  if (!(await columnExists(knex))) {
    await knex.raw('ALTER TABLE gyms ADD COLUMN disabled_modules JSON NULL');
  }
};

exports.down = async function down(knex) {
  if (await columnExists(knex)) {
    await knex.raw('ALTER TABLE gyms DROP COLUMN disabled_modules');
  }
};
