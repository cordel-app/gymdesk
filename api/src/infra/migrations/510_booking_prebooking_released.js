/**
 * #3648 stage 2: a Pre-booked session the system released.
 *
 * When the credit a Pre-booked session was waiting for is no longer due (the plan
 * ended or was paused after its billing failed terminally, the recurring Product
 * line ended), the confirmation pass cancels the booking and releases its place.
 * `prebooking_released_at` stamps that cancellation, so staff are told: Home's
 * *Pre-bookings released* task counts the released sessions that have not started
 * yet, so staff can book them again. A cancellation by a person never sets it.
 *
 * Nullable, no default, no backfill (nothing was released before this stage).
 * ADD COLUMN NULL is INSTANT in MySQL 8. No index: the one reader is Home's task,
 * already scoped by `gym_id` (indexed) and `status = 'cancelled'`.
 */
exports.up = async (knex) => {
  if (!(await knex.schema.hasColumn('calendar_event_bookings', 'prebooking_released_at'))) {
    await knex.raw('ALTER TABLE calendar_event_bookings ADD COLUMN prebooking_released_at DATETIME NULL');
  }
};

exports.down = async (knex) => {
  if (await knex.schema.hasColumn('calendar_event_bookings', 'prebooking_released_at')) {
    await knex.raw('ALTER TABLE calendar_event_bookings DROP COLUMN prebooking_released_at');
  }
};
