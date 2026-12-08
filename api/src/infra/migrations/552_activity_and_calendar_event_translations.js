/**
 * #4062 — an Activity's Name and Description, and a Calendar Event's Name
 * (`title`) and Description, in every supported language.
 *
 * `activity_types.name` / `.description` and `calendar_events.title` /
 * `.description` stay the base-locale (English) value and the fallback; every
 * other locale is one row of `activity_type_translations` or
 * `calendar_event_translations`. The Products shape (#2254, migration 358;
 * Membership Plans, migration 538) one catalogue over, read and written through
 * the same module (`api/src/api/product-translations.ts`). The junction's
 * `name` column translates a Calendar Event's `title`.
 *
 * No backfill: every existing record keeps its Name and Description as its
 * base text, and a locale with no row falls back to it at read time, so no
 * existing content changes. Nothing is invented.
 */
exports.up = async (knex) => {
  for (const [table, fkCol, parent] of [
    ['activity_type_translations', 'activity_type_id', 'activity_types'],
    ['calendar_event_translations', 'calendar_event_id', 'calendar_events'],
  ]) {
    if (await knex.schema.hasTable(table)) continue;
    await knex.raw(`
      CREATE TABLE ${table} (
        ${fkCol}     INT UNSIGNED NOT NULL,
        locale       VARCHAR(10)  NOT NULL,
        name         VARCHAR(255) NOT NULL,
        description  TEXT NULL,
        created_at   DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
        modified_at  DATETIME NULL,
        PRIMARY KEY (${fkCol}, locale),
        CONSTRAINT ${table}_parent_fk FOREIGN KEY (${fkCol})
          REFERENCES ${parent}(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
    `);
  }
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('calendar_event_translations');
  await knex.schema.dropTableIfExists('activity_type_translations');
};
