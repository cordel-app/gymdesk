/**
 * #4011 stage 1: multilingual Training Plan Template names and descriptions.
 *
 * Base Training Plan Templates (`gym_id IS NULL`) and a gym's own share one
 * table, `training_plan_templates`, so one junction per field serves both —
 * migrations 502 and 504's shape for Workout Templates (#3604), one table over:
 * one row per `(training_plan_template_id, locale)`, `PRIMARY KEY` on the pair,
 * FK `ON DELETE CASCADE`. Names and descriptions are two tables because the
 * name table's `name` is NOT NULL and its replace-all write drops a locale whose
 * name is blank (#1419's reason).
 *
 * `training_plan_templates.name` / `.description` stay the base value and the
 * fallback. Nothing is seeded or backfilled.
 */
const NAMES = 'training_plan_template_translations';
const DESCRIPTIONS = 'training_plan_template_description_translations';

/** The charset and collation of the column a translation is COALESCEd with (migration 210's rule). */
async function columnCollation(knex, column) {
  const [rows] = await knex.raw(
    `SELECT CHARACTER_SET_NAME, COLLATION_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'training_plan_templates'
       AND COLUMN_NAME = ?`,
    [column],
  );
  const col = rows[0];
  if (!col?.COLLATION_NAME) {
    throw new Error(`Cannot read training_plan_templates.${column} collation — is migration 038 applied?`);
  }
  if (!/^[A-Za-z0-9_]+$/.test(col.COLLATION_NAME) || !/^[A-Za-z0-9_]+$/.test(col.CHARACTER_SET_NAME)) {
    throw new Error(`Unexpected charset/collation on training_plan_templates.${column}: ${col.CHARACTER_SET_NAME}/${col.COLLATION_NAME}`);
  }
  return col;
}

exports.up = async (knex) => {
  // `training_plan_templates.id` is an INT UNSIGNED (knex `increments`, migration 038)
  // and `name` a VARCHAR(200).
  if (!(await knex.schema.hasTable(NAMES))) {
    const { CHARACTER_SET_NAME: charset, COLLATION_NAME: collation } = await columnCollation(knex, 'name');
    await knex.raw(`
      CREATE TABLE IF NOT EXISTS ${NAMES} (
        training_plan_template_id INT UNSIGNED NOT NULL,
        locale      VARCHAR(10)  NOT NULL,
        name        VARCHAR(200) CHARACTER SET ${charset} COLLATE ${collation} NOT NULL,
        created_at  DATETIME     NOT NULL DEFAULT (UTC_TIMESTAMP()),
        modified_at DATETIME     NULL,
        PRIMARY KEY (training_plan_template_id, locale),
        KEY tptt_locale_name (locale, name),
        CONSTRAINT tptt_template_fk FOREIGN KEY (training_plan_template_id)
          REFERENCES training_plan_templates(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}
    `);
  }
  if (!(await knex.schema.hasTable(DESCRIPTIONS))) {
    const { CHARACTER_SET_NAME: charset, COLLATION_NAME: collation } = await columnCollation(knex, 'description');
    await knex.raw(`
      CREATE TABLE IF NOT EXISTS ${DESCRIPTIONS} (
        training_plan_template_id INT UNSIGNED NOT NULL,
        locale      VARCHAR(10) NOT NULL,
        description TEXT        CHARACTER SET ${charset} COLLATE ${collation} NULL,
        created_at  DATETIME    NOT NULL DEFAULT (UTC_TIMESTAMP()),
        modified_at DATETIME    NULL,
        PRIMARY KEY (training_plan_template_id, locale),
        CONSTRAINT tptdt_template_fk FOREIGN KEY (training_plan_template_id)
          REFERENCES training_plan_templates(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}
    `);
  }
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists(DESCRIPTIONS);
  await knex.schema.dropTableIfExists(NAMES);
};
