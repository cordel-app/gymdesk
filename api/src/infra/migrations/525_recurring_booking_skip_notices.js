/**
 * #3804: the recurring-booking skip alert's dedupe moves off the alert rows.
 *
 * The recurring-booking run (#647) alerts a Member once per (slot, date) it could
 * not book, and it knew "already alerted" by reading its own `member_notifications`
 * rows back over a 120-day lookback. #3804's daily retention job deletes every alert
 * older than 30 days, while a skipped date can be alerted up to two months ahead, so
 * reading the alert rows would alert the same date a second time once its first alert
 * was deleted.
 *
 * One row per alerted (gym, member, slot, date), UNIQUE, written beside the alert;
 * the retention job prunes a row once its date has passed (nothing re-examines a past
 * date). The existing skip alerts for dates still ahead are copied in (INSERT IGNORE, safe to re-run), so
 * no Member is alerted again by the switch. A row belongs to its Member (cascade).
 */
const TABLE = 'recurring_booking_skip_notices';

exports.up = async (knex) => {
  if (!(await knex.schema.hasTable(TABLE))) {
    await knex.raw(`
      CREATE TABLE ${TABLE} (
        id         INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
        gym_id     CHAR(36)     NOT NULL,
        member_id  INT UNSIGNED NOT NULL,
        slot_key   VARCHAR(191) NOT NULL,
        skip_date  DATE         NOT NULL,
        created_at DATETIME     NOT NULL DEFAULT (UTC_TIMESTAMP()),
        UNIQUE KEY rbsn_member_slot_date (gym_id, member_id, slot_key, skip_date),
        KEY rbsn_skip_date_idx (skip_date),
        CONSTRAINT rbsn_gym_fk FOREIGN KEY (gym_id) REFERENCES gyms(id) ON DELETE CASCADE,
        CONSTRAINT rbsn_member_fk FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
      ) ENGINE=InnoDB
    `);
  }

  await knex.raw(`
    INSERT IGNORE INTO ${TABLE} (gym_id, member_id, slot_key, skip_date, created_at)
    SELECT mn.gym_id, mn.member_id,
           JSON_UNQUOTE(JSON_EXTRACT(mn.payload, '$.slot_key')),
           CAST(JSON_UNQUOTE(JSON_EXTRACT(mn.payload, '$.date')) AS DATE),
           mn.created_at
      FROM member_notifications mn
     WHERE mn.type = 'recurring_booking_skipped'
       AND JSON_UNQUOTE(JSON_EXTRACT(mn.payload, '$.slot_key')) IS NOT NULL
       AND CHAR_LENGTH(JSON_UNQUOTE(JSON_EXTRACT(mn.payload, '$.slot_key'))) <= 191
       AND JSON_UNQUOTE(JSON_EXTRACT(mn.payload, '$.date')) REGEXP '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
       AND CAST(JSON_UNQUOTE(JSON_EXTRACT(mn.payload, '$.date')) AS DATE) IS NOT NULL
       AND CAST(JSON_UNQUOTE(JSON_EXTRACT(mn.payload, '$.date')) AS DATE) >= UTC_DATE()
  `);
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists(TABLE);
};
