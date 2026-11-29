/**
 * #3604 stage 1: multilingual Workout Template names.
 *
 * Base Workout Templates (`gym_id IS NULL`) and a gym's own Workout Templates
 * are one table, `workout_templates`, so one junction serves both — exactly the
 * shape migration 210 gave `exercises` (#967), the reference implementation the
 * ticket names: one row per `(workout_template_id, locale)`, `PRIMARY KEY` on the
 * pair, FK `ON DELETE CASCADE`, `KEY (locale, name)` for symmetry with 210.
 *
 * `workout_templates.name` stays the base value: the fallback for a locale with
 * no row, what the routers' own name checks compare (duplicate, resync), and
 * what an edit form submits back. Descriptions are a later stage, as #1419 was
 * for exercises, because this table's `name` is NOT NULL and its replace-all
 * write deletes a locale whose name is blank.
 *
 * Nothing is seeded and nothing is backfilled: an existing template keeps its
 * one name and renders it in every locale until somebody types a translation.
 */
const TABLE = 'workout_template_translations';

/**
 * `name` is COALESCEd with `workout_templates.name` on every localized read, and
 * MySQL raises ER_CANT_AGGREGATE_2COLLATIONS when the two differ — so take the
 * charset and collation from the column we fall back to (migration 210's rule).
 */
async function baseNameCollation(knex) {
  const [rows] = await knex.raw(
    `SELECT CHARACTER_SET_NAME, COLLATION_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'workout_templates'
       AND COLUMN_NAME = 'name'`,
  );
  const col = rows[0];
  if (!col?.COLLATION_NAME) {
    throw new Error('Cannot read workout_templates.name collation — is migration 037 applied?');
  }
  if (!/^[A-Za-z0-9_]+$/.test(col.COLLATION_NAME) || !/^[A-Za-z0-9_]+$/.test(col.CHARACTER_SET_NAME)) {
    throw new Error(`Unexpected charset/collation on workout_templates.name: ${col.CHARACTER_SET_NAME}/${col.COLLATION_NAME}`);
  }
  return col;
}

exports.up = async (knex) => {
  if (await knex.schema.hasTable(TABLE)) return;
  const { CHARACTER_SET_NAME: charset, COLLATION_NAME: collation } = await baseNameCollation(knex);
  // VARCHAR(200) mirrors `workout_templates.name`; `workout_templates.id` is an
  // INT UNSIGNED (knex `increments`, migration 037).
  await knex.raw(`
    CREATE TABLE IF NOT EXISTS ${TABLE} (
      workout_template_id INT UNSIGNED NOT NULL,
      locale      VARCHAR(10)  NOT NULL,
      name        VARCHAR(200) CHARACTER SET ${charset} COLLATE ${collation} NOT NULL,
      created_at  DATETIME     NOT NULL DEFAULT (UTC_TIMESTAMP()),
      modified_at DATETIME     NULL,
      PRIMARY KEY (workout_template_id, locale),
      KEY wtt_locale_name (locale, name),
      CONSTRAINT wtt_workout_template_fk FOREIGN KEY (workout_template_id)
        REFERENCES workout_templates(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}
  `);
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists(TABLE);
};
