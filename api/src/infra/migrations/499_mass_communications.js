/**
 * #3562 — Send Mass Communication from Home.
 *
 * One row per bulk send: the idempotency key the Admin generates once per compose
 * (`send_key`, UNIQUE per gym, so a double-click or a retry of the same send can never
 * write the alerts twice), the subject and message, the recipient scopes as chosen and
 * the number of members the server resolved. The alerts themselves are ordinary
 * `staff_message` rows of `member_notifications` (#1390), written after this row;
 * `delivered_at` is stamped once they exist, so a key whose row has none is a send in
 * flight. Append-only apart from that stamp; `created_by` is #1182's plain-text actor.
 */
exports.up = async (knex) => {
  if (await knex.schema.hasTable('mass_communications')) return;
  await knex.raw(`
    CREATE TABLE mass_communications (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      gym_id CHAR(36) NOT NULL,
      send_key VARCHAR(64) NOT NULL,
      title VARCHAR(120) NOT NULL,
      message TEXT NOT NULL,
      scopes JSON NOT NULL,
      recipients INT UNSIGNED NOT NULL,
      delivered_at DATETIME NULL,
      created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
      created_by VARCHAR(255) NULL,
      UNIQUE KEY mass_comm_gym_send_key (gym_id, send_key),
      CONSTRAINT fk_mass_comm_gym FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE
    )
  `);
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('mass_communications');
};
