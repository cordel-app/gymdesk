/**
 * #3604 stage 2 (migration 504): multilingual Workout Template descriptions.
 *
 * The sibling of migration 502's `workout_template_translations`, exactly as
 * migration 275 (#1419) is the sibling of 210 for exercises: that table's
 * `name` is NOT NULL and its replace-all write deletes a locale whose name is
 * blank, so a description lives in a table of its own. One row per
 * `(workout_template_id, locale)`, FK `ON DELETE CASCADE`. Base Workout
 * Templates (`gym_id IS NULL`) and a gym's own share `workout_templates`, so one
 * junction serves both.
 *
 * `workout_templates.description` stays the base value and the fallback (a
 * blank translated value falls back to it on read). Nothing is seeded or
 * backfilled. `notes` is not translated: it is staff guidance, not content a
 * member reads.
 */
const TABLE = 'workout_template_description_translations';

/** Take the charset and collation of the column we COALESCE with (migration 210's rule). */
async function baseDescriptionCollation(knex) {
  const [rows] = await knex.raw(
    `SELECT CHARACTER_SET_NAME, COLLATION_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'workout_templates'
       AND COLUMN_NAME = 'description'`,
  );
  const col = rows[0];
  if (!col?.COLLATION_NAME) {
    throw new Error('Cannot read workout_templates.description collation — is migration 037 applied?');
  }
  if (!/^[A-Za-z0-9_]+$/.test(col.COLLATION_NAME) || !/^[A-Za-z0-9_]+$/.test(col.CHARACTER_SET_NAME)) {
    throw new Error(`Unexpected charset/collation on workout_templates.description: ${col.CHARACTER_SET_NAME}/${col.COLLATION_NAME}`);
  }
  return col;
}

exports.up = async (knex) => {
  if (await knex.schema.hasTable(TABLE)) return;
  const { CHARACTER_SET_NAME: charset, COLLATION_NAME: collation } = await baseDescriptionCollation(knex);
  // `workout_templates.id` is an INT UNSIGNED (knex `increments`, migration 037)
  // and `description` a TEXT.
  await knex.raw(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      workout_template_id INT UNSIGNED NOT NULL,
      locale      VARCHAR(10) NOT NULL,
      description TEXT        CHARACTER SET ${charset} COLLATE ${collation} NULL,
      created_at  DATETIME    NOT NULL DEFAULT (UTC_TIMESTAMP()),
      modified_at DATETIME    NULL,
      PRIMARY KEY (workout_template_id, locale),
      CONSTRAINT wtdt_workout_template_fk FOREIGN KEY (workout_template_id)
        REFERENCES workout_templates(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}
  `);
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists(TABLE);
};
