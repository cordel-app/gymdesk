/**
 * #4607 — the display order of Cordel's Base Professional Services.
 *
 * Migration 561 (#4303) gave every gym's services a `position`; a Base service
 * (`gym_id IS NULL`) kept the column's default 0 because no list read it — the
 * Base page listed by name. #4607's Duplicate places the copy immediately below
 * its source, which a name order cannot express, so the Base page now orders by
 * `position, id` like a gym's page, a new Base service goes after the last one
 * and a duplicate takes the slot below its source.
 *
 * Backfill: the Base services numbered 1..n by `name, id` — the order the page
 * already opened in, so nothing a superadmin sees moves. Deleted Base services
 * are numbered too, so a restored one keeps a distinct slot. Only rows still at
 * 0 are written, so a rerun changes nothing. No DDL: the column exists (561).
 */
exports.up = async (knex) => {
  await knex.raw(`
    UPDATE professional_services p
      JOIN (SELECT id, ROW_NUMBER() OVER (ORDER BY name ASC, id ASC) AS rn
              FROM professional_services
             WHERE gym_id IS NULL) ranked ON ranked.id = p.id
       SET p.position = ranked.rn
     WHERE p.gym_id IS NULL AND p.position = 0
  `);
};

exports.down = async () => {};
