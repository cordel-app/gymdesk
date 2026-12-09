/**
 * #4206 stage 1 — delivery tracking for a bought Merchandise Product.
 *
 * Delivery belongs to the purchased instance (the one-time purchase's snapshot,
 * `product_oneoff_snapshots`), never to the Product catalogue item:
 *
 * 1. `product_oneoff_snapshots.delivery_status` (nullable, no CHECK so the column
 *    is added in place): NULL for every purchase that is not a paid Merchandise
 *    one, else `pending` | `partially_delivered` | `completed` | `closed` |
 *    `canceled` (`DELIVERY_STATUSES` in `domain/merchandiseDelivery.ts`, the one
 *    declaration). It is separate from `status` (the payment lifecycle) and is
 *    written only by `api/merchandise-deliveries.ts` and, when a Merchandise
 *    purchase becomes paid, by `purchase-writer.ts` (to `pending`).
 * 2. `merchandise_delivery_entries`: the append-only Delivery History. A
 *    `delivery` row records the units handed over in one operation; a `closure`
 *    row records that the remaining units will not be delivered (how many were
 *    left undelivered). The delivered quantity is the sum of the delivery rows;
 *    nothing stores it twice.
 * 3. Backfill: an existing paid (`active`) Merchandise purchase becomes `pending`,
 *    or `closed` when it was already cancelled (`cancelled_on`), since no further
 *    unit will be delivered for it. No history row is invented.
 */
const TABLE = 'merchandise_delivery_entries';

exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('product_oneoff_snapshots', 'delivery_status'))) {
    await knex.raw(
      'ALTER TABLE product_oneoff_snapshots ADD COLUMN delivery_status VARCHAR(24) NULL, ALGORITHM=INSTANT');
  }
  if (!(await knex.schema.hasTable(TABLE))) {
    await knex.raw(`
      CREATE TABLE ${TABLE} (
        id                         INT UNSIGNED NOT NULL AUTO_INCREMENT,
        gym_id                     CHAR(36)     NOT NULL,
        product_oneoff_snapshot_id INT UNSIGNED NOT NULL,
        entry_type                 VARCHAR(16)  NOT NULL,
        quantity                   INT UNSIGNED NULL,
        undelivered_quantity       INT UNSIGNED NULL,
        created_at                 DATETIME     NOT NULL DEFAULT (UTC_TIMESTAMP()),
        created_by                 VARCHAR(255) NULL,
        PRIMARY KEY (id),
        KEY mde_snapshot_index (product_oneoff_snapshot_id, id),
        KEY mde_gym_index (gym_id),
        CONSTRAINT mde_gym_fk FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE,
        CONSTRAINT mde_snapshot_fk FOREIGN KEY (product_oneoff_snapshot_id)
          REFERENCES product_oneoff_snapshots (id) ON DELETE CASCADE,
        CONSTRAINT chk_mde_entry_type CHECK (entry_type IN ('delivery','closure')),
        CONSTRAINT chk_mde_quantities CHECK (
          (entry_type = 'delivery' AND quantity IS NOT NULL AND quantity > 0 AND undelivered_quantity IS NULL)
          OR (entry_type = 'closure' AND quantity IS NULL AND undelivered_quantity IS NOT NULL AND undelivered_quantity > 0)
        )
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  }
  await knex.raw(
    `UPDATE product_oneoff_snapshots
        SET delivery_status = IF(cancelled_on IS NULL, 'pending', 'closed')
      WHERE product_type = 'merchandise' AND status = 'active' AND source_id IS NOT NULL
        AND delivery_status IS NULL`);
};

exports.down = async (knex) => {
  await knex.raw(`DROP TABLE IF EXISTS ${TABLE}`);
  if (await knex.schema.hasColumn('product_oneoff_snapshots', 'delivery_status')) {
    await knex.raw('ALTER TABLE product_oneoff_snapshots DROP COLUMN delivery_status');
  }
};
