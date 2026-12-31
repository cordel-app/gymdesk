/**
 * #4874 — who has one of the two apps open in a gym, for Home's Platform Status card.
 *
 * One row per open tab or app (`connection_id`, a random id the client keeps in memory), refreshed by
 * its heartbeat. A row not refreshed for a while no longer counts (`domain/platformPresence.ts`), and is
 * deleted soon after: this is live state, not a history. `user_id` is the Clerk id, as in
 * `gym_memberships`; nothing outside the count reads it.
 */
exports.up = async (knex) => {
  await knex.raw(`CREATE TABLE IF NOT EXISTS gym_presence (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      gym_id CHAR(36) NOT NULL,
      platform VARCHAR(20) NOT NULL,
      user_id VARCHAR(255) NOT NULL,
      connection_id CHAR(32) NOT NULL,
      last_seen_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
      UNIQUE KEY gym_presence_connection_unique (gym_id, platform, user_id, connection_id),
      KEY gym_presence_last_seen_index (last_seen_at),
      CONSTRAINT gym_presence_platform_check CHECK (platform IN ('admin_app', 'members_app')),
      CONSTRAINT fk_gym_presence_gym FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE
    )`);
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('gym_presence');
};
