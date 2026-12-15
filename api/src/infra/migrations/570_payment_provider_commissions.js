/**
 * #4455 — a Payment Provider carries its commissions.
 *
 * Three configuration values on the Cordel-level `payment_providers` catalogue
 * (migration 175), captured and edited only — nothing reads them for a payment,
 * a charge, a refund, a settlement or a report yet:
 *   - `provider_fixed_fee`        — the provider's fixed fee per transaction, in
 *                                   euros (DECIMAL(10,2), the money convention).
 *   - `provider_percentage_fee`   — the provider's percentage fee per transaction.
 *   - `cordel_percentage_fee`     — Cordel's own percentage fee per transaction.
 * The two percentages are DECIMAL(5,2), the shape `tax_rate_percent` and
 * `direct_discount_percent` already use.
 *
 * NOT NULL DEFAULT 0.00, so every existing provider reads "no commission" and
 * nothing about it changes. The CHECKs are the backstop behind the router's 400:
 * the fee is non-negative and each percentage lies within 0–100.
 *
 * Every step is guarded through information_schema (migrations 134/140/155 set
 * the precedent): MySQL DDL is non-transactional, so a re-run after a crash
 * midway must finish the job instead of skipping it.
 */

const TABLE = 'payment_providers';

const COLUMNS = [
  ['provider_fixed_fee', 'DECIMAL(10,2) NOT NULL DEFAULT 0.00', 'status'],
  ['provider_percentage_fee', 'DECIMAL(5,2) NOT NULL DEFAULT 0.00', 'provider_fixed_fee'],
  ['cordel_percentage_fee', 'DECIMAL(5,2) NOT NULL DEFAULT 0.00', 'provider_percentage_fee'],
];

const CHECKS = [
  ['chk_payment_providers_provider_fixed_fee', 'provider_fixed_fee >= 0'],
  ['chk_payment_providers_provider_percentage_fee', 'provider_percentage_fee >= 0 AND provider_percentage_fee <= 100'],
  ['chk_payment_providers_cordel_percentage_fee', 'cordel_percentage_fee >= 0 AND cordel_percentage_fee <= 100'],
];

async function hasCheck(knex, name) {
  const [rows] = await knex.raw(
    'SELECT 1 FROM information_schema.CHECK_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = ?',
    [name],
  );
  return rows.length > 0;
}

exports.up = async (knex) => {
  for (const [column, definition, after] of COLUMNS) {
    if (!(await knex.schema.hasColumn(TABLE, column))) {
      await knex.raw(`ALTER TABLE ${TABLE} ADD COLUMN ${column} ${definition} AFTER ${after}`);
    }
  }
  for (const [name, expression] of CHECKS) {
    if (!(await hasCheck(knex, name))) {
      await knex.raw(`ALTER TABLE ${TABLE} ADD CONSTRAINT ${name} CHECK (${expression})`);
    }
  }
};

exports.down = async (knex) => {
  for (const [name] of [...CHECKS].reverse()) {
    if (await hasCheck(knex, name)) {
      await knex.raw(`ALTER TABLE ${TABLE} DROP CHECK ${name}`);
    }
  }
  for (const [column] of [...COLUMNS].reverse()) {
    if (await knex.schema.hasColumn(TABLE, column)) {
      await knex.raw(`ALTER TABLE ${TABLE} DROP COLUMN ${column}`);
    }
  }
};
