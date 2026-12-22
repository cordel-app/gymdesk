/**
 * #4688 — `payment_methods.payment_token` VARCHAR(255) → VARCHAR(512), so it fits the encrypted
 * form (`v1:` + base64 of IV, tag and ciphertext: 383 characters for a 255-character token).
 *
 * Schema only: a migration has no access to `PAYMENT_TOKENS_ENCRYPTION_KEY`. The stored rows are
 * encrypted by `scripts/encrypt-payment-tokens.ts`, and a plain one keeps working until then.
 * Widening changes metadata only; `down` rebuilds the table.
 *
 * `down` refuses while a token is encrypted: the code before this one does not know the
 * `v1:` form and would send it to MONEI as the token.
 */
const setWidth = (knex, width) =>
  knex.raw(`ALTER TABLE payment_methods MODIFY COLUMN payment_token VARCHAR(${width}) NULL`);

exports.up = (knex) => setWidth(knex, 512);

exports.down = async (knex) => {
  const [rows] = await knex.raw(
    "SELECT COUNT(*) AS n FROM payment_methods WHERE payment_token REGEXP '^v[0-9]+:' OR CHAR_LENGTH(payment_token) > 255");
  if (Number(rows[0].n) > 0) {
    throw new Error(`Cannot roll back payment_methods.payment_token: ${rows[0].n} stored tokens are encrypted or longer than 255 characters`);
  }
  await setWidth(knex, 255);
};
