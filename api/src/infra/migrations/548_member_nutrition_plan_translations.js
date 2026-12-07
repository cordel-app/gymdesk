/**
 * #4014 stage 2: multilingual Assigned Nutrition Plan names, descriptions and
 * member notes.
 *
 * An Assigned Nutrition Plan is the member's copy of a Nutrition Plan Template,
 * so its translations are migration 547's three junctions one table over —
 * migration 546's shape for Assigned Training Plans (#4011 stage 3): one row
 * per `(member_nutrition_plan_id, locale)`, `PRIMARY KEY` on the pair, FK
 * `ON DELETE CASCADE`. Three tables because the name table's `name` is NOT
 * NULL and its replace-all write drops a locale whose name is blank (#1419's
 * reason), while a description or a note may be blank.
 *
 * `member_nutrition_plans.name` / `.description` / `.member_notes` (migrations
 * 105 and 491) stay the base value and the fallback. Nothing is seeded or
 * backfilled: a plan assigned before this migration has no translations.
 */
const TABLE = 'member_nutrition_plans';
const NAMES = 'member_nutrition_plan_translations';
const DESCRIPTIONS = 'member_nutrition_plan_description_translations';
const NOTES = 'member_nutrition_plan_member_notes_translations';

/** The charset and collation of the column a translation is COALESCEd with (migration 210's rule). */
async function columnCollation(knex, column) {
  const [rows] = await knex.raw(
    `SELECT CHARACTER_SET_NAME, COLLATION_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [TABLE, column],
  );
  const col = rows[0];
  if (!col?.COLLATION_NAME) {
    throw new Error(`Cannot read ${TABLE}.${column} collation — are migrations 105 and 491 applied?`);
  }
  if (!/^[A-Za-z0-9_]+$/.test(col.COLLATION_NAME) || !/^[A-Za-z0-9_]+$/.test(col.CHARACTER_SET_NAME)) {
    throw new Error(`Unexpected charset/collation on ${TABLE}.${column}: ${col.CHARACTER_SET_NAME}/${col.COLLATION_NAME}`);
  }
  return col;
}

exports.up = async (knex) => {
  // `member_nutrition_plans.id` is an INT UNSIGNED (migration 105)
  // and `name` a VARCHAR(255).
  if (!(await knex.schema.hasTable(NAMES))) {
    const { CHARACTER_SET_NAME: charset, COLLATION_NAME: collation } = await columnCollation(knex, 'name');
    await knex.raw(`
      CREATE TABLE IF NOT EXISTS ${NAMES} (
        member_nutrition_plan_id INT UNSIGNED NOT NULL,
        locale      VARCHAR(10)  NOT NULL,
        name        VARCHAR(255) CHARACTER SET ${charset} COLLATE ${collation} NOT NULL,
        created_at  DATETIME     NOT NULL DEFAULT (UTC_TIMESTAMP()),
        modified_at DATETIME     NULL,
        PRIMARY KEY (member_nutrition_plan_id, locale),
        KEY mnpt_locale_name (locale, name),
        CONSTRAINT mnpt_plan_fk FOREIGN KEY (member_nutrition_plan_id)
          REFERENCES ${TABLE}(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}
    `);
  }
  if (!(await knex.schema.hasTable(DESCRIPTIONS))) {
    const { CHARACTER_SET_NAME: charset, COLLATION_NAME: collation } = await columnCollation(knex, 'description');
    await knex.raw(`
      CREATE TABLE IF NOT EXISTS ${DESCRIPTIONS} (
        member_nutrition_plan_id INT UNSIGNED NOT NULL,
        locale      VARCHAR(10) NOT NULL,
        description TEXT        CHARACTER SET ${charset} COLLATE ${collation} NULL,
        created_at  DATETIME    NOT NULL DEFAULT (UTC_TIMESTAMP()),
        modified_at DATETIME    NULL,
        PRIMARY KEY (member_nutrition_plan_id, locale),
        CONSTRAINT mnpdt_plan_fk FOREIGN KEY (member_nutrition_plan_id)
          REFERENCES ${TABLE}(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}
    `);
  }
  if (!(await knex.schema.hasTable(NOTES))) {
    const { CHARACTER_SET_NAME: charset, COLLATION_NAME: collation } = await columnCollation(knex, 'member_notes');
    await knex.raw(`
      CREATE TABLE IF NOT EXISTS ${NOTES} (
        member_nutrition_plan_id INT UNSIGNED NOT NULL,
        locale       VARCHAR(10) NOT NULL,
        member_notes TEXT        CHARACTER SET ${charset} COLLATE ${collation} NULL,
        created_at   DATETIME    NOT NULL DEFAULT (UTC_TIMESTAMP()),
        modified_at  DATETIME    NULL,
        PRIMARY KEY (member_nutrition_plan_id, locale),
        CONSTRAINT mnpmnt_plan_fk FOREIGN KEY (member_nutrition_plan_id)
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
