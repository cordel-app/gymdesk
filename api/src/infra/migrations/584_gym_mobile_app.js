/**
 * #4629 — a gym's own native app (stage 2 of docs/mobile-app.md).
 *
 * - `gyms.mobile_app_id` VARCHAR(155) NULL: the Bundle ID / package name of the
 *   gym's own app. UNIQUE, so one app belongs to at most one gym; MySQL allows
 *   any number of NULLs, which is what every existing gym holds.
 * - `gyms.mobile_app_scheme` VARCHAR(64) NULL: that app's custom URL scheme,
 *   for the Members App's "Open in the app" on an invitation.
 *
 * The index uses the column's default (case-insensitive) collation: two app ids
 * differing only by case are one app here, a 409 rather than two gyms.
 *
 * No backfill: no gym has an app of its own yet. No CHECK: the formats are
 * judged by `domain/gymMobileApp.ts` (an `ADD CONSTRAINT` would rebuild `gyms`
 * under ALGORITHM=COPY for a rule the writer already enforces).
 */
exports.up = async function up(knex) {
  // Column and index in one statement: MySQL applies both or neither, so a
  // re-run never finds the column without its uniqueness.
  if (!(await knex.schema.hasColumn('gyms', 'mobile_app_id'))) {
    await knex.raw(`ALTER TABLE gyms
      ADD COLUMN mobile_app_id VARCHAR(155) NULL,
      ADD UNIQUE INDEX gyms_mobile_app_id_unique (mobile_app_id)`);
  }
  if (!(await knex.schema.hasColumn('gyms', 'mobile_app_scheme'))) {
    await knex.raw('ALTER TABLE gyms ADD COLUMN mobile_app_scheme VARCHAR(64) NULL');
  }
};

exports.down = async function down(knex) {
  if (await knex.schema.hasColumn('gyms', 'mobile_app_scheme')) {
    await knex.raw('ALTER TABLE gyms DROP COLUMN mobile_app_scheme');
  }
  if (await knex.schema.hasColumn('gyms', 'mobile_app_id')) {
    await knex.raw('ALTER TABLE gyms DROP INDEX gyms_mobile_app_id_unique');
    await knex.raw('ALTER TABLE gyms DROP COLUMN mobile_app_id');
  }
};
