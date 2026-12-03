/**
 * #3833: a Calendar Event carries its own intensity.
 *
 * `calendar_events.intensity_level` (1..5, NULL = not set) is copied from the
 * Activity when an occurrence is created and may then be edited on that one
 * occurrence without touching the Activity. The Activity's *Apply to future
 * events* overwrites it on every future occurrence.
 *
 * Existing occurrences of an Activity take the Activity's current intensity once,
 * so every event reads what its Activity says today; a standalone event (no
 * Activity) stays NULL. No CHECK: `ADD CONSTRAINT` would rebuild this large
 * table under ALGORITHM=COPY, and `parseEventIntensityInput()`
 * (`domain/eventIntensity.ts`) is the one place a value is judged, as
 * `activity_types.intensity_level` has always been judged by its router.
 */
exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('calendar_events', 'intensity_level'))) {
    await knex.raw(
      'ALTER TABLE calendar_events ADD COLUMN intensity_level TINYINT UNSIGNED NULL AFTER capacity',
    );
  }
  await knex.raw(
    `UPDATE calendar_events ce
       JOIN activity_types at ON at.id = ce.activity_type_id
        SET ce.intensity_level = at.intensity_level
      WHERE ce.intensity_level IS NULL AND at.intensity_level IS NOT NULL`,
  );
};

exports.down = async (knex) => {
  if (await knex.schema.hasColumn('calendar_events', 'intensity_level')) {
    await knex.raw('ALTER TABLE calendar_events DROP COLUMN intensity_level');
  }
};
