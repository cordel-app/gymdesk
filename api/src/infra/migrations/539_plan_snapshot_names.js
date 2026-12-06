/**
 * #3985 — a plan snapshot keeps the Membership Plan's Name and Description, in every language, as
 * they were when it was frozen.
 *
 * Until now a snapshot read its plan's name through `membership_plans`, so renaming a Plan (or
 * editing a translation, #3983) renamed every assignment ever made of it. `plan_snapshots` gains
 * `plan_name` / `plan_description` (the base-locale, English values and the fallback) and
 * `plan_snapshot_translations` holds every other locale, the shape of `membership_plan_translations`
 * (migration 538) one table over, with the snapshot children's `gym_id`. Written only by
 * `api/src/api/plan-snapshot-names.ts` (frozen when a snapshot is written from its Plan, copied with
 * a snapshot copy) and read through `localizeSnapshotPlanNames()`.
 *
 * Backfill: every existing snapshot takes its Plan's current name, description and translations —
 * the only source there is, and what it displayed until now, so nothing on screen changes. A snapshot
 * whose Plan is gone (none should be: the FK is RESTRICT) keeps NULL and its readers keep the live
 * fallback. Both steps are idempotent (`plan_name IS NULL`, `INSERT IGNORE`). Adding two nullable
 * columns is an online change.
 */
exports.up = async (knex) => {
  const [[col]] = await knex.raw(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'plan_snapshots' AND COLUMN_NAME = 'plan_name'`);
  if (Number(col.n) === 0) {
    await knex.raw('ALTER TABLE plan_snapshots ADD COLUMN plan_name VARCHAR(255) NULL, ADD COLUMN plan_description TEXT NULL');
  }

  if (!(await knex.schema.hasTable('plan_snapshot_translations'))) {
    await knex.raw(`
      CREATE TABLE plan_snapshot_translations (
        plan_snapshot_id INT UNSIGNED NOT NULL,
        locale           VARCHAR(10)  NOT NULL,
        gym_id           CHAR(36)     NOT NULL,
        name             VARCHAR(255) NOT NULL,
        description      TEXT NULL,
        created_at       DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
        PRIMARY KEY (plan_snapshot_id, locale),
        KEY plan_snapshot_translations_gym_idx (gym_id),
        CONSTRAINT plan_snapshot_translations_snapshot_fk FOREIGN KEY (plan_snapshot_id)
          REFERENCES plan_snapshots(id) ON DELETE CASCADE,
        CONSTRAINT plan_snapshot_translations_gym_fk FOREIGN KEY (gym_id)
          REFERENCES gyms(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
    `);
  }

  await knex.raw(`
    UPDATE plan_snapshots s
      JOIN membership_plans mp ON mp.id = s.membership_plan_id
       SET s.plan_name = mp.name, s.plan_description = mp.description
     WHERE s.plan_name IS NULL`);
  await knex.raw(`
    INSERT IGNORE INTO plan_snapshot_translations (plan_snapshot_id, locale, gym_id, name, description)
    SELECT s.id, t.locale, s.gym_id, t.name, t.description
      FROM plan_snapshots s
      JOIN membership_plan_translations t ON t.membership_plan_id = s.membership_plan_id`);
};

exports.down = async () => {};
