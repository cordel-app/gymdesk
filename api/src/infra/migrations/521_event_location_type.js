/**
 * #3742 — an Activity, and every Calendar Event, is held at a physical Center
 * or Online.
 *
 * `location_type` is `physical` (every existing row: nothing changes for an
 * Activity or event that exists today) or `online`. An Online row holds no
 * Space; the Center stays, because an event is still scoped to a Center
 * (the Calendar's filter, `resolveCenterId()`).
 *
 * The accepted set lives in `api/src/domain/eventLocation.ts` and is enforced
 * by the routers rather than a CHECK: `ADD CONSTRAINT` rebuilds the table
 * (ALGORITHM=COPY), and `calendar_events` is the largest table the calendar
 * has, while `ADD COLUMN ... DEFAULT` is instant.
 */
exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('activity_types', 'location_type'))) {
    await knex.raw(
      "ALTER TABLE activity_types ADD COLUMN location_type VARCHAR(16) NOT NULL DEFAULT 'physical' AFTER default_center_id",
    );
  }
  if (!(await knex.schema.hasColumn('calendar_events', 'location_type'))) {
    await knex.raw(
      "ALTER TABLE calendar_events ADD COLUMN location_type VARCHAR(16) NOT NULL DEFAULT 'physical' AFTER space_id",
    );
  }
};

exports.down = async (knex) => {
  if (await knex.schema.hasColumn('calendar_events', 'location_type')) {
    await knex.raw('ALTER TABLE calendar_events DROP COLUMN location_type');
  }
  if (await knex.schema.hasColumn('activity_types', 'location_type')) {
    await knex.raw('ALTER TABLE activity_types DROP COLUMN location_type');
  }
};
