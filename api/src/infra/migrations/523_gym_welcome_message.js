/**
 * #3801: a gym's Default Welcome Message, the message Home → Welcome Member
 * opens pre-filled with.
 *
 * Three nullable columns on `gyms` — the gym's own settings live there already
 * (Time & Localization, #1246) — holding the optional icon (one of
 * `COMMUNICATION_ICONS`, judged by the API, so no CHECK: `ALTER TABLE gyms ADD
 * CONSTRAINT` would rebuild the table under ALGORITHM=COPY) and the base-locale
 * title and message. Every other locale is one row of
 * `gym_welcome_message_translations`, one per `(gym_id, locale)` — the junction
 * shape CLAUDE.md pins for translated data (migrations 210, 275, 486). A row
 * belongs to its gym (cascade on delete); the gym carries the audit columns.
 *
 * Additive only: nothing is backfilled, so every gym reads as "no default", which
 * is the modal's behaviour before this ticket. Safe to re-run.
 */
const TABLE = 'gym_welcome_message_translations';

exports.up = async (knex) => {
  const [rows] = await knex.raw(
    `SELECT CHARACTER_SET_NAME, COLLATION_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'gyms' AND COLUMN_NAME = 'name'`,
  );
  const col = rows[0];
  if (!col?.COLLATION_NAME) throw new Error('Cannot read gyms.name collation');
  if (!/^[A-Za-z0-9_]+$/.test(col.COLLATION_NAME) || !/^[A-Za-z0-9_]+$/.test(col.CHARACTER_SET_NAME)) {
    throw new Error('Unexpected charset/collation on gyms.name');
  }
  const cs = col.CHARACTER_SET_NAME;
  const co = col.COLLATION_NAME;

  if (!(await knex.schema.hasColumn('gyms', 'welcome_message_icon'))) {
    await knex.raw('ALTER TABLE gyms ADD COLUMN welcome_message_icon VARCHAR(40) NULL');
  }
  if (!(await knex.schema.hasColumn('gyms', 'welcome_message_title'))) {
    await knex.raw(`ALTER TABLE gyms ADD COLUMN welcome_message_title VARCHAR(120) CHARACTER SET ${cs} COLLATE ${co} NULL`);
  }
  if (!(await knex.schema.hasColumn('gyms', 'welcome_message_body'))) {
    await knex.raw(`ALTER TABLE gyms ADD COLUMN welcome_message_body TEXT CHARACTER SET ${cs} COLLATE ${co} NULL`);
  }

  if (await knex.schema.hasTable(TABLE)) return;
  await knex.raw(`
    CREATE TABLE ${TABLE} (
      gym_id     CHAR(36)     NOT NULL,
      locale     VARCHAR(10)  NOT NULL,
      title      VARCHAR(120) CHARACTER SET ${cs} COLLATE ${co} NULL,
      body       TEXT         CHARACTER SET ${cs} COLLATE ${co} NULL,
      created_at DATETIME     NOT NULL DEFAULT (UTC_TIMESTAMP()),
      PRIMARY KEY (gym_id, locale),
      CONSTRAINT gwmt_gym_fk FOREIGN KEY (gym_id)
        REFERENCES gyms(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=${cs} COLLATE=${co}
  `);
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists(TABLE);
  for (const column of ['welcome_message_body', 'welcome_message_title', 'welcome_message_icon']) {
    if (await knex.schema.hasColumn('gyms', column)) {
      await knex.raw(`ALTER TABLE gyms DROP COLUMN ${column}`);
    }
  }
};
