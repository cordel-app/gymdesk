/**
 * #4011 stage 3: an Assigned Training Plan's name, description and Member Notes
 * in every language.
 *
 * An Assigned Training Plan (`training_plans`) is the member's copy of a
 * Training Plan Template, so it takes the template's three fields one table
 * over — migrations 544 and 545's shape:
 *
 * - `training_plans.member_notes` (TEXT NULL, no default, no backfill: every
 *   existing plan has none), the template's column of #4011 stage 2;
 * - `training_plan_translations` (name), `training_plan_description_translations`
 *   and `training_plan_member_notes_translations`: one row per
 *   `(training_plan_id, locale)`, `PRIMARY KEY` on the pair, FK `ON DELETE
 *   CASCADE`. The plan's own columns stay the base value and the fallback.
 *
 * Nothing is seeded or backfilled: a plan assigned before this stage keeps its
 * base text and has no translations. TEXT is added in place (ALGORITHM=INPLACE
 * on MySQL 8).
 */
const TABLE = 'training_plans';
const NAMES = 'training_plan_translations';
const DESCRIPTIONS = 'training_plan_description_translations';
const NOTES = 'training_plan_member_notes_translations';

/** The charset and collation of the column a translation is COALESCEd with (migration 210's rule). */
async function columnCollation(knex, column) {
  const [rows] = await knex.raw(
    `SELECT CHARACTER_SET_NAME, COLLATION_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [TABLE, column],
  );
  const col = rows[0];
  if (!col?.COLLATION_NAME) {
    throw new Error(`Cannot read ${TABLE}.${column} collation`);
  }
  if (!/^[A-Za-z0-9_]+$/.test(col.COLLATION_NAME) || !/^[A-Za-z0-9_]+$/.test(col.CHARACTER_SET_NAME)) {
    throw new Error(`Unexpected charset/collation on ${TABLE}.${column}: ${col.CHARACTER_SET_NAME}/${col.COLLATION_NAME}`);
  }
  return col;
}

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn(TABLE, 'member_notes'))) {
    await knex.raw(`ALTER TABLE ${TABLE} ADD COLUMN member_notes TEXT NULL AFTER description`);
  }
  // `training_plans.id` is an INT UNSIGNED (knex `increments`, migration 039) and
  // `name` a VARCHAR(200).
  if (!(await knex.schema.hasTable(NAMES))) {
    const { CHARACTER_SET_NAME: charset, COLLATION_NAME: collation } = await columnCollation(knex, 'name');
    await knex.raw(`
      CREATE TABLE IF NOT EXISTS ${NAMES} (
        training_plan_id INT UNSIGNED NOT NULL,
        locale      VARCHAR(10)  NOT NULL,
        name        VARCHAR(200) CHARACTER SET ${charset} COLLATE ${collation} NOT NULL,
        created_at  DATETIME     NOT NULL DEFAULT (UTC_TIMESTAMP()),
        modified_at DATETIME     NULL,
        PRIMARY KEY (training_plan_id, locale),
        CONSTRAINT tpnt_plan_fk FOREIGN KEY (training_plan_id)
          REFERENCES training_plans(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}
    `);
  }
  if (!(await knex.schema.hasTable(DESCRIPTIONS))) {
    const { CHARACTER_SET_NAME: charset, COLLATION_NAME: collation } = await columnCollation(knex, 'description');
    await knex.raw(`
      CREATE TABLE IF NOT EXISTS ${DESCRIPTIONS} (
        training_plan_id INT UNSIGNED NOT NULL,
        locale      VARCHAR(10) NOT NULL,
        description TEXT        CHARACTER SET ${charset} COLLATE ${collation} NULL,
        created_at  DATETIME    NOT NULL DEFAULT (UTC_TIMESTAMP()),
        modified_at DATETIME    NULL,
        PRIMARY KEY (training_plan_id, locale),
        CONSTRAINT tpdt_plan_fk FOREIGN KEY (training_plan_id)
          REFERENCES training_plans(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}
    `);
  }
  if (!(await knex.schema.hasTable(NOTES))) {
    const { CHARACTER_SET_NAME: charset, COLLATION_NAME: collation } = await columnCollation(knex, 'member_notes');
    await knex.raw(`
      CREATE TABLE IF NOT EXISTS ${NOTES} (
        training_plan_id INT UNSIGNED NOT NULL,
        locale       VARCHAR(10) NOT NULL,
        member_notes TEXT        CHARACTER SET ${charset} COLLATE ${collation} NULL,
        created_at   DATETIME    NOT NULL DEFAULT (UTC_TIMESTAMP()),
        modified_at  DATETIME    NULL,
        PRIMARY KEY (training_plan_id, locale),
        CONSTRAINT tpmnt_plan_fk FOREIGN KEY (training_plan_id)
          REFERENCES training_plans(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}
    `);
  }
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists(NOTES);
  await knex.schema.dropTableIfExists(DESCRIPTIONS);
  await knex.schema.dropTableIfExists(NAMES);
  if (await knex.schema.hasColumn(TABLE, 'member_notes')) {
    await knex.raw(`ALTER TABLE ${TABLE} DROP COLUMN member_notes`);
  }
};
