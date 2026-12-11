/**
 * #4303 — the display order of a gym's Professional Services.
 *
 * `professional_services.position` is the order staff set by dragging a
 * service in the Admin's Professional Services section, and the order the
 * Members App (My Products → Professional Services) and the Admin's
 * Members → Professional Services tab list them. It is written only by
 * `PUT /professional-services/order` (reassigning the positions the dragged
 * services already hold, `reorderPositions()` in `domain/displayOrder.ts`,
 * #3989) and by the gym's insert paths (create, duplicate, import), which
 * append a new service after the gym's last one. A Base service (`gym_id IS
 * NULL`) is never listed by a gym, so its position is never read.
 *
 * Backfill: each gym's services, numbered 1..n by `is_system DESC, name, id` —
 * the order the Admin's page already opened in, so nothing staff see moves
 * until they reorder (the two member-facing lists, which listed by name, take
 * the Admin's order from now on, which is what #4303 asks). Deleted services
 * are numbered too, so a restored one keeps a distinct slot. No CHECK and no
 * UNIQUE: a position is a sort key, the id breaks a tie.
 */
exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('professional_services', 'position'))) {
    await knex.raw(
      'ALTER TABLE professional_services ADD COLUMN position INT UNSIGNED NOT NULL DEFAULT 0, ALGORITHM=INSTANT',
    );
  }
  await knex.raw(`
    UPDATE professional_services p
      JOIN (SELECT id, ROW_NUMBER() OVER (PARTITION BY gym_id ORDER BY is_system DESC, name ASC, id ASC) AS rn
              FROM professional_services
             WHERE gym_id IS NOT NULL) ranked ON ranked.id = p.id
       SET p.position = ranked.rn
     WHERE p.position = 0
  `);
};

exports.down = async () => {};
