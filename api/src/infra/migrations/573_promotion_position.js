/**
 * #4491 — the display order of a gym's Promotions.
 *
 * `promotions.position` is the order staff set by dragging a Promotion in the
 * Admin's Promotions section, and the order every list of Promotions available
 * to apply reads: the Admin's Promotion pickers (`GET /promotions`, the
 * Member's Product Promotions) and the Members App (`GET /me/membership-plans`,
 * `GET /me/products`). It is written only by `PUT /promotions/order`
 * (reassigning the positions the dragged Promotions already hold,
 * `reorderPositions()` in `domain/displayOrder.ts`, #3989) and by the two
 * insert paths (create, duplicate), which append a new Promotion after the
 * gym's last one.
 *
 * Backfill: each gym's Promotions, numbered 1..n by `starts_at DESC, id DESC` —
 * the order the Admin's page already opened in, so nothing staff see moves
 * until they reorder (the pickers and the Members App, which listed by name,
 * take the Admin's order from now on, which is what #4491 asks). Deleted
 * Promotions are numbered too, so a restored one keeps a distinct slot. No
 * CHECK and no UNIQUE: a position is a sort key, the id breaks a tie.
 */
exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('promotions', 'position'))) {
    await knex.raw(
      'ALTER TABLE promotions ADD COLUMN position INT UNSIGNED NOT NULL DEFAULT 0, ALGORITHM=INSTANT',
    );
  }
  await knex.raw(`
    UPDATE promotions p
      JOIN (SELECT id, ROW_NUMBER() OVER (PARTITION BY gym_id ORDER BY starts_at DESC, id DESC) AS rn
              FROM promotions) ranked ON ranked.id = p.id
       SET p.position = ranked.rn
     WHERE p.position = 0
  `);
};

exports.down = async () => {};
