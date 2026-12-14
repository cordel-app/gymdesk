/**
 * #4395 — a Space's Name and Description in every supported language.
 *
 * `spaces.name` / `.description` stay the base-locale (English) value and the
 * fallback; every other locale is one row of `space_translations`, read and
 * written through `api/src/api/product-translations.ts` (kind `space`), the
 * Activities shape (migration 552) one entity over. Unlike the Activities
 * junction, `name` is nullable: a Space's Name and Description are translated
 * independently, so a language may carry a Description and no Name (the Name
 * then falls back to the base one at read time).
 *
 * No backfill: every existing Space keeps its Name and Description as its base
 * text, and a locale with no row falls back to it. Nothing is invented.
 */
exports.up = async (knex) => {
  if (await knex.schema.hasTable('space_translations')) return;
  await knex.raw(`
    CREATE TABLE space_translations (
      space_id     INT UNSIGNED NOT NULL,
      locale       VARCHAR(10)  NOT NULL,
      name         VARCHAR(255) NULL,
      description  TEXT NULL,
      created_at   DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
      modified_at  DATETIME NULL,
      PRIMARY KEY (space_id, locale),
      CONSTRAINT space_translations_parent_fk FOREIGN KEY (space_id)
        REFERENCES spaces(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `);
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('space_translations');
};
