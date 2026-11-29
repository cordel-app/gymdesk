// Tests for themes.ts router (/platform/themes — superadmin base themes CRUD)
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createClerkClient } from '@clerk/backend';
import { db } from '../infra/db';
import { defaultTokens as defaultTokensFixture } from '../domain/themeTokens';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  request,
} from './helpers';

let gymId: string;
let orgThemeId: string;
let baseThemeId: string;

const superadminUser = {
  publicMetadata: { platform_role: 'superadmin' },
  fullName: 'Test Admin',
  firstName: 'Test',
  lastName: 'Admin',
};

const regularUser = {
  publicMetadata: {},
  fullName: 'Test User',
  firstName: 'Test',
  lastName: 'User',
};

// The clerkClient instance is created once at module load in tenantContext.ts.
// We reach into the mocked factory's return value to swap getUser's behaviour.
function mockAsSuperadmin() {
  const client = vi.mocked(createClerkClient).mock.results[0]?.value;
  if (client) vi.mocked(client.users.getUser).mockResolvedValue(superadminUser as any);
}

function mockAsNonSuperadmin() {
  const client = vi.mocked(createClerkClient).mock.results[0]?.value;
  if (client) vi.mocked(client.users.getUser).mockResolvedValue(regularUser as any);
}

beforeAll(async () => {
  gymId = await createTestGym('ThemesTestGym');

  // Insert a custom org theme (gym_id = gymId) to test tenant isolation
  await db.query(
    `INSERT INTO themes (id, gym_id, is_system_default, name, status, tokens, created_at)
     VALUES (UUID(), ?, 0, 'Org Theme Test', 'active', '{}', UTC_TIMESTAMP())`,
    [gymId],
  );
  const { rows: orgThemeRows } = await db.query<{ id: string }>(
    "SELECT id FROM themes WHERE gym_id = ? AND name = 'Org Theme Test' LIMIT 1",
    [gymId],
  );
  orgThemeId = orgThemeRows[0].id;

  // Find an existing base theme (gym_id IS NULL) seeded by migrations
  const { rows: baseRows } = await db.query<{ id: string }>(
    'SELECT id FROM themes WHERE gym_id IS NULL AND deleted_at IS NULL LIMIT 1',
  );
  baseThemeId = baseRows[0]?.id;
});

afterAll(async () => {
  // Remove org themes before gym rows (FK order)
  await db.query(
    'DELETE FROM themes WHERE gym_id IN (SELECT id FROM gyms WHERE slug LIKE ?)',
    ['test-%'],
  );
  // Remove base themes created by these tests
  await db.query(
    "DELETE FROM themes WHERE gym_id IS NULL AND name LIKE 'Test Base Theme%'",
  );
  await cleanupTestGyms();
  await db.end();
});

// ─── Auth guard ───────────────────────────────────────────────────────────────

describe('Auth', () => {
  it('returns 401 without auth header', async () => {
    const res = await request.get('/platform/themes');
    expect(res.status).toBe(401);
  });

  it('returns 403 for authenticated non-superadmin user', async () => {
    mockAsNonSuperadmin();
    const res = await request
      .get('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(403);
  });
});

// ─── GET /platform/themes ─────────────────────────────────────────────────────

describe('GET /platform/themes', () => {
  beforeAll(() => mockAsSuperadmin());

  it('returns 200 with an array of base themes', async () => {
    const res = await request
      .get('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });

  it('never includes org-owned themes (gym_id != null)', async () => {
    const res = await request
      .get('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);
    const ids = res.body.map((t: any) => t.id);
    expect(ids).not.toContain(orgThemeId);
  });

  it('all returned themes have type === "system"', async () => {
    const res = await request
      .get('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);
    for (const theme of res.body) {
      expect(theme.type).toBe('system');
    }
  });

  it('each theme includes a tokens field (required for color preview)', async () => {
    const res = await request
      .get('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);
    for (const theme of res.body) {
      expect(theme.tokens).toBeDefined();
      expect(typeof theme.tokens).toBe('object');
    }
  });
});

// ─── GET /platform/themes/:id ─────────────────────────────────────────────────

describe('GET /platform/themes/:id', () => {
  beforeAll(() => mockAsSuperadmin());

  it('returns 200 for a valid base theme', async () => {
    if (!baseThemeId) return;
    const res = await request
      .get(`/platform/themes/${baseThemeId}`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);
    expect(res.body.id).toBe(baseThemeId);
    expect(res.body.type).toBe('system');
  });

  it('returns 404 for an org-owned theme id', async () => {
    const res = await request
      .get(`/platform/themes/${orgThemeId}`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(404);
  });

  it('includes the plain-text audit fields', async () => {
    if (!baseThemeId) return;
    const res = await request
      .get(`/platform/themes/${baseThemeId}`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);
    expect('deleted_by' in res.body).toBe(true);
    expect('created_by' in res.body).toBe(true);
    expect('modified_by' in res.body).toBe(true);
  });

  it('returns 404 for a non-existent id', async () => {
    const res = await request
      .get('/platform/themes/00000000-0000-0000-0000-000000000000')
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(404);
  });
});

// ─── POST /platform/themes ────────────────────────────────────────────────────

describe('POST /platform/themes', () => {
  beforeAll(() => mockAsSuperadmin());

  it('creates a base theme (gym_id IS NULL, is_system_default = false)', async () => {
    const res = await request
      .post('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Test Base Theme Alpha', description: 'Created by test' });
    expect(res.status).toBe(201);
    expect(res.body.type).toBe('system');
    expect(res.body.is_system_default).toBe(false);
    expect(res.body.name).toBe('Test Base Theme Alpha');
  });

  it('accepts status: active on creation', async () => {
    const res = await request
      .post('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Test Base Theme Active Status', status: 'active' });
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('active');
  });

  it('returns 400 for invalid status on creation', async () => {
    const res = await request
      .post('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Test Base Theme Bad Status', status: 'deleted' });
    expect(res.status).toBe(400);
  });

  it('returns 400 when name is missing', async () => {
    const res = await request
      .post('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ description: 'No name' });
    expect(res.status).toBe(400);
  });

  it('returns 409 on duplicate name', async () => {
    await request
      .post('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Test Base Theme Duplicate' });
    const res = await request
      .post('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Test Base Theme Duplicate' });
    expect(res.status).toBe(409);
  });

  it('returns 400 for invalid token hex color', async () => {
    const res = await request
      .post('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({
        name: 'Test Base Theme Bad Tokens',
        tokens: { colors: { pageBackground: 'not-a-hex' } },
      });
    expect(res.status).toBe(400);
  });

  it('defaults logo_contains_gym_name to true when omitted', async () => {
    const res = await request
      .post('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Test Base Theme Logo Flag Default' });
    expect(res.status).toBe(201);
    expect(res.body.logo_contains_gym_name).toBe(true);
  });

  it('accepts logo_contains_gym_name: true on creation', async () => {
    const res = await request
      .post('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Test Base Theme Logo Flag True', logo_contains_gym_name: true });
    expect(res.status).toBe(201);
    expect(res.body.logo_contains_gym_name).toBe(true);
  });

  it('returns 400 when logo_contains_gym_name is not a boolean', async () => {
    const res = await request
      .post('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Test Base Theme Logo Flag Bad', logo_contains_gym_name: 'yes' });
    expect(res.status).toBe(400);
  });
});

// ─── PUT /platform/themes/:id ────────────────────────────────────────────────

describe('PUT /platform/themes/:id', () => {
  let putThemeId: string;

  beforeAll(async () => {
    mockAsSuperadmin();
    const res = await request
      .post('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Test Base Theme PUT' });
    putThemeId = res.body.id;
  });

  it('accepts inactive as a valid status', async () => {
    const res = await request
      .put(`/platform/themes/${putThemeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ status: 'inactive' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('inactive');
  });

  it('persists the #3565 Members App feature toggle on a Base Theme, off by default', async () => {
    const before = await db.query<{ tokens: any }>('SELECT tokens FROM themes WHERE id = ?', [putThemeId]);
    const stored = typeof before.rows[0].tokens === 'string' ? JSON.parse(before.rows[0].tokens) : before.rows[0].tokens;
    expect(stored?.membersAppFeatures).toBeUndefined();

    const res = await request
      .put(`/platform/themes/${putThemeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ tokens: { ...defaultTokensFixture(), membersAppFeatures: { showTodaysNutritionPlanHome: true } } });
    expect(res.status).toBe(200);
    const { rows } = await db.query<{ tokens: any }>('SELECT tokens FROM themes WHERE id = ?', [putThemeId]);
    const after = typeof rows[0].tokens === 'string' ? JSON.parse(rows[0].tokens) : rows[0].tokens;
    expect(after.membersAppFeatures).toEqual({ showTodaysNutritionPlanHome: true });

    const bad = await request
      .put(`/platform/themes/${putThemeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ tokens: { membersAppFeatures: { showTodaysNutritionPlanHome: 'yes' } } });
    expect(bad.status).toBe(400);
  });

  it('accepts active as a valid status', async () => {
    const res = await request
      .put(`/platform/themes/${putThemeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ status: 'active' });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('active');
  });

  it('blocks setting draft when theme is assigned as gym default (409)', async () => {
    // Assign as gym default directly in DB
    await db.query('UPDATE gyms SET theme_id = ? WHERE id = ?', [putThemeId, gymId]);
    try {
      const res = await request
        .put(`/platform/themes/${putThemeId}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .send({ status: 'draft' });
      expect(res.status).toBe(409);
    } finally {
      await db.query('UPDATE gyms SET theme_id = NULL WHERE id = ?', [gymId]);
    }
  });

  it('blocks setting inactive when theme is assigned to a center (409)', async () => {
    // Get a center for the gym
    const { rows: centerRows } = await db.query<{ id: string }>(
      'SELECT id FROM centers WHERE gym_id = ? AND deleted_at IS NULL LIMIT 1',
      [gymId],
    );
    if (centerRows.length === 0) return; // skip if no centers
    const centerId = centerRows[0].id;
    await db.query('UPDATE centers SET theme_id = ? WHERE id = ?', [putThemeId, centerId]);
    try {
      const res = await request
        .put(`/platform/themes/${putThemeId}`)
        .set('Authorization', TEST_AUTH_HEADER)
        .send({ status: 'inactive' });
      expect(res.status).toBe(409);
    } finally {
      await db.query('UPDATE centers SET theme_id = NULL WHERE id = ?', [centerId]);
    }
  });

  it('persists logo_contains_gym_name and returns it in the response', async () => {
    const res = await request
      .put(`/platform/themes/${putThemeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ logo_contains_gym_name: true });
    expect(res.status).toBe(200);
    expect(res.body.logo_contains_gym_name).toBe(true);

    const { rows } = await db.query<{ logo_contains_gym_name: number }>(
      'SELECT logo_contains_gym_name FROM themes WHERE id = ?',
      [putThemeId],
    );
    expect(!!rows[0].logo_contains_gym_name).toBe(true);
  });

  it('leaves logo_contains_gym_name unchanged when omitted from the update', async () => {
    const res = await request
      .put(`/platform/themes/${putThemeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ status: 'active' });
    expect(res.status).toBe(200);
    expect(res.body.logo_contains_gym_name).toBe(true);
  });

  it('returns 400 when logo_contains_gym_name is not a boolean', async () => {
    const res = await request
      .put(`/platform/themes/${putThemeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ logo_contains_gym_name: 'true' });
    expect(res.status).toBe(400);
  });
});

// ─── PUT /platform/themes/:id/set-system-default ─────────────────────────────

describe('PUT /platform/themes/:id/set-system-default', () => {
  beforeAll(() => mockAsSuperadmin());

  it('sets exactly one base theme as system default', async () => {
    if (!baseThemeId) return;
    const res = await request
      .put(`/platform/themes/${baseThemeId}/set-system-default`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);

    const { rows } = await db.query<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM themes WHERE gym_id IS NULL AND is_system_default = 1',
    );
    expect(Number(rows[0].cnt)).toBe(1);

    const { rows: flagged } = await db.query<{ id: string }>(
      'SELECT id FROM themes WHERE gym_id IS NULL AND is_system_default = 1',
    );
    expect(flagged[0].id).toBe(baseThemeId);
  });

  it('returns 404 when targeting an org-owned theme', async () => {
    const res = await request
      .put(`/platform/themes/${orgThemeId}/set-system-default`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(404);
  });

  it('returns 404 for a non-existent id', async () => {
    const res = await request
      .put('/platform/themes/00000000-0000-0000-0000-000000000000/set-system-default')
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(404);
  });
});

// ─── Members App settings (#833) ─────────────────────────────────────────────

describe('Members App settings (#833)', () => {
  beforeAll(() => mockAsSuperadmin());

  it('persists and returns the Members App overrides for a base theme', async () => {
    // Base Themes and Custom Themes carry these settings the same way — one
    // editor, one shape, one validator (§15).
    const overrides = {
      headerColor: '#010101',
      title1Color: '#020202',
      calendarModalInputBackgroundColor: '#030303',
      sectionCardsBorderWidth: '4px',
    };
    const create = await request
      .post('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Test Base Theme Members App' });
    expect(create.status).toBe(201);
    // §13 — nothing is copied into a Theme when it is created.
    expect(create.body.tokens.membersApp).toBeUndefined();

    const putRes = await request
      .put(`/platform/themes/${create.body.id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ tokens: { ...defaultTokensFixture(), membersApp: overrides } });
    expect(putRes.status).toBe(200);
    expect(putRes.body.tokens.membersApp).toEqual(overrides);

    const getRes = await request
      .get(`/platform/themes/${create.body.id}`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(getRes.body.tokens.membersApp).toEqual(overrides);

    // Restoring inheritance removes the key rather than storing a value.
    const restored = await request
      .put(`/platform/themes/${create.body.id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ tokens: { ...defaultTokensFixture(), membersApp: { title1Color: '#020202' } } });
    expect(restored.status).toBe(200);
    expect(restored.body.tokens.membersApp).toEqual({ title1Color: '#020202' });
  });

  it('rejects an invalid Members App override (400)', async () => {
    const create = await request
      .post('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Test Base Theme Members App Invalid' });
    const res = await request
      .put(`/platform/themes/${create.body.id}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ tokens: { membersApp: { headerTextFont: 'Comic Sans MS' } } });
    expect(res.status).toBe(400);
    expect(res.body.error ?? res.body.message).toMatch(/headerTextFont/);
  });
});

// ─── Semantic color tokens (#489 stage 5) ────────────────────────────────────

describe('Semantic color tokens (#489)', () => {
  beforeAll(() => mockAsSuperadmin());

  it('persists and returns the stage-2 semantic color fields on create', async () => {
    const res = await request
      .post('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({
        name: 'Test Base Theme Semantic Colors',
        tokens: {
          ...defaultTokensFixture(),
          colors: {
            ...defaultTokensFixture().colors,
            secondaryTextColor: '#123456',
            mutedTextColor: '#654321',
            separatorColor: '#abcdef',
            inputBorderColor: '#111111',
            inputBackgroundColor: '#222222',
            headerSeparatorColor: '#333333',
            sectionHeadingTextColor: '#444444',
          },
        },
      });
    expect(res.status).toBe(201);
    expect(res.body.tokens.colors).toMatchObject({
      secondaryTextColor: '#123456',
      mutedTextColor: '#654321',
      separatorColor: '#abcdef',
      inputBorderColor: '#111111',
      inputBackgroundColor: '#222222',
      sectionHeadingTextColor: '#444444',
    });
    // Application separator and header separator remain independent settings (#489 §7).
    expect(res.body.tokens.colors.separatorColor).not.toBe(res.body.tokens.colors.headerSeparatorColor);

    const { rows } = await db.query<{ tokens: string }>('SELECT tokens FROM themes WHERE id = ?', [res.body.id]);
    const persisted = typeof rows[0].tokens === 'string' ? JSON.parse(rows[0].tokens) : rows[0].tokens;
    expect(persisted.colors.separatorColor).toBe('#abcdef');
    expect(persisted.colors.sectionHeadingTextColor).toBe('#444444');
  });

  it('round-trips an unrecognized `advanced` map unchanged on update (no duplication/loss of existing values)', async () => {
    const create = await request
      .post('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Test Base Theme Advanced Roundtrip' });
    const themeId = create.body.id;

    const advanced = { uiDensity: 'compact', inputFocusBorderColor: '#6c63ff', customLegacyKey: 'kept-as-is' };
    const putRes = await request
      .put(`/platform/themes/${themeId}`)
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ tokens: { ...defaultTokensFixture(), advanced } });
    expect(putRes.status).toBe(200);
    expect(putRes.body.tokens.advanced).toEqual(advanced);

    const getRes = await request
      .get(`/platform/themes/${themeId}`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(getRes.body.tokens.advanced).toEqual(advanced);
  });

  it('accepts and returns a legacy/partial tokens shape missing the newer semantic fields (migrates safely)', async () => {
    const res = await request
      .post('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Test Base Theme Legacy Tokens', tokens: { colors: { pageBackground: '#f5f5f5', textColor: '#111827' } } });
    expect(res.status).toBe(201);
    expect(res.body.tokens.colors.pageBackground).toBe('#f5f5f5');
    expect(res.body.tokens.colors.secondaryTextColor).toBeUndefined();

    const getRes = await request
      .get(`/platform/themes/${res.body.id}`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(getRes.status).toBe(200);
    expect(getRes.body.tokens.colors.pageBackground).toBe('#f5f5f5');
  });
});

// ─── DELETE /platform/themes/:id ─────────────────────────────────────────────

describe('DELETE /platform/themes/:id', () => {
  let deletableThemeId: string;

  beforeAll(async () => {
    mockAsSuperadmin();
    const res = await request
      .post('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER)
      .send({ name: 'Test Base Theme Deletable' });
    deletableThemeId = res.body.id;
  });

  it('soft-deletes a base theme (204)', async () => {
    const res = await request
      .delete(`/platform/themes/${deletableThemeId}`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(204);
  });

  it('deleted theme no longer appears in list', async () => {
    const res = await request
      .get('/platform/themes')
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(200);
    const ids = res.body.map((t: any) => t.id);
    expect(ids).not.toContain(deletableThemeId);
  });

  it('returns 404 for an org-owned theme', async () => {
    const res = await request
      .delete(`/platform/themes/${orgThemeId}`)
      .set('Authorization', TEST_AUTH_HEADER);
    expect(res.status).toBe(404);
  });
});
