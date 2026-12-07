/**
 * #3990 — the display order of a gym's Products.
 *
 * `products.position` is the order staff set by dragging a Product in the
 * Admin's Products section (card and list views alike) and the order the
 * Members App lists the Products a member may buy. It is written only by
 * `PUT /products/order` (reassigning the positions the dragged Products already
 * hold, `reorderPositions()` in `domain/displayOrder.ts`, #3989) and by the
 * insert paths, which append a new Product after the gym's last one.
 *
 * Backfill: each gym's Products, numbered 1..n by `is_system DESC, name, id` —
 * the order the Admin's Products page already opened in, so nothing staff see
 * moves until they reorder (the Members App, which listed by name, takes the
 * Admin's order from now on, which is what #3990 asks). Deleted Products are
 * numbered too, so a restored one keeps a distinct slot. No CHECK and no
 * UNIQUE: a position is a sort key, the id breaks a tie.
 */
exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('products', 'position'))) {
    await knex.raw(
      'ALTER TABLE products ADD COLUMN position INT UNSIGNED NOT NULL DEFAULT 0, ALGORITHM=INSTANT',
    );
  }
  await knex.raw(`
    UPDATE products p
      JOIN (SELECT id, ROW_NUMBER() OVER (PARTITION BY gym_id ORDER BY is_system DESC, name ASC, id ASC) AS rn
              FROM products) ranked ON ranked.id = p.id
       SET p.position = ranked.rn
     WHERE p.position = 0
  `);
};

exports.down = async () => {};
