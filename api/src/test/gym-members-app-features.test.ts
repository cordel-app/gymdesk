// #4053 — the Members App feature toggles are the gym's: Settings → Gym Settings
// reads and writes them (`/system/gym-settings`), `/me/gyms` serves them to the
// Members App, a theme change does not move them, and migration 550 carried
// each gym's value over from its theme.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { MEMBERS_APP_FEATURE_DEFAULTS } from '../domain/membersAppFeatures';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request, eventually } from './helpers';

let gymId: string;
let otherGymId: string;
let trainerGymId: string;

const h = (gid: string) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gid });
const put = (gid: string, body: unknown) =>
  request.put('/system/gym-settings/members-app-features').set(h(gid)).send(body as object);
const stored = async (gid: string) =>
  (await db.query<any>('SELECT members_app_features FROM gyms WHERE id = ?', [gid])).rows[0].members_app_features;

async function insertTheme(gymOwner: string | null, tokens: object): Promise<string> {
  const { rows } = await db.query<any>('SELECT UUID() AS id');
  const id = rows[0].id as string;
  await db.query(
    `INSERT INTO themes (id, gym_id, name, slug, status, tokens, created_at)
     VALUES (?, ?, ?, ?, 'active', ?, UTC_TIMESTAMP())`,
    [id, gymOwner, `Features Theme ${id.slice(0, 8)}`, `features-theme-${id.slice(0, 8)}`, JSON.stringify(tokens)],
  );
  return id;
}

beforeAll(async () => {
  gymId = await createTestGym('Members App Features Gym');
  otherGymId = await createTestGym('Members App Features Other Gym');
  trainerGymId = await createTestGym('Members App Features Trainer Gym');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  await createTestMembership(trainerGymId, 'trainer_performance');
});

afterAll(async () => {
  await db.query("DELETE FROM themes WHERE name LIKE 'Features Theme %'");
  await cleanupTestGyms();
  await db.end();
});

describe('GET /system/gym-settings — members_app_features', () => {
  it('reads an empty map (every toggle at its default) before anything is configured', async () => {
    const res = await request.get('/system/gym-settings').set(h(gymId));
    expect(res.status).toBe(200);
    expect(res.body.members_app_features).toEqual({});
  });
});

describe('PUT /system/gym-settings/members-app-features', () => {
  it('401 unauthenticated, 403 without SYSTEM write', async () => {
    expect((await request.put('/system/gym-settings/members-app-features').set('x-gym-id', gymId)
      .send({ members_app_features: { showPayments: false } })).status).toBe(401);
    expect((await put(trainerGymId, { members_app_features: { showPayments: false } })).status).toBe(403);
  });

  it('400 for a missing map, an unknown key or a non-boolean', async () => {
    for (const body of [{}, { members_app_features: { nope: true } }, { members_app_features: { showPayments: 'no' } }]) {
      const res = await put(gymId, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(await stored(gymId)).toBeNull();
  });

  it('stores only the non-default toggles, keeps what the body does not mention, and null resets', async () => {
    let res = await put(gymId, { members_app_features: { showPayments: false, showTodaysNutritionPlanHome: true, showPurchases: true } });
    expect(res.status).toBe(200);
    expect(res.body.members_app_features).toEqual({ showPayments: false, showTodaysNutritionPlanHome: true });

    res = await put(gymId, { members_app_features: { showBillingEventSimulation: true } });
    expect(res.body.members_app_features)
      .toEqual({ showPayments: false, showTodaysNutritionPlanHome: true, showBillingEventSimulation: true });

    res = await put(gymId, { members_app_features: { showTodaysNutritionPlanHome: null, showBillingEventSimulation: false } });
    expect(res.body.members_app_features).toEqual({ showPayments: false });

    // Another gym is untouched.
    expect((await request.get('/system/gym-settings').set(h(otherGymId))).body.members_app_features).toEqual({});
  });

  it('writes an audit row against the gym', async () => {
    // recordAudit() writes after the response, so the previous test's three rows land
    // late and in any order: wait for the last change's row, not for the newest one.
    const saved = await eventually(async () => {
      const { rows } = await db.query<any>(
        `SELECT new_values FROM audit_logs WHERE gym_id = ? AND entity_type = 'gym'`,
        [gymId],
      );
      return rows.map((r: any) =>
        (typeof r.new_values === 'string' ? JSON.parse(r.new_values) : r.new_values).members_app_features);
    }, (maps) => maps.length >= 3);
    expect(saved).toHaveLength(3);
    expect(saved).toContainEqual({ showPayments: false });
  });
});

describe('GET /me/gyms — the gym\'s toggles, independent of its theme', () => {
  it('reports every toggle resolved, and a theme carrying a different (legacy) map changes nothing', async () => {
    await createTestMembership(gymId, 'member').catch(() => undefined);
    const themeId = await insertTheme(gymId, { membersAppFeatures: { showPayments: true, showTodaysNutritionPlanHome: true } });
    await db.query('UPDATE gyms SET theme_id = ? WHERE id = ?', [themeId, gymId]);

    const res = await request.get('/me/gyms').set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);
    const gym = (res.body as any[]).find((g) => g.id === gymId);
    expect(gym.theme.id).toBe(themeId);
    expect(gym.members_app_features).toEqual({ ...MEMBERS_APP_FEATURE_DEFAULTS, showPayments: false });

    await db.query('UPDATE gyms SET theme_id = NULL WHERE id = ?', [gymId]);
    const again = (await request.get('/me/gyms').set('Authorization', TEST_AUTH_HEADER)).body.find((g: any) => g.id === gymId);
    expect(again.members_app_features.showPayments).toBe(false);
  });
});

describe('migration 550 carries each gym\'s value over from its theme', () => {
  const knexLike = {
    raw: async (sql: string, bindings: unknown[] = []) => [(await db.query<any>(sql, bindings as any[])).rows],
  };
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const migration = require('../infra/migrations/550_gym_members_app_features.js');

  it('fills a NULL gym from its theme, leaves a gym with no map NULL and never overwrites a stored value', async () => {
    const fromTheme = await createTestGym('Members App Features Backfill Gym');
    const noMap = await createTestGym('Members App Features No Map Gym');
    const alreadySet = await createTestGym('Members App Features Set Gym');
    const withMap = await insertTheme(null, { membersAppFeatures: { showPurchases: false } });
    const withoutMap = await insertTheme(null, { membersApp: {} });
    await db.query('UPDATE gyms SET theme_id = ? WHERE id IN (?, ?)', [withMap, fromTheme, alreadySet]);
    await db.query('UPDATE gyms SET theme_id = ? WHERE id = ?', [withoutMap, noMap]);
    await db.query(`UPDATE gyms SET members_app_features = '{"showPayments": false}' WHERE id = ?`, [alreadySet]);

    await migration.up(knexLike);

    const asObject = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v);
    expect(asObject(await stored(fromTheme))).toEqual({ showPurchases: false });
    expect(await stored(noMap)).toBeNull();
    expect(asObject(await stored(alreadySet))).toEqual({ showPayments: false });
    // The theme's own tokens are left as they were.
    const { rows } = await db.query<any>('SELECT tokens FROM themes WHERE id = ?', [withMap]);
    expect(asObject(rows[0].tokens).membersAppFeatures).toEqual({ showPurchases: false });
  });
});
