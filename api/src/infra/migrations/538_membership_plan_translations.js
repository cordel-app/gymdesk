/**
 * #3983 — a Membership Plan's Name and Description in every supported language.
 *
 * `membership_plans` keeps `name` / `description` as the base-locale (English)
 * value and the fallback; every other locale is one row of
 * `membership_plan_translations`. The Products shape (#2254, migration 358) one
 * catalogue over, read and written through the same module
 * (`api/src/api/product-translations.ts`). No backfill: no translation is
 * invented, a locale with no row falls back to the base text at read time.
 */
exports.up = async (knex) => {
  if (await knex.schema.hasTable('membership_plan_translations')) return;
  await knex.raw(`
    CREATE TABLE membership_plan_translations (
      membership_plan_id INT UNSIGNED NOT NULL,
      locale             VARCHAR(10)  NOT NULL,
      name               VARCHAR(255) NOT NULL,
      description        TEXT NULL,
      created_at         DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
      modified_at        DATETIME NULL,
      PRIMARY KEY (membership_plan_id, locale),
      CONSTRAINT membership_plan_translations_parent_fk FOREIGN KEY (membership_plan_id)
        REFERENCES membership_plans(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
  `);
};

exports.down = async () => {};
