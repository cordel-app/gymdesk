/**
 * #4536 — `staff_booking_added` and `staff_booking_cancelled`, the Staff alerts
 * a member gets when staff book them into a session, or remove or cancel their
 * place on one.
 *
 * Same device as migrations 270, 364 and 425: `chk_member_notifications_type`
 * is dropped and re-added with 425's list plus two values, a strict superset,
 * so revalidation cannot fail on existing data. Rebuilds `member_notifications`
 * under ALGORITHM=COPY, LOCK=SHARED. Helpers are copied, never shared.
 */

const NOTIFICATION_TYPES = [
  'booking_confirmed',
  'waitlist_joined',
  'promoted_from_waitlist',
  'event_cancelled',
  'event_updated',
  'booking_reminder_24h',
  'booking_reminder_1h',
  'shared_training_approved',
  'shared_training_rejected',
  'recurring_booking_skipped',
  'event_reactivated',
  'waitlist_closed',
  'waitlist_removed',
  'booking_reminder_2h',
  'staff_message',
  'booking_cancelled_by_partner',
  'activity_discontinued',
  'family_booking_cancelled',
  // #4536 — staff booked, removed or cancelled the member's place.
  'staff_booking_added',
  'staff_booking_cancelled',
];

const NOTIFICATION_CHECK = 'chk_member_notifications_type';
const NEW_TYPES = ['staff_booking_added', 'staff_booking_cancelled'];

async function constraintExists(knex, table, name) {
  const [[row]] = await knex.raw(
    `SELECT COUNT(*) AS cnt FROM information_schema.TABLE_CONSTRAINTS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND CONSTRAINT_NAME = ?`,
    [table, name],
  );
  return row.cnt > 0;
}

async function checkAllows(knex, value) {
  const [[row]] = await knex.raw(
    `SELECT COUNT(*) AS cnt FROM information_schema.CHECK_CONSTRAINTS
     WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = ?
       AND CHECK_CLAUSE LIKE ?`,
    [NOTIFICATION_CHECK, `%${value}%`],
  );
  return row.cnt > 0;
}

/** Swap the CHECK unless it is already right (also repairs a missing one). */
async function setNotificationCheck(knex, types) {
  const exists = await constraintExists(knex, 'member_notifications', NOTIFICATION_CHECK);
  if (exists) {
    let right = true;
    for (const t of NEW_TYPES) {
      if ((await checkAllows(knex, t)) !== types.includes(t)) right = false;
    }
    if (right) return;
    await knex.raw(`ALTER TABLE member_notifications DROP CHECK ${NOTIFICATION_CHECK}`);
  }
  const values = types.map((t) => `'${t}'`).join(',');
  await knex.raw(
    `ALTER TABLE member_notifications ADD CONSTRAINT ${NOTIFICATION_CHECK} ` +
    `CHECK (type IN (${values}))`,
  );
}

exports.up = async (knex) => {
  await setNotificationCheck(knex, NOTIFICATION_TYPES);
};

exports.down = async (knex) => {
  const list = NEW_TYPES.map((t) => `'${t}'`).join(',');
  let deleted;
  do {
    const [res] = await knex.raw(
      `DELETE FROM member_notifications WHERE type IN (${list}) LIMIT 5000`,
    );
    deleted = res.affectedRows;
  } while (deleted === 5000);
  await setNotificationCheck(knex, NOTIFICATION_TYPES.filter((t) => !NEW_TYPES.includes(t)));
};
