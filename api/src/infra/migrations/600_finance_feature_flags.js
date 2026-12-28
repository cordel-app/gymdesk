/**
 * #4828 stage 1 — the Finance hierarchy's feature flags.
 *
 * Taxes leaves the Plans, Products & Promotions section for Finance → Tax, so its
 * row is renamed `financials.taxes` → `finance.tax.taxes` (migration 515's device:
 * the enabled/disabled choice and who last changed it travel with the key). The
 * `finance.tax` group is seeded from the current value of `financials`, the group
 * that gated Taxes until now, so a platform that had it off does not see Taxes
 * reappear.
 *
 * Every other Finance section is seeded off. A key with no row reads as enabled,
 * so the row is what keeps it off. Income keeps its `payments.*` keys: they also
 * gate the Member card and API routes outside Finance.
 */
const OLD_TAXES = 'financials.taxes';
const NEW_TAXES = 'finance.tax.taxes';

const SEEDED_OFF = [
  'finance.dashboard',
  'finance.expenses',
  'finance.expenses.suppliers',
  'finance.expenses.expenses',
  'finance.expenses.supplier_invoices',
  'finance.treasury',
  'finance.treasury.bank_accounts',
  'finance.treasury.reconciliation',
  'finance.treasury.financial_reports',
  'finance.tax.tax_reports',
  'finance.tax.verifactu',
];

exports.up = async (knex) => {
  const existing = await knex('feature_flags').where({ feature_key: NEW_TAXES }).first();
  if (existing) {
    await knex('feature_flags').where({ feature_key: OLD_TAXES }).del();
  } else {
    const updated = await knex('feature_flags')
      .where({ feature_key: OLD_TAXES })
      .update({ feature_key: NEW_TAXES });
    if (!updated) {
      await knex.raw(
        'INSERT IGNORE INTO feature_flags (feature_key, enabled, modified_at) VALUES (?, 1, UTC_TIMESTAMP())',
        [NEW_TAXES],
      );
    }
  }

  const parent = await knex('feature_flags').where({ feature_key: 'financials' }).first();
  await knex.raw(
    "INSERT IGNORE INTO feature_flags (feature_key, enabled, modified_at) VALUES ('finance.tax', ?, UTC_TIMESTAMP())",
    [parent ? parent.enabled : 1],
  );

  for (const key of SEEDED_OFF) {
    await knex.raw(
      'INSERT IGNORE INTO feature_flags (feature_key, enabled, modified_at) VALUES (?, 0, UTC_TIMESTAMP())',
      [key],
    );
  }
};

exports.down = async (knex) => {
  await knex('feature_flags').whereIn('feature_key', ['finance.tax', ...SEEDED_OFF]).del();
  await knex('feature_flags').where({ feature_key: NEW_TAXES }).update({ feature_key: OLD_TAXES });
};
