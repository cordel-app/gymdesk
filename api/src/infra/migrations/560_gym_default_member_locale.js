/**
 * #4218: a gym's Default Language — the preferred language a newly created
 * Member is given when the creation flow names none.
 *
 * Nullable with no backfill: NULL is "not configured", and a member created in
 * such a gym keeps today's behaviour (no preferred language, resolved per
 * request). Existing members are never touched. Which locales exist is the
 * env-configured `SUPPORTED_LOCALES` (#643), judged in
 * `domain/gymLocalization.ts`, so there is no CHECK here (as for
 * `members.preferred_locale`, migration 220).
 */

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('gyms', 'default_member_locale'))) {
    await knex.raw('ALTER TABLE gyms ADD COLUMN default_member_locale VARCHAR(10) NULL');
  }
};

exports.down = async (knex) => {
  if (await knex.schema.hasColumn('gyms', 'default_member_locale')) {
    await knex.raw('ALTER TABLE gyms DROP COLUMN default_member_locale');
  }
};
