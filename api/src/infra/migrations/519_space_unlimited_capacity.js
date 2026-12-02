/**
 * #3737 — a Space's maximum capacity may be Unlimited.
 *
 * `spaces.capacity` becomes nullable and NULL means Unlimited: the Space puts
 * no ceiling on the events held in it. `effectiveEventCapacity()` /
 * `effectiveEventCapacitySql()` (#3735) already skip an unset limit, so an
 * Unlimited Space leaves the Activity's and the Professional Service's finite
 * limits in charge. Every existing row keeps its number; nothing is backfilled.
 */
exports.up = async (knex) => {
  await knex.raw('ALTER TABLE spaces MODIFY capacity INT UNSIGNED NULL');
};

exports.down = async (knex) => {
  // An Unlimited space has no number to go back to; the largest a column of
  // this type holds keeps it effectively unlimited under NOT NULL.
  await knex.raw('UPDATE spaces SET capacity = 4294967295 WHERE capacity IS NULL');
  await knex.raw('ALTER TABLE spaces MODIFY capacity INT UNSIGNED NOT NULL');
};
