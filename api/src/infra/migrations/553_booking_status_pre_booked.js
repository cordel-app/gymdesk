/**
 * #4098 — a Pre-booked session is the explicit booking status `pre_booked`.
 *
 * #3648 stored a Pre-booked session as an ordinary `booked` row with
 * `prebooked_at` set. From now on it is `status = 'pre_booked'`: it holds the
 * place exactly as `booked` does (capacity, the member's roster, the duplicate
 * key — `active_booking_key` is non-NULL for every status but `cancelled`, so
 * the UNIQUE `ceb_event_active_unique` already covers it), and it holds no
 * `professional_service_reservations` row, so the balance is untouched.
 *
 * 1. `chk_ceb_status` (migration 132) admits `pre_booked`.
 * 2. Backfill: every `booked` row with `prebooked_at` set — exactly the rows the
 *    #3648 writers left Pre-booked (the confirmation pass cleared the column) —
 *    becomes `pre_booked`. `prebooked_at` is kept as history: when the session
 *    was pre-booked. It no longer decides the state.
 *
 * `down` moves the rows back to `booked` (their `prebooked_at` still set, which
 * is #3648's shape) before narrowing the CHECK again.
 */
const NEW_CLAUSE = "status IN ('booked','pre_booked','waitlisted','cancelled')";
const OLD_CLAUSE = "status IN ('booked','waitlisted','cancelled')";

async function checkClause(knex) {
  const [rows] = await knex.raw(
    `SELECT CHECK_CLAUSE FROM information_schema.CHECK_CONSTRAINTS
      WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'chk_ceb_status'`);
  return rows[0]?.CHECK_CLAUSE ?? null;
}

async function replaceCheck(knex, clause) {
  const existing = await checkClause(knex);
  // One statement, so the table is never without the constraint.
  await knex.raw(existing
    ? `ALTER TABLE calendar_event_bookings DROP CHECK chk_ceb_status, ADD CONSTRAINT chk_ceb_status CHECK (${clause})`
    : `ALTER TABLE calendar_event_bookings ADD CONSTRAINT chk_ceb_status CHECK (${clause})`);
}

exports.up = async (knex) => {
  if (!((await checkClause(knex)) ?? '').includes('pre_booked')) {
    await replaceCheck(knex, NEW_CLAUSE);
  }
  await knex.raw(
    "UPDATE calendar_event_bookings SET status = 'pre_booked' WHERE status = 'booked' AND prebooked_at IS NOT NULL");
};

exports.down = async (knex) => {
  await knex.raw(
    "UPDATE calendar_event_bookings SET status = 'booked', prebooked_at = COALESCE(prebooked_at, UTC_TIMESTAMP()) WHERE status = 'pre_booked'");
  if (await checkClause(knex)) await replaceCheck(knex, OLD_CLAUSE);
};
