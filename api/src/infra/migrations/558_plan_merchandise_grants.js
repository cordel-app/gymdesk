/**
 * #4206 stage 3 — delivery tracking for Merchandise a Membership Plan includes.
 *
 * A plan's included Merchandise is a `plan_oneoff_snapshots` line (`item_type = 'merchandise'`).
 * Plan snapshots are copied whenever a plan is edited (`copyPlanSnapshotToVersion()`), so a line's
 * id does not survive an edit; the delivery instance therefore lives in a table of its own:
 *
 * 1. `plan_merchandise_grants`: one row per Merchandise item a plan grants one member — the plan's
 *    assignment (`anchor_plan_snapshot_id`, the assignment id), the Product, the member (the line's
 *    `assigned_member_id`, else the plan's owner), the granted quantity and name frozen when the
 *    plan became active, and its `delivery_status` (`DELIVERY_STATUSES` in
 *    `domain/merchandiseDelivery.ts`, mirrored by `chk_pmg_delivery_status`). `UNIQUE (anchor,
 *    product, member)` is what makes the grant idempotent: re-activating a version never adds a
 *    second instance. Written only by `api/plan-merchandise-grants.ts`. It carries #1182's three
 *    actor columns (`deleted_*` unused: a grant is never deleted, it ends Canceled or Closed).
 * 2. `merchandise_delivery_entries.plan_merchandise_grant_id`: a history entry belongs to a
 *    purchase's snapshot or to a plan grant, exactly one (kept by the writers: a CHECK cannot name
 *    a column a cascading FK references, MySQL error 3823), so `product_oneoff_snapshot_id` becomes
 *    nullable.
 *
 * No backfill here: the existing plans' grants are created by `npm run merchandise:grant-plans`
 * (dry run unless `--execute`), which runs the very function an activation runs.
 */
const TABLE = 'plan_merchandise_grants';
const ENTRIES = 'merchandise_delivery_entries';

exports.up = async (knex) => {
  if (!(await knex.schema.hasTable(TABLE))) {
    await knex.raw(`
      CREATE TABLE ${TABLE} (
        id                      INT UNSIGNED NOT NULL AUTO_INCREMENT,
        gym_id                  CHAR(36)     NOT NULL,
        anchor_plan_snapshot_id INT UNSIGNED NOT NULL,
        member_id               INT UNSIGNED NOT NULL,
        product_id              INT UNSIGNED NOT NULL,
        product_name            VARCHAR(255) NOT NULL,
        quantity                INT UNSIGNED NOT NULL,
        delivery_status         VARCHAR(24)  NOT NULL DEFAULT 'pending',
        granted_at              DATETIME     NOT NULL DEFAULT (UTC_TIMESTAMP()),
        created_at              DATETIME     NOT NULL DEFAULT (UTC_TIMESTAMP()),
        created_by              VARCHAR(255) NULL,
        modified_at             DATETIME     NULL,
        modified_by             VARCHAR(255) NULL,
        deleted_at              DATETIME     NULL,
        deleted_by              VARCHAR(255) NULL,
        PRIMARY KEY (id),
        UNIQUE KEY pmg_assignment_product_member_key (anchor_plan_snapshot_id, product_id, member_id),
        KEY pmg_gym_status_index (gym_id, delivery_status),
        KEY pmg_member_index (member_id),
        KEY pmg_product_index (product_id),
        CONSTRAINT pmg_gym_fk FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE,
        CONSTRAINT pmg_anchor_fk FOREIGN KEY (anchor_plan_snapshot_id) REFERENCES plan_snapshots (id) ON DELETE CASCADE,
        CONSTRAINT pmg_member_fk FOREIGN KEY (member_id) REFERENCES members (id) ON DELETE CASCADE,
        CONSTRAINT pmg_product_fk FOREIGN KEY (product_id) REFERENCES products (id),
        CONSTRAINT chk_pmg_quantity CHECK (quantity > 0),
        CONSTRAINT chk_pmg_delivery_status CHECK (
          delivery_status IN ('pending','partially_delivered','completed','closed','canceled'))
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  }
  if (!(await knex.schema.hasColumn(ENTRIES, 'plan_merchandise_grant_id'))) {
    await knex.raw(`
      ALTER TABLE ${ENTRIES}
        MODIFY COLUMN product_oneoff_snapshot_id INT UNSIGNED NULL,
        ADD COLUMN plan_merchandise_grant_id INT UNSIGNED NULL AFTER product_oneoff_snapshot_id,
        ADD KEY mde_plan_grant_index (plan_merchandise_grant_id, id),
        ADD CONSTRAINT mde_plan_grant_fk FOREIGN KEY (plan_merchandise_grant_id)
          REFERENCES ${TABLE} (id) ON DELETE CASCADE`);
  }
};

exports.down = async (knex) => {
  if (await knex.schema.hasColumn(ENTRIES, 'plan_merchandise_grant_id')) {
    await knex.raw(`DELETE FROM ${ENTRIES} WHERE plan_merchandise_grant_id IS NOT NULL`);
    await knex.raw(`
      ALTER TABLE ${ENTRIES}
        DROP FOREIGN KEY mde_plan_grant_fk,
        DROP KEY mde_plan_grant_index,
        DROP COLUMN plan_merchandise_grant_id,
        MODIFY COLUMN product_oneoff_snapshot_id INT UNSIGNED NOT NULL`);
  }
  await knex.raw(`DROP TABLE IF EXISTS ${TABLE}`);
};
