/**
 * #3604 stage 4: an assigned Workout carries its name and description in every
 * supported language.
 *
 * A Workout is the member's own copy of a Workout Template's content (#39's
 * clone-on-assignment), so it gets the same two junctions migrations 502 and
 * 504 gave `workout_templates`: one row per `(workout_id, locale)`, FK
 * `ON DELETE CASCADE`, and 502's `KEY (locale, name)` on the name table.
 * `workouts.name` / `workouts.description` stay the base value and the
 * fallback. The application (`domain/workoutTranslations.ts`) copies a
 * template's rows onto the Workout assigned from it; nothing existing is
 * backfilled, so a Workout assigned before this keeps its one name and renders
 * it in every locale.
 */
const NAMES = 'workout_translations';
const DESCRIPTIONS = 'workout_description_translations';

/** The charset/collation of the column a translation is COALESCEd with (migration 210's rule). */
async function columnCollation(knex, column) {
  const [rows] = await knex.raw(
    `SELECT CHARACTER_SET_NAME, COLLATION_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'workouts' AND COLUMN_NAME = ?`,
    [column],
  );
  const col = rows[0];
  if (!col?.COLLATION_NAME) {
    throw new Error(`Cannot read workouts.${column} collation — is migration 039 applied?`);
  }
  if (!/^[A-Za-z0-9_]+$/.test(col.COLLATION_NAME) || !/^[A-Za-z0-9_]+$/.test(col.CHARACTER_SET_NAME)) {
    throw new Error(`Unexpected charset/collation on workouts.${column}: ${col.CHARACTER_SET_NAME}/${col.COLLATION_NAME}`);
  }
  return col;
}

exports.up = async (knex) => {
  // `workouts.id` is an INT UNSIGNED (knex `increments`, migration 039),
  // `name` a VARCHAR(200) and `description` a TEXT.
  if (!(await knex.schema.hasTable(NAMES))) {
    const { CHARACTER_SET_NAME: charset, COLLATION_NAME: collation } = await columnCollation(knex, 'name');
    await knex.raw(`
      CREATE TABLE IF NOT EXISTS ${NAMES} (
        workout_id  INT UNSIGNED NOT NULL,
        locale      VARCHAR(10)  NOT NULL,
        name        VARCHAR(200) CHARACTER SET ${charset} COLLATE ${collation} NOT NULL,
        created_at  DATETIME     NOT NULL DEFAULT (UTC_TIMESTAMP()),
        modified_at DATETIME     NULL,
        PRIMARY KEY (workout_id, locale),
        KEY wkt_locale_name (locale, name),
        CONSTRAINT wkt_workout_fk FOREIGN KEY (workout_id)
          REFERENCES workouts(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}
    `);
  }
  if (!(await knex.schema.hasTable(DESCRIPTIONS))) {
    const { CHARACTER_SET_NAME: charset, COLLATION_NAME: collation } = await columnCollation(knex, 'description');
    await knex.raw(`
      CREATE TABLE IF NOT EXISTS ${DESCRIPTIONS} (
        workout_id  INT UNSIGNED NOT NULL,
        locale      VARCHAR(10) NOT NULL,
        description TEXT        CHARACTER SET ${charset} COLLATE ${collation} NULL,
        created_at  DATETIME    NOT NULL DEFAULT (UTC_TIMESTAMP()),
        modified_at DATETIME    NULL,
        PRIMARY KEY (workout_id, locale),
        CONSTRAINT wkdt_workout_fk FOREIGN KEY (workout_id)
          REFERENCES workouts(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}
    `);
  }
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists(DESCRIPTIONS);
  await knex.schema.dropTableIfExists(NAMES);
};
