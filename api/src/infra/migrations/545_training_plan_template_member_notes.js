/**
 * #4011 stage 2: Member Notes on a Training Plan Template, in every language.
 *
 * `training_plan_templates.member_notes` is a free-text note written for the
 * member, distinct from `description` — #3474's column on Nutrition Plan
 * Templates (migration 491), one template kind over. A Base template
 * (`gym_id IS NULL`) and a gym's own are one table, so one column serves both.
 * Nullable, no default, no backfill: every existing template has none.
 *
 * Its other languages are `training_plan_template_member_notes_translations`,
 * migration 544's description junction for this column: one row per
 * `(training_plan_template_id, locale)`, the base column the fallback, FK
 * `ON DELETE CASCADE`. TEXT is added in place (ALGORITHM=INPLACE on MySQL 8).
 */
const TABLE = 'training_plan_templates';
const NOTES = 'training_plan_template_member_notes_translations';

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn(TABLE, 'member_notes'))) {
    await knex.raw(`ALTER TABLE ${TABLE} ADD COLUMN member_notes TEXT NULL AFTER description`);
  }
  if (!(await knex.schema.hasTable(NOTES))) {
    // The column a translation is COALESCEd with sets its charset and collation (migration 210's rule).
    const [rows] = await knex.raw(
      `SELECT CHARACTER_SET_NAME, COLLATION_NAME FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = 'member_notes'`,
      [TABLE],
    );
    const col = rows[0];
    if (!col?.COLLATION_NAME
      || !/^[A-Za-z0-9_]+$/.test(col.COLLATION_NAME) || !/^[A-Za-z0-9_]+$/.test(col.CHARACTER_SET_NAME)) {
      throw new Error(`Unexpected charset/collation on ${TABLE}.member_notes`);
    }
    const charset = col.CHARACTER_SET_NAME;
    const collation = col.COLLATION_NAME;
    await knex.raw(`
      CREATE TABLE IF NOT EXISTS ${NOTES} (
        training_plan_template_id INT UNSIGNED NOT NULL,
        locale       VARCHAR(10) NOT NULL,
        member_notes TEXT        CHARACTER SET ${charset} COLLATE ${collation} NULL,
        created_at   DATETIME    NOT NULL DEFAULT (UTC_TIMESTAMP()),
        modified_at  DATETIME    NULL,
        PRIMARY KEY (training_plan_template_id, locale),
        CONSTRAINT tptmnt_template_fk FOREIGN KEY (training_plan_template_id)
          REFERENCES training_plan_templates(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=${charset} COLLATE=${collation}
    `);
  }
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists(NOTES);
  if (await knex.schema.hasColumn(TABLE, 'member_notes')) {
    await knex.raw(`ALTER TABLE ${TABLE} DROP COLUMN member_notes`);
  }
};
