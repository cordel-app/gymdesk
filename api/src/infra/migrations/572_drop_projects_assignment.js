/**
 * #4471 stage 1 — drops `product_set_plan_snapshots.projects_assignment` (migration 471, #2125 N3b).
 *
 * The flag marked the one assignment a Product Set "projected", which made the first plan of a set its
 * primary assignment and every other plan an added one. A Product Set now carries the assignment of
 * every plan snapshot it links (`setCarriesAssignmentRowSql()`, `domain/planAssignments.ts`): an
 * assignment is resolved by its own identity (`plan_snapshots.anchor_plan_snapshot_id`), never by a
 * marker on one row. Nothing reads or writes the column once the API of this change is deployed, so
 * the column goes with no backfill: everything it said is already in the rows it sat on.
 *
 * Deploy with the API (the previous API writes and reads the flag). Guarded through `hasColumn`, so a
 * re-run is a no-op (the DDL waits at most 30 s for its metadata lock). `down` re-adds the flag and sets it on each set's primary plan row (its first
 * non-entitlement row) where the set carries that row's assignment — the closest the previous API's
 * readers can get; a superseded set the bridge had unlinked comes back linked, which those readers
 * only ever looked at through the owner's latest set.
 */

const TABLE = 'product_set_plan_snapshots';
const COLUMN = 'projects_assignment';

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn(TABLE, COLUMN))) return;
  await knex.raw('SET SESSION lock_wait_timeout = 30');
  try {
    await knex.raw(`ALTER TABLE ${TABLE} DROP COLUMN ${COLUMN}`);
  } finally {
    await knex.raw('SET SESSION lock_wait_timeout = DEFAULT');
  }
};

exports.down = async (knex) => {
  if (!(await knex.schema.hasColumn(TABLE, COLUMN))) {
    await knex.raw(`ALTER TABLE ${TABLE} ADD COLUMN ${COLUMN} TINYINT(1) NOT NULL DEFAULT 0`);
  }
  // The backfill always runs, so a re-run after a failure midway finishes it.
  await knex.raw(`UPDATE ${TABLE} SET ${COLUMN} = 0 WHERE ${COLUMN} = 1`);
  await knex.raw(`
    UPDATE ${TABLE} j
      JOIN product_sets ps ON ps.id = j.product_set_id
      JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
      JOIN (SELECT product_set_id, MIN(id) AS id FROM ${TABLE} WHERE entitlement_only = 0 GROUP BY product_set_id) p
        ON p.id = j.id
       SET j.${COLUMN} = 1
     WHERE s.anchor_plan_snapshot_id IS NOT NULL
       AND NOT (ps.status IN ('in_cart', 'pending_payment') AND EXISTS (
             SELECT 1 FROM (SELECT plan_snapshot_id, product_set_id FROM ${TABLE}) o
              WHERE o.plan_snapshot_id = j.plan_snapshot_id AND o.product_set_id <> j.product_set_id))`);
};
