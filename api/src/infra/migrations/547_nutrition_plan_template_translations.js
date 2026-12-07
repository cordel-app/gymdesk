/**
 * #4014 stage 1: multilingual Nutrition Plan Template names, descriptions and
 * member notes.
 *
 * Base Nutrition Plan Templates (`gym_id IS NULL`) and a gym's own share one
 * table, `nutrition_plan_templates`, so one junction per field serves both —
 * migrations 544 and 545's shape for Training Plan Templates (#4011), one
 * template kind over: one row per `(nutrition_plan_template_id, locale)`,
 * `PRIMARY KEY` on the pair, FK `ON DELETE CASCADE`. Three tables because the
 * name table's `name` is NOT NULL and its replace-all write drops a locale whose
 * name is blank (#1419's reason), while a description or a note may be blank.
 *
 * `nutrition_plan_templates.name` / `.description` / `.member_notes` (migration
 * 491) stay the base value and the fallback. Nothing is seeded or backfilled.
 */
const TABLE = 'nutrition_plan_templates';
const NAMES = 'nutrition_plan_template_translations';
const DESCRIPTIONS = 'nutrition_plan_template_description_translations';
const NOTES = 'nutrition_plan_template_member_notes_translations';

/** The charset and collation of the column a translation is COALESCEd with (migration 210's rule). */
async function columnCollation(knex, column) {
  const [rows] = await knex.raw(
    `SELECT CHARACTER_SET_NAME, COLLATION_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [TABLE, column],
  );
  const col = rows[0];
  if (!col?.COLLATION_NAME) {
    throw new Error(`Cannot read ${TABLE}.${column} collation — are migrations 071 and 491 applied?`);
  }
  if (!/^[A-Za-z0-9_]+$/.test(col.COLLATION_NAME) || !/^[A-Za-z0-9_]+$/.test(col.CHARACTER_SET_NAME)) {
    throw new Error(`Unexpected charset/collation on ${TABLE}.${column}: ${col.CHARACTER_SET_NAME}/${col.COLLATION_NAME}`);
  }
  return col;
}

exports.up = async (knex) => {
  // `nutrition_plan_templates.id` is an INT UNSIGNED (knex `increments`, migration 071)
  // and `name` a VARCHAR(255).
  if (!(await knex.schema.hasTable(NAMES))) {
    const { CHARACTER_SET_NAME: charset, COLLATION_NAME: collation } = await columnCollation(knex, 'name');
    await knex.raw(`
      CREATE TABLE IF NOT EXISTS ${NAMES} (
        nutrition_plan_template_id INT UNSIGNED NOT NULL,
        locale      VARCHAR(10)  NOT NULL,
        name        VARCHAR(255) CHARACTER SET ${charset} COLLATE ${collation} NOT NULL,
        created_at  DATETIME     NOT NULL DEFAULT (UTC_TIMESTAMP()),
        modified_at DATETIME     NULL,
        PRIMARY KEY (nutrition_plan_template_id, locale),
        KEY nptt_locale_name (locale, name),
        CONSTRAINT nptt_template_fk FOREIGN KEY (nutrition_plan_template_id)
          REFERENCES ${TABLE}(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}
    `);
  }
  if (!(await knex.schema.hasTable(DESCRIPTIONS))) {
    const { CHARACTER_SET_NAME: charset, COLLATION_NAME: collation } = await columnCollation(knex, 'description');
    await knex.raw(`
      CREATE TABLE IF NOT EXISTS ${DESCRIPTIONS} (
        nutrition_plan_template_id INT UNSIGNED NOT NULL,
        locale      VARCHAR(10) NOT NULL,
        description TEXT        CHARACTER SET ${charset} COLLATE ${collation} NULL,
        created_at  DATETIME    NOT NULL DEFAULT (UTC_TIMESTAMP()),
        modified_at DATETIME    NULL,
        PRIMARY KEY (nutrition_plan_template_id, locale),
        CONSTRAINT nptdt_template_fk FOREIGN KEY (nutrition_plan_template_id)
          REFERENCES ${TABLE}(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}
    `);
  }
  if (!(await knex.schema.hasTable(NOTES))) {
    const { CHARACTER_SET_NAME: charset, COLLATION_NAME: collation } = await columnCollation(knex, 'member_notes');
    await knex.raw(`
      CREATE TABLE IF NOT EXISTS ${NOTES} (
        nutrition_plan_template_id INT UNSIGNED NOT NULL,
        locale       VARCHAR(10) NOT NULL,
        member_notes TEXT        CHARACTER SET ${charset} COLLATE ${collation} NULL,
        created_at   DATETIME    NOT NULL DEFAULT (UTC_TIMESTAMP()),
        modified_at  DATETIME    NULL,
        PRIMARY KEY (nutrition_plan_template_id, locale),
        CONSTRAINT nptmnt_template_fk FOREIGN KEY (nutrition_plan_template_id)
          REFERENCES ${TABLE}(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}
    `);
  }
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists(NOTES);
  await knex.schema.dropTableIfExists(DESCRIPTIONS);
  await knex.schema.dropTableIfExists(NAMES);
};
