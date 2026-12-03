/**
 * #3917 stage 1 — every Theme has a persistent slug: the Base Themes (`themes` rows with
 * `gym_id IS NULL`) and each gym's own Themes (gym_id set).
 *
 * Both live in one table, so `slug` is one new column with two kinds of scope (migration 439's
 * shape for Professional Services):
 *
 *   gym_id IS NULL   the Base Themes, one scope (deleted rows included, so a slug is never reused)
 *   gym_id = G       that gym's own Themes, one scope per gym
 *
 * `slug_scope_key` (VIRTUAL, `IFNULL(gym_id, '')`; no gym id is empty) gives the Base rows a scope
 * value a UNIQUE index can compare, since NULLs never collide: `themes_scope_slug_unique
 * (slug_scope_key, slug)` enforces both scopes at once.
 *
 * Every row is slugged from its own `name`, oldest first (`created_at`, then `id`), so the oldest
 * Theme of a scope keeps the plain slug and a later one of the same name gets `-2`, `-3`, …. A gym
 * Theme cloned from a Base Theme records no provenance, so nothing is carried.
 *
 * The rule is `api/src/domain/entitySlug.ts`' (a copy, as migrations 435 and 437-440 carry one; the
 * unit test keeps them in step). The column stays nullable, as the other slug columns do, and the
 * writers are gated instead (`entity-slug.unit.test.ts`); the migration still refuses to finish
 * while a row has no slug. No name or other column is written. Safe to re-run: a filled row is
 * never rewritten.
 */

const SLUG_MAX = 120;

function generateSlug(name, fallback) {
  const folded = String(name ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  const slug = folded
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, SLUG_MAX)
    .replace(/-+$/g, '');
  return slug || fallback;
}

function nextAvailableSlug(base, used) {
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${n}`;
    const candidate = `${base.slice(0, SLUG_MAX - suffix.length).replace(/-+$/g, '')}${suffix}`;
    if (!used.has(candidate)) return candidate;
  }
}

const UNIQUE_KEY = 'themes_scope_slug_unique';
const FALLBACK = 'theme';

async function hasIndex(knex, table, name) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ? LIMIT 1`,
    [table, name],
  );
  return rows.length > 0;
}

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('themes', 'slug'))) {
    await knex.raw('ALTER TABLE themes ADD COLUMN slug VARCHAR(120) NULL');
  }
  if (!(await knex.schema.hasColumn('themes', 'slug_scope_key'))) {
    await knex.raw("ALTER TABLE themes ADD COLUMN slug_scope_key CHAR(36) AS (IFNULL(gym_id, '')) VIRTUAL");
  }

  const [rows] = await knex.raw(
    'SELECT id, gym_id, name, slug FROM themes ORDER BY (gym_id IS NOT NULL), gym_id, created_at, id',
  );
  const used = new Map();
  const usedFor = (gymId) => {
    const key = gymId ?? '';
    if (!used.has(key)) used.set(key, new Set());
    return used.get(key);
  };
  // Slugs already written (a re-run) keep their place.
  const toFill = [];
  for (const row of rows) {
    if (row.slug) usedFor(row.gym_id).add(row.slug.toLowerCase());
    else toFill.push(row);
  }
  for (const row of toFill) {
    const scope = usedFor(row.gym_id);
    const slug = nextAvailableSlug(generateSlug(row.name, FALLBACK), scope);
    scope.add(slug);
    await knex.raw('UPDATE themes SET slug = ? WHERE id = ?', [slug, row.id]);
  }

  const [[{ missing }]] = await knex.raw("SELECT COUNT(*) AS missing FROM themes WHERE slug IS NULL OR slug = ''");
  if (Number(missing) > 0) throw new Error(`[535] ${missing} theme(s) have no slug`);

  if (!(await hasIndex(knex, 'themes', UNIQUE_KEY))) {
    await knex.raw(`ALTER TABLE themes ADD UNIQUE KEY ${UNIQUE_KEY} (slug_scope_key, slug)`);
  }
};

exports.down = async (knex) => {
  if (await hasIndex(knex, 'themes', UNIQUE_KEY)) {
    await knex.raw(`ALTER TABLE themes DROP INDEX ${UNIQUE_KEY}`);
  }
  if (await knex.schema.hasColumn('themes', 'slug_scope_key')) {
    await knex.raw('ALTER TABLE themes DROP COLUMN slug_scope_key');
  }
  if (await knex.schema.hasColumn('themes', 'slug')) {
    await knex.raw('ALTER TABLE themes DROP COLUMN slug');
  }
};
