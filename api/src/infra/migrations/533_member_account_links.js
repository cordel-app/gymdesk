/**
 * #3859 — a Clerk account link for a Member whose email already has a Clerk account.
 *
 * Gymdesk sends no email (option 2 on the ticket): staff create the link and send it
 * themselves. One row per created link, append-only apart from the two stamps that
 * close it:
 *
 * - `token_hash` is the SHA-256 (hex) of the secret in the URL. The secret itself is
 *   shown once, in the creation response, and never stored, logged or read back.
 * - `email` is the Member's email when the link was created. The redemption requires
 *   the Member's current email to still be that one and the signed-in Clerk account to
 *   hold it as a verified address, so a link outlives no email change.
 * - `expires_at` is set by the writer (`ACCOUNT_LINK_TTL_DAYS`) and compared in SQL.
 * - `superseded_at` is stamped on every open link of the Member when a new one is
 *   created, so only the latest link works.
 * - `used_at` / `used_by_clerk_user_id` are stamped once, in the transaction that
 *   links the Member.
 *
 * The rows are the history the Admin's Clerk Invitation line reads (latest created,
 * latest used). A row belongs to its Member and gym (cascade).
 */
const TABLE = 'member_account_links';

exports.up = async (knex) => {
  if (await knex.schema.hasTable(TABLE)) return;
  await knex.raw(`
    CREATE TABLE ${TABLE} (
      id                    INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      gym_id                CHAR(36)     NOT NULL,
      member_id             INT UNSIGNED NOT NULL,
      token_hash            CHAR(64)     NOT NULL,
      email                 VARCHAR(255) NOT NULL,
      expires_at            DATETIME     NOT NULL,
      superseded_at         DATETIME     NULL,
      used_at               DATETIME     NULL,
      used_by_clerk_user_id VARCHAR(255) NULL,
      created_at            DATETIME     NOT NULL DEFAULT (UTC_TIMESTAMP()),
      created_by            VARCHAR(255) NULL,
      UNIQUE KEY mal_token_hash_unique (token_hash),
      KEY mal_member_created_idx (gym_id, member_id, created_at),
      CONSTRAINT mal_gym_fk FOREIGN KEY (gym_id) REFERENCES gyms(id) ON DELETE CASCADE,
      CONSTRAINT mal_member_fk FOREIGN KEY (member_id) REFERENCES members(id) ON DELETE CASCADE
    ) ENGINE=InnoDB
  `);
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists(TABLE);
};
