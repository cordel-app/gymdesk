/**
 * #4618 — an exercise's male and female image thumbnails are stored, not derived.
 *
 * Since #1420 only the master URL of each gendered image was stored and its
 * 256x256 thumbnail was derived from it by name (`<name>.webp` →
 * `<name>-thumbnail.webp`). Every read now returns the thumbnail reference the
 * upload wrote beside its master, so nothing reads a thumbnail by rewriting the
 * master URL. Videos keep their derived previews (out of the ticket's scope).
 *
 * - `image_male_thumbnail_url` and `image_female_thumbnail_url`, nullable, next to
 *   their masters on both `exercises` (gym rows) and `base_exercises` (Cordel's).
 * - Backfill: a row whose master is a `.webp` gets the thumbnail the old reads
 *   derived for it — exactly what #1420's upload wrote under that name — so every
 *   existing row keeps the thumbnail it showed. A master that is not a `.webp`
 *   (an external link) had no derived thumbnail and keeps NULL, which the apps
 *   already answer by showing the master. The match is case-sensitive
 *   (`utf8mb4_bin`, as the old `/\.webp$/` was), and a master longer than 1014
 *   characters keeps NULL rather than overflowing the column. Only NULL
 *   thumbnails are written, so a rerun changes nothing.
 * - `exercise_catalogue` lists its columns, so it is recreated with the two new
 *   ones (migration 342's definition otherwise unchanged).
 */
const TABLES = ['exercises', 'base_exercises'];
const GENDERS = ['male', 'female'];

const CATALOGUE_COLUMNS = `name, description, short_description, status, min_reps_default, max_reps_default,
  rest_default_seconds, sets_default, source, source_id, slug, equipment, category, level, mechanic,
  force_type, image_male_url, image_female_url, video_male_url, video_female_url,
  created_at, created_by, modified_at, modified_by, deleted_at, deleted_by`;

async function createCatalogueView(knex, columns) {
  await knex.raw(`
    CREATE OR REPLACE VIEW exercise_catalogue AS
    SELECT id, NULL AS gym_id, NULL AS cloned_from_id, ${columns} FROM base_exercises
    UNION ALL
    SELECT id, gym_id, COALESCE(base_exercise_id, cloned_from_id) AS cloned_from_id, ${columns}
      FROM exercises WHERE gym_id IS NOT NULL
  `);
}

exports.up = async (knex) => {
  for (const table of TABLES) {
    for (const gender of GENDERS) {
      const column = `image_${gender}_thumbnail_url`;
      if (!(await knex.schema.hasColumn(table, column))) {
        await knex.raw(`ALTER TABLE ${table} ADD COLUMN ${column} VARCHAR(1024) NULL AFTER image_${gender}_url`);
      }
      await knex.raw(`
        UPDATE ${table}
           SET ${column} = CONCAT(LEFT(image_${gender}_url, CHAR_LENGTH(image_${gender}_url) - 5), '-thumbnail.webp')
         WHERE ${column} IS NULL
           AND image_${gender}_url COLLATE utf8mb4_bin LIKE '%.webp'
           AND CHAR_LENGTH(image_${gender}_url) <= 1014
      `);
    }
  }
  await createCatalogueView(
    knex,
    `${CATALOGUE_COLUMNS}, image_male_thumbnail_url, image_female_thumbnail_url`,
  );
};

exports.down = async (knex) => {
  await createCatalogueView(knex, CATALOGUE_COLUMNS);
  for (const table of TABLES) {
    for (const gender of GENDERS) {
      const column = `image_${gender}_thumbnail_url`;
      if (await knex.schema.hasColumn(table, column)) {
        await knex.raw(`ALTER TABLE ${table} DROP COLUMN ${column}`);
      }
    }
  }
};
