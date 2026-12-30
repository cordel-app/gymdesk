/**
 * #4860 — a key per gym for the MONEI credentials of its members' stored cards.
 *
 * `gym_payment_token_keys` holds one random key per gym, never in plain text: `wrapped_key` is the
 * key encrypted by the application under `PAYMENT_TOKENS_ENCRYPTION_KEY`. It has the shape of
 * `gym_encryption_keys` (#4828) and nothing in common with it: the two never share a key. A gym's
 * current key is its highest version. `payment_methods.token_key_version` says which one encrypts
 * a card's `payment_token` and `sequence_id`; the composite foreign key stops a key that is still
 * in use from being deleted. NULL is a card stored before this: its token plain or under the
 * master key, its sequence id plain.
 *
 * `sequence_id` is widened to 512, as migration 588 did for `payment_token`, to fit the encrypted
 * form. Schema only: a migration has no access to the master key. The stored cards move to their
 * gym's key from Cordel or with `scripts/encrypt-payment-tokens.ts`, and keep working until then.
 *
 * A gym's hard delete clears payment_methods first, then gym_payment_token_keys: a key still in use
 * refuses to go. Adding the foreign key copies the table and holds its writes meanwhile.
 *
 * `down` refuses while a card is encrypted with a gym's key: nothing else could read it. Stop the
 * API, or put the previous one back, before running it.
 */
exports.config = { transaction: false };

const INDEX = 'payment_methods_token_key_index';
const FK = 'fk_payment_methods_token_key';

async function exists(knex, table, name, column) {
  const [rows] = await knex.raw(
    `SELECT 1 FROM information_schema.${table} WHERE table_schema = DATABASE() AND table_name = 'payment_methods' AND ${column} = ? LIMIT 1`,
    [name]);
  return rows.length > 0;
}

exports.up = async (knex) => {
  await knex.raw(`CREATE TABLE IF NOT EXISTS gym_payment_token_keys (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      gym_id CHAR(36) NOT NULL,
      version INT UNSIGNED NOT NULL,
      wrapped_key VARCHAR(255) NOT NULL,
      created_at DATETIME NOT NULL DEFAULT (UTC_TIMESTAMP()),
      created_by VARCHAR(255) NULL,
      UNIQUE KEY gym_payment_token_keys_gym_version_unique (gym_id, version),
      CONSTRAINT fk_gym_payment_token_keys_gym FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE CASCADE
    )`);
  await knex.raw('ALTER TABLE payment_methods MODIFY COLUMN sequence_id VARCHAR(512) NULL');
  if (!(await knex.schema.hasColumn('payment_methods', 'token_key_version'))) {
    await knex.raw('ALTER TABLE payment_methods ADD COLUMN token_key_version INT UNSIGNED NULL AFTER sequence_id');
  }
  if (!(await exists(knex, 'statistics', INDEX, 'index_name'))) {
    await knex.raw(`ALTER TABLE payment_methods ADD INDEX ${INDEX} (gym_id, token_key_version)`);
  }
  if (!(await exists(knex, 'table_constraints', FK, 'constraint_name'))) {
    await knex.raw(`ALTER TABLE payment_methods ADD CONSTRAINT ${FK}
      FOREIGN KEY (gym_id, token_key_version) REFERENCES gym_payment_token_keys (gym_id, version)`);
  }
};

exports.down = async (knex) => {
  if (await knex.schema.hasColumn('payment_methods', 'token_key_version')) {
    const [rows] = await knex.raw(
      `SELECT COUNT(*) AS n FROM payment_methods
        WHERE token_key_version IS NOT NULL OR payment_token LIKE 'v2:%' OR sequence_id LIKE 'v2:%' OR CHAR_LENGTH(sequence_id) > 255`);
    if (Number(rows[0].n) > 0) throw new Error(`Cannot roll back: ${rows[0].n} stored cards are encrypted with their gym's key`);
  }
  if (await exists(knex, 'table_constraints', FK, 'constraint_name')) {
    await knex.raw(`ALTER TABLE payment_methods DROP FOREIGN KEY ${FK}`);
  }
  if (await exists(knex, 'statistics', INDEX, 'index_name')) {
    await knex.raw(`ALTER TABLE payment_methods DROP INDEX ${INDEX}`);
  }
  if (await knex.schema.hasColumn('payment_methods', 'token_key_version')) {
    await knex.raw('ALTER TABLE payment_methods DROP COLUMN token_key_version');
  }
  await knex.raw('ALTER TABLE payment_methods MODIFY COLUMN sequence_id VARCHAR(255) NULL');
  await knex.schema.dropTableIfExists('gym_payment_token_keys');
};
