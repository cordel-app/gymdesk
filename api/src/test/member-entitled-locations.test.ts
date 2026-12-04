// #3926: the Members App's Calendar and My Bookings show only the locations the
// Member's current plans entitle them to — Online only with an Online grant,
// physical centers only those granted — and the location filter starts on the
// Member's own location. Server-side: GET /me/schedule, GET /me/activity-history
// and GET /me/locations.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestDraftAssignment, createTestGym, request,
} from './helpers';
import { legacyProductInsert } from './legacyProductFixture';

vi.mock('@clerk/backend', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@clerk/backend')>();
  return {
    ...actual,
    verifyToken: vi.fn().mockResolvedValue({ sub: 'test-user-id' }),
    createClerkClient: vi.fn(() => ({
      users: {
        getUser: vi.fn().mockResolvedValue({
          publicMetadata: { platform_role: 'superadmin' }, fullName: 'Super Admin', firstName: 'Super', lastName: 'Admin',
        }),
        getUserList: vi.fn().mockResolvedValue({ data: [], totalCount: 0 }),
      },
    })),
  };
});

let gymId: string;
let centerA: number;
let centerB: number;
let activityX: number;
let evA: number;
let evB: number;
let evOnline: number;
let evNone: number;

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const suffix = () => Math.random().toString(36).slice(2, 7);
const sorted = (...ids: number[]) => [...ids].sort((a, b) => a - b);

async function center(name: string): Promise<number> {
  const { insertId } = await db.query(
    "INSERT INTO centers (gym_id, name, status) VALUES (?, ?, 'active')", [gymId, `${name}-${suffix()}`],
  );
  return insertId as number;
}
async function event(centerId: number | null, location: 'physical' | 'online', past = false): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO calendar_events (gym_id, center_id, title, activity_type_id, location_type, starts_at, ends_at, status)
     VALUES (?, ?, 'Session', ?, ?,
             DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? HOUR), DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? HOUR), 'scheduled')`,
    [gymId, centerId, activityX, location, past ? -48 : 24, past ? -47 : 25],
  );
  return insertId as number;
}
async function member(opts: { online?: boolean; defaultCenter?: number } = {}): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email, location_type) VALUES (?, ?, ?, ?)',
    [gymId, 'Location Member', `loc-${Date.now()}-${suffix()}@test.com`, opts.online ? 'online' : 'physical'],
  );
  if (opts.defaultCenter != null) {
    await db.query('INSERT INTO member_centers (gym_id, member_id, center_id, is_default) VALUES (?, ?, ?, 1)',
      [gymId, insertId, opts.defaultCenter]);
  }
  return insertId as number;
}
async function plan(mode: string, centers: number[] = []): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit, center_access_mode)
     VALUES (?, ?, 'active', 'public', 1, ?)`,
    [gymId, `Plan ${mode} ${suffix()}`, mode],
  );
  for (const c of centers) {
    await db.query('INSERT INTO membership_plan_centers (gym_id, membership_plan_id, center_id) VALUES (?, ?, ?)', [gymId, insertId, c]);
  }
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 10, '2020-01-01', 'active')`, [gymId, insertId]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  return insertId as number;
}
async function assign(memberId: number, planId: number, activate = true): Promise<void> {
  const um = await createTestDraftAssignment(gymId, memberId, planId);
  if (!activate) return;
  const res = await request.post(`/user-memberships/${um}/activate`)
    .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send({ on_conflict: 'add' });
  if (res.status >= 300) throw new Error(`activate: ${res.status} ${JSON.stringify(res.body)}`);
}
function asMember(path: string, memberId: number) {
  return request.get(path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId)
    .set('x-impersonate-as', `member:${memberId}`);
}
async function schedule(memberId: number, choice: string): Promise<number[]> {
  const res = await asMember(`/me/schedule?center_id=${choice}`, memberId);
  expect(res.status).toBe(200);
  return sorted(...(res.body as { id: number }[]).map((r) => r.id).filter((id) => [evA, evB, evOnline, evNone].includes(id)));
}
async function locations(memberId: number) {
  const res = await asMember('/me/locations', memberId);
  expect(res.status).toBe(200);
  return res.body as { options: { value: string; kind: string; is_default: boolean }[]; show_all: boolean; default_value: string | null };
}

beforeAll(async () => {
  gymId = await createTestGym('Locations gym');
  centerA = await center('Parc');
  centerB = await center('Centro');
  const { insertId } = await db.query(
    "INSERT INTO activity_types (gym_id, name, max_capacity, status) VALUES (?, ?, 10, 'active')", [gymId, `AT-${suffix()}`],
  );
  activityX = insertId as number;
  evA = await event(centerA, 'physical');
  evB = await event(centerB, 'physical');
  evOnline = await event(null, 'online');
  evNone = await event(null, 'physical');
});

describe('Online-only member', () => {
  it('sees Online events only, and is offered Online only, selected', async () => {
    const m = await member({ online: true });
    await assign(m, await plan('online'));
    expect(await schedule(m, 'all')).toEqual([evOnline]);
    expect(await schedule(m, String(centerA))).toEqual([]);
    expect(await schedule(m, 'online')).toEqual([evOnline]);
    const loc = await locations(m);
    expect(loc.options.map((o) => o.value)).toEqual(['online']);
    expect(loc.show_all).toBe(false);
    expect(loc.default_value).toBe('online');
    expect(loc.options[0].is_default).toBe(true);
  });
});

describe('physical-only member', () => {
  it('sees their entitled centers only, never Online, and defaults to their Default Center', async () => {
    const m = await member({ defaultCenter: centerA });
    await assign(m, await plan('specific_centers', [centerA]));
    expect(await schedule(m, 'all')).toEqual(sorted(evA, evNone));
    expect(await schedule(m, 'online')).toEqual([]);
    expect(await schedule(m, String(centerB))).toEqual([]);
    const loc = await locations(m);
    expect(loc.options.map((o) => o.value)).toEqual([String(centerA)]);
    expect(loc.default_value).toBe(String(centerA));
    expect(loc.options[0].is_default).toBe(true);
  });

  it('a Default Center outside the entitlement is not offered or chosen', async () => {
    const m = await member({ defaultCenter: centerB });
    await assign(m, await plan('specific_centers', [centerA]));
    const loc = await locations(m);
    expect(loc.options.map((o) => o.value)).toEqual([String(centerA)]);
    expect(loc.default_value).toBe(String(centerA));
  });
});

describe('mixed member', () => {
  it('sees both, limited to the entitled centers, with an "all" option', async () => {
    const m = await member({ defaultCenter: centerA });
    await assign(m, await plan('specific_centers', [centerA]));
    await assign(m, await plan('online'));
    expect(await schedule(m, 'all')).toEqual(sorted(evA, evOnline, evNone));
    expect(await schedule(m, String(centerA))).toEqual(sorted(evA, evNone));
    expect(await schedule(m, 'online')).toEqual([evOnline]);
    const loc = await locations(m);
    expect(loc.options.map((o) => o.value)).toEqual([String(centerA), 'online']);
    expect(loc.show_all).toBe(true);
    expect(loc.default_value).toBe(String(centerA));
  });
});

describe('what grants nothing', () => {
  it('a Draft plan grants no location', async () => {
    const m = await member();
    await assign(m, await plan('specific_centers', [centerA]));
    await assign(m, await plan('online'), false);
    expect(await schedule(m, 'online')).toEqual([]);
    expect((await locations(m)).options.map((o) => o.value)).toEqual([String(centerA)]);
  });

  it('a one-off Product grants no location', async () => {
    const m = await member();
    await assign(m, await plan('specific_centers', [centerA]));
    const productId = (await db.query<any>(
      `INSERT INTO products (gym_id, name, type, amount, billing_frequency, status, enrollment_status, online_product)
       VALUES (?, ?, 'other', '20.00', 'once', 'active', 'public', 1)`, [gymId, `Online pass ${suffix()}`])).insertId;
    await legacyProductInsert(`INSERT INTO member_products_oneoff_snapshot
         (gym_id, member_id, product_id, status, product_name, product_type, billing_frequency,
          units, amount, currency, purchased_at, created_by)
       VALUES (?, ?, ?, 'active', 'Online pass', 'other', 'once', NULL, '20.00', 'EUR', UTC_TIMESTAMP(), 'Test')`,
      [gymId, m, productId]);
    expect(await schedule(m, 'all')).toEqual(sorted(evA, evNone));
    expect((await locations(m)).options.map((o) => o.kind)).toEqual(['center']);
  });

  it('a plan that ended grants nothing: only the plan still running counts', async () => {
    const m = await member();
    await assign(m, await plan('specific_centers', [centerA]));
    await assign(m, await plan('online'));
    // End the Online plan: its assignment is cancelled and past its end date.
    await db.query(
      `UPDATE plan_snapshots pa JOIN membership_plans mp ON mp.id = pa.membership_plan_id
          SET pa.status = 'cancelled', pa.ends_at = DATE_SUB(UTC_DATE(), INTERVAL 1 DAY)
        WHERE pa.gym_id = ? AND pa.member_id = ? AND mp.center_access_mode = 'online'`,
      [gymId, m],
    );
    expect(await schedule(m, 'online')).toEqual([]);
  });
});

describe('My Bookings past tab', () => {
  it('applies the same entitlement', async () => {
    const m = await member();
    await assign(m, await plan('online'));
    const pastOnline = await event(null, 'online', true);
    const pastA = await event(centerA, 'physical', true);
    for (const ev of [pastOnline, pastA]) {
      await db.query(
        `INSERT INTO calendar_event_bookings (gym_id, calendar_event_id, member_id, status, booked_at)
         VALUES (?, ?, ?, 'booked', UTC_TIMESTAMP())`, [gymId, ev, m],
      );
    }
    const res = await asMember('/me/activity-history?center_id=all', m);
    expect(res.status).toBe(200);
    const ids = (res.body.items as Array<{ entity_id: number }>).map((r) => Number(r.entity_id));
    expect(ids).toContain(pastOnline);
    expect(ids).not.toContain(pastA);
  });
});

describe('a member with no current plan', () => {
  it('keeps the pre-#3926 unrestricted calendar', async () => {
    const m = await member();
    expect(await schedule(m, 'all')).toEqual(sorted(evA, evB, evOnline, evNone));
    const loc = await locations(m);
    expect(loc.options.map((o) => o.kind)).toEqual(['center', 'center', 'online']);
  });
});

describe('auth', () => {
  it('GET /me/locations needs a signed-in member', async () => {
    const res = await request.get('/me/locations').set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });
});
