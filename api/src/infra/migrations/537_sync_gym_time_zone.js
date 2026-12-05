/**
 * #3951: one time zone per gym.
 *
 * `gyms` carries two IANA zone columns: `timezone` (migration 107), which the schedule
 * engine, the recurring slots and the pre-booking horizon read, and `time_zone` (migration
 * 240), the gym's configured Time & Localization setting, which every screen formats with
 * and which an offset-less event time is now read in. Nothing kept them in step, so a gym
 * that changed its setting kept materializing occurrences in the old zone.
 *
 * `time_zone` is the configured one, so `timezone` takes its value wherever they differ.
 * From now on `PUT /system/localization` writes both. Data only, idempotent; no event row
 * is touched (an occurrence already materialized keeps the instant it was given).
 */
exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('gyms', 'timezone'))) return;
  if (!(await knex.schema.hasColumn('gyms', 'time_zone'))) return;
  await knex.raw('UPDATE gyms SET timezone = time_zone WHERE timezone <> time_zone');
};

// The previous `timezone` values are not recoverable, and leaving them in step is harmless.
exports.down = async () => {};
