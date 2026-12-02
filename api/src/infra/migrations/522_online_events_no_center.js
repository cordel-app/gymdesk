/**
 * #3742 stage 2 — an Online Activity or Calendar Event holds no physical
 * location: no Space (migration 521's rule) and no Center either. The routers
 * and the schedule engine now write `NULL` for both on every Online row
 * (`api/src/domain/eventLocation.ts`); this clears the Center the rows written
 * Online between migration 521 and this stage still carry.
 *
 * Data only, guarded on the column 521 added. `down` is a no-op: the Center a
 * row held while Online is not something to restore.
 */
exports.up = async (knex) => {
  if (await knex.schema.hasColumn('activity_types', 'location_type')) {
    await knex.raw(
      "UPDATE activity_types SET default_center_id = NULL WHERE location_type = 'online' AND default_center_id IS NOT NULL",
    );
  }
  if (await knex.schema.hasColumn('calendar_events', 'location_type')) {
    await knex.raw(
      "UPDATE calendar_events SET center_id = NULL WHERE location_type = 'online' AND center_id IS NOT NULL",
    );
  }
};

exports.down = async () => {};
