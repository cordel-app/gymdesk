/**
 * #3648 stage 1: a **Pre-booked** session.
 *
 * Staff pre-book a member's recurring Professional Service slots for the rolling
 * two-month window. A date whose service has no available unit yet, for a member
 * holding a renewing source of that service (a plan Session Benefit or a recurring
 * Product line), is still booked: the row is an ordinary `booked` one — so every
 * capacity, waitlist and duplicate rule counts it and nobody else can take the
 * place — with `prebooked_at` set and **no** `professional_service_reservations`
 * row, so it debits and reserves nothing. Confirming it (a unit became available)
 * writes the reservation and clears `prebooked_at` in one statement sequence
 * (`api/src/api/prebookings.ts`).
 *
 * Nullable, no default, no backfill: every existing `booked` row is a Booked one.
 * ADD COLUMN NULL is INSTANT in MySQL 8. The index serves the confirmation pass,
 * whose nightly call is unscoped and selects `prebooked_at IS NOT NULL` alone
 * (a handful of rows among every booking the gym ever had).
 */
exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('calendar_event_bookings', 'prebooked_at'))) {
    await knex.raw('ALTER TABLE calendar_event_bookings ADD COLUMN prebooked_at DATETIME NULL');
  }
  const [idx] = await knex.raw(
    "SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'calendar_event_bookings' AND INDEX_NAME = 'ceb_prebooked'",
  );
  if (idx.length === 0) {
    await knex.raw('CREATE INDEX ceb_prebooked ON calendar_event_bookings (prebooked_at)');
  }
};

exports.down = async (knex) => {
  const [idx] = await knex.raw(
    "SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'calendar_event_bookings' AND INDEX_NAME = 'ceb_prebooked'",
  );
  if (idx.length > 0) await knex.raw('DROP INDEX ceb_prebooked ON calendar_event_bookings');
  if (await knex.schema.hasColumn('calendar_event_bookings', 'prebooked_at')) {
    await knex.raw('ALTER TABLE calendar_event_bookings DROP COLUMN prebooked_at');
  }
};
