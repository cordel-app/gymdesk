/**
 * #3989 — the display order of a gym's Membership Plans.
 *
 * `membership_plans.position` is the order staff set by dragging a Plan in the
 * Admin's Plans section (card and list views alike) and the order the Members
 * App lists the plans a member may choose. It is written only by
 * `PUT /membership-plans/order` (reassigning the positions the dragged plans
 * already hold, `reorderPositions()` in `domain/displayOrder.ts`) and by the
 * two insert paths, which append a new plan after the gym's last one.
 *
 * Backfill: each gym's plans, numbered 1..n by name then id — the order the
 * Members App already showed (`ORDER BY mp.name`), so nothing a member sees
 * moves until staff reorder. Deleted plans are numbered too, so a restored one
 * keeps a distinct slot. No CHECK and no UNIQUE: a position is a sort key, the
 * id breaks a tie.
 */
exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('membership_plans', 'position'))) {
    await knex.raw(
      'ALTER TABLE membership_plans ADD COLUMN position INT UNSIGNED NOT NULL DEFAULT 0, ALGORITHM=INSTANT',
    );
  }
  await knex.raw(`
    UPDATE membership_plans mp
      JOIN (SELECT id, ROW_NUMBER() OVER (PARTITION BY gym_id ORDER BY name ASC, id ASC) AS rn
              FROM membership_plans) ranked ON ranked.id = mp.id
       SET mp.position = ranked.rn
     WHERE mp.position = 0
  `);
};

exports.down = async () => {};
