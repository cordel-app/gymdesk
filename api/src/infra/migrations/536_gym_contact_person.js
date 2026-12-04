/**
 * #3931: a gym's Contact Person and contact address, collected with its general
 * and fiscal information in one Cordel form.
 *
 * All nullable and with no backfill: an existing gym has no contact on file, and
 * inventing one would be a lie. `POST /platform/gyms` requires the four contact
 * fields (and a complete Tax Profile) for a new gym; the rule lives in
 * `domain/gymContact.ts`, so there is no CHECK here (`ADD CONSTRAINT` would
 * rebuild `gyms` under ALGORITHM=COPY). The address mirrors the fiscal address's
 * parts (migration 390) so the form can copy one onto the other.
 */

const GYM_COLUMNS = [
  ['contact_first_name', 'VARCHAR(100) NULL'],
  ['contact_last_name', 'VARCHAR(100) NULL'],
  ['contact_tax_id', 'VARCHAR(20) NULL'],
  ['contact_phone', 'VARCHAR(30) NULL'],
  ['contact_address', 'VARCHAR(500) NULL'],
  ['contact_address_line2', 'VARCHAR(255) NULL'],
  ['contact_postal_code', 'VARCHAR(20) NULL'],
  ['contact_city', 'VARCHAR(100) NULL'],
  ['contact_region', 'VARCHAR(100) NULL'],
  ['contact_country_code', 'CHAR(2) NULL'],
];

// One ALTER for the columns still missing: one INSTANT row version, rerun-safe.
exports.up = async (knex) => {
  const missing = [];
  for (const [col, def] of GYM_COLUMNS) {
    if (!(await knex.schema.hasColumn('gyms', col))) missing.push(`ADD COLUMN ${col} ${def}`);
  }
  if (missing.length > 0) await knex.raw(`ALTER TABLE gyms ${missing.join(', ')}`);
};

exports.down = async (knex) => {
  for (const [col] of [...GYM_COLUMNS].reverse()) {
    if (await knex.schema.hasColumn('gyms', col)) {
      await knex.raw(`ALTER TABLE gyms DROP COLUMN ${col}`);
    }
  }
};
