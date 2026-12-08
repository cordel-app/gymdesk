/**
 * #4053 — the Members App's feature toggles belong to the gym, not to a theme.
 *
 * Until now they lived in `themes.tokens.membersAppFeatures` (#3565, #3728,
 * #3982) and the Members App read them off the theme `gyms.theme_id` names. They
 * move to `gyms.members_app_features` (a JSON map of the non-default toggles; NULL
 * or `{}` = every toggle at its default) and are edited from Settings → Gym
 * Settings, so switching or editing a theme no longer changes them.
 *
 * Backfill: each gym takes the map its own theme carries today — exactly the
 * value the Members App resolved for it before this migration (the same
 * `gyms.theme_id` join, a deleted theme excluded as `/me/gyms` excludes it), so
 * no gym's behaviour changes. A gym with no theme, or a theme with no map, keeps
 * NULL, which means the defaults it already had. The themes' own tokens are left
 * untouched: nothing reads them any more, and a theme saved before #4053 stays
 * valid.
 *
 * Guarded so a retry after a partial failure resumes (MySQL DDL is not
 * transactional); the backfill only fills a NULL column.
 */

async function columnExists(knex) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'gyms' AND COLUMN_NAME = 'members_app_features'`,
  );
  return rows.length > 0;
}

exports.up = async function up(knex) {
  if (!(await columnExists(knex))) {
    await knex.raw('ALTER TABLE gyms ADD COLUMN members_app_features JSON NULL');
  }
  await knex.raw(
    `UPDATE gyms g
       JOIN themes t ON t.id = g.theme_id AND t.deleted_at IS NULL
        SET g.members_app_features = JSON_EXTRACT(t.tokens, '$.membersAppFeatures')
      WHERE g.members_app_features IS NULL
        AND t.tokens IS NOT NULL
        AND JSON_VALID(t.tokens)
        AND JSON_TYPE(JSON_EXTRACT(t.tokens, '$.membersAppFeatures')) = 'OBJECT'`,
  );
};

exports.down = async function down(knex) {
  if (await columnExists(knex)) {
    await knex.raw('ALTER TABLE gyms DROP COLUMN members_app_features');
  }
};
