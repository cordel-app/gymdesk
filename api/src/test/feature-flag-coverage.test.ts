// #609/#610: the flags the admin menu gates on must exist and gate their API.
// Toggles flags directly in the DB and clears the 30 s middleware cache; the
// caller is a gym admin (not a superadmin), since superadmins bypass flags.

import { afterAll, beforeAll, afterEach, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { invalidateFeatureFlagsCache } from '../infra/featureFlags';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

const KEYS = ['organization.professional_services', 'financials.assigned_plans', 'finance.tax.taxes', 'financials.products', 'financials', 'finance.tax'];
let original: Record<string, number> = {};
let gymId: string;

async function setFlag(key: string, enabled: boolean) {
  await db.query('UPDATE feature_flags SET enabled = ? WHERE feature_key = ?', [enabled ? 1 : 0, key]);
  invalidateFeatureFlagsCache();
}

const get = (path: string) => request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

beforeAll(async () => {
  gymId = await createTestGym('Flag Coverage Gym');
  await createTestMembership(gymId, 'admin');
  const { rows } = await db.query<{ feature_key: string; enabled: number }>(
    `SELECT feature_key, enabled FROM feature_flags WHERE feature_key IN (${KEYS.map(() => '?').join(',')})`, KEYS,
  );
  original = Object.fromEntries(rows.map((r) => [r.feature_key, r.enabled]));
});

afterEach(async () => {
  for (const [k, v] of Object.entries(original)) await db.query('UPDATE feature_flags SET enabled = ? WHERE feature_key = ?', [v, k]);
  invalidateFeatureFlagsCache();
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('feature flag coverage (#609, #610)', () => {
  it('seeds the flags the admin menu gates on', () => {
    expect(Object.keys(original).sort()).toEqual([...KEYS].sort());
  });

  it('organization.professional_services now gates /professional-services', async () => {
    expect((await get('/professional-services')).status).toBe(200);
    await setFlag('organization.professional_services', false);
    expect((await get('/professional-services')).status).toBe(403);
  });

  it('finance.tax.taxes blocks Tax writes but not the shared Tax list', async () => {
    await setFlag('finance.tax.taxes', false);
    expect((await get('/taxes')).status).toBe(200);
    const res = await request.post('/taxes').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({ name: 'Blocked', rate: 10 });
    expect(res.status).toBe(403);
  });

  it('disabling Products (financials.products) no longer breaks the Tax dropdown other forms use', async () => {
    await setFlag('financials.products', false);
    expect((await get('/products')).status).toBe(403);
    expect((await get('/taxes')).status).toBe(200);
  });

  // #4828: Taxes lives in Finance → Tax, and its list also feeds the Plans and Products tax dropdowns.
  it('the Tax group flag blocks Tax writes, and the list only with Plans & Products off too', async () => {
    const create = () => request.post('/taxes').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
      .send({ name: 'Blocked by group', rate: 10 });
    await setFlag('finance.tax', false);
    expect((await get('/taxes')).status).toBe(200);
    expect((await create()).status).toBe(403);
    await setFlag('financials', false);
    expect((await get('/taxes')).status).toBe(403);
  });

  it('turning Plans, Products & Promotions off leaves Finance → Tax → Taxes working', async () => {
    await setFlag('financials', false);
    expect((await get('/taxes')).status).toBe(200);
    expect((await get('/membership-plans')).status).toBe(403);
  });
});

describe('the Finance hierarchy (#4828)', () => {
  it('seeds Taxes and its group on and every section without a page off', async () => {
    const { rows } = await db.query<{ feature_key: string; enabled: number }>(
      "SELECT feature_key, enabled FROM feature_flags WHERE feature_key LIKE 'finance.%'",
    );
    const flags = Object.fromEntries(rows.map((r) => [r.feature_key, Number(r.enabled)]));
    expect(flags).toEqual({
      'finance.dashboard': 0,
      'finance.expenses': 0,
      'finance.expenses.suppliers': 0,
      'finance.expenses.expenses': 0,
      'finance.expenses.expenses.recurring': 0,
      'finance.expenses.supplier_invoices': 0,
      'finance.treasury': 0,
      'finance.treasury.bank_accounts': 0,
      'finance.treasury.reconciliation': 0,
      'finance.treasury.financial_reports': 0,
      'finance.tax': 1,
      'finance.tax.taxes': 1,
      'finance.tax.tax_reports': 0,
      'finance.tax.verifactu': 0,
    });
  });

  it('no longer has the key Taxes had among Plans & Products', async () => {
    const { rows } = await db.query("SELECT 1 FROM feature_flags WHERE feature_key = 'financials.taxes'");
    expect(rows).toHaveLength(0);
  });
});
