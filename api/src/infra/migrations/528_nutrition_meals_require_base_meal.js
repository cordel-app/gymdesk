/**
 * #3841 — a nutrition plan's meal IS its Base Meal: `base_meal_id` becomes
 * required and the duplicated `meal_type` (a slug copy) and `display_name` (a
 * label copy) columns are dropped from `nutrition_plan_template_meals` and
 * `member_nutrition_plan_meals`. The meal's name is read from `base_meals` (and
 * its translations) in the request locale, and nowhere else.
 *
 * ── Resolving the legacy rows before the columns go ─────────────────────────
 * Migration 479 filled `base_meal_id` from `meal_type` by slug and left NULL a
 * meal whose `meal_type` named no Base Meal (a pre-#1785 untyped row, or a slug
 * nobody seeded). Such a meal must not lose its identity or its name, so, per
 * table and only for rows still NULL:
 *   1. by slug again (`meal_type` = `base_meals.slug`), for a Base Meal added since;
 *   2. by name: `display_name` (else `meal_type`) equal, under the column's
 *      case- and accent-insensitive collation, to a Base Meal's base name or to
 *      one of its translated names (a live meal first, then an active one, then
 *      the lowest id);
 *   3. what is still unresolved gets a Base Meal of its own, created here
 *      **inactive** (so it is never offered to a new meal, #3328 stage 3) and
 *      named after the legacy label, its slug generated once by #2951's rule
 *      (a copy below, kept in step by `entity-slug.unit.test.ts`; slugs are
 *      unique over deleted rows too, so the rule's `-2` suffix keeps them apart).
 *      One Base Meal per distinct label; a row with no label at all takes the
 *      name `Meal`.
 * Then the migration refuses to finish while any row still has no reference,
 * and only after that makes the column NOT NULL and drops the two copies.
 *
 * ── Re-runnable ─────────────────────────────────────────────────────────────
 * Every step fills only NULL references and checks the schema before altering
 * it, so a run that stopped half way finishes on the next one. One-way: the
 * dropped columns held nothing the Base Meal does not (a deliberate custom label
 * became that meal's own Base Meal above).
 */

const SLUG_MAX = 120;

function generateSlug(name, fallback) {
  const folded = String(name ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '');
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

const TABLES = ['nutrition_plan_template_meals', 'member_nutrition_plan_meals'];
const FALLBACK_NAME = 'Meal';

const hasColumn = (knex, table, column) => knex.schema.hasColumn(table, column);

async function resolveRemaining(knex, table) {
  const hasType = await hasColumn(knex, table, 'meal_type');
  const hasName = await hasColumn(knex, table, 'display_name');
  if (!hasType && !hasName) return; // already migrated

  if (hasType) {
    await knex.raw(`
      UPDATE ${table} t JOIN base_meals bm ON bm.slug = t.meal_type
         SET t.base_meal_id = bm.id
       WHERE t.base_meal_id IS NULL`);
  }

  // Each column is read under base_meals' own collation before anything combines
  // or compares it, whatever collation the plan tables were created with.
  const col = (c) => `(CONVERT(t.${c} USING utf8mb4) COLLATE utf8mb4_0900_ai_ci)`;
  const labelExpr = hasName && hasType
    ? `NULLIF(TRIM(COALESCE(NULLIF(TRIM(${col('display_name')}), ''), ${col('meal_type')})), '')`
    : hasName ? `NULLIF(TRIM(${col('display_name')}), '')` : `NULLIF(TRIM(${col('meal_type')}), '')`;

  // By name: the base name or a translated one.
  await knex.raw(`
    UPDATE ${table} t
       SET t.base_meal_id = (
         SELECT bm.id FROM base_meals bm
          WHERE bm.name = ${labelExpr}
             OR EXISTS (SELECT 1 FROM base_meal_translations bmt
                         WHERE bmt.base_meal_id = bm.id AND bmt.name = ${labelExpr})
          ORDER BY bm.deleted_at IS NULL DESC, bm.status = 'active' DESC, bm.id ASC
          LIMIT 1)
     WHERE t.base_meal_id IS NULL AND ${labelExpr} IS NOT NULL`);

  // Whatever is left becomes an inactive Base Meal of its own, one per label.
  const [left] = await knex.raw(`
    SELECT DISTINCT COALESCE(${labelExpr}, '${FALLBACK_NAME}') AS label
      FROM ${table} t WHERE t.base_meal_id IS NULL`);
  if (left.length === 0) return;
  const [slugRows] = await knex.raw('SELECT slug FROM base_meals');
  const used = new Set(slugRows.map((r) => r.slug));
  for (const { label } of left) {
    const [existing] = await knex.raw(
      'SELECT id FROM base_meals WHERE name = ? AND deleted_at IS NULL LIMIT 1', [label]);
    let id = existing[0]?.id;
    if (!id) {
      const slug = nextAvailableSlug(generateSlug(label, 'meal'), used);
      used.add(slug);
      const [result] = await knex.raw(
        `INSERT INTO base_meals (slug, name, status, created_by) VALUES (?, ?, 'inactive', 'System')`,
        [slug.slice(0, SLUG_MAX), String(label).slice(0, 255)],
      );
      id = result.insertId;
    }
    await knex.raw(
      `UPDATE ${table} t SET t.base_meal_id = ?
        WHERE t.base_meal_id IS NULL AND COALESCE(${labelExpr}, '${FALLBACK_NAME}') = ?`,
      [id, label],
    );
  }
}

exports.up = async (knex) => {
  for (const table of TABLES) {
    await resolveRemaining(knex, table);
    const [[{ n }]] = await knex.raw(`SELECT COUNT(*) AS n FROM ${table} WHERE base_meal_id IS NULL`);
    if (Number(n) > 0) {
      throw new Error(`528: ${n} row(s) of ${table} still have no base_meal_id; refusing to drop meal_type/display_name`);
    }
    const clauses = ['MODIFY COLUMN base_meal_id INT UNSIGNED NOT NULL'];
    if (await hasColumn(knex, table, 'meal_type')) clauses.push('DROP COLUMN meal_type');
    if (await hasColumn(knex, table, 'display_name')) clauses.push('DROP COLUMN display_name');
    await knex.raw(`ALTER TABLE ${table} ${clauses.join(', ')}`);
  }
};

// One-way (see the header): the dropped columns were copies of the Base Meal.
exports.down = async () => {};
