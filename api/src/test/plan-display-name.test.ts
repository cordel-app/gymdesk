// #4362 stage 2 — a Membership Plan with no English Name (the owner's Option A on #4397) is named
// on every read by the viewer's language, else English, else the first language with a name in
// alphabetical order, never blank. The base column stays empty: nothing copies a language into it.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestDraftAssignment, createTestGym, createTestMembership, request,
} from './helpers';

const uniq = (p: string) => `${p}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
let gymId: string;
let memberUser: string;
let memberId: number;
const h = (locale: string) => ({ Authorization: TEST_AUTH_HEADER, 'x-gym-id': gymId, 'x-locale': locale });
function asMember() { vi.mocked(verifyToken).mockResolvedValueOnce({ sub: memberUser } as any); }

async function plan(names: Record<string, string>): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, description, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, '', NULL, 'active', 'public', '1')`, [gymId]);
  const id = Number(insertId);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, 40, '2020-01-01', 'active')`, [gymId, id]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, id]);
  for (const [locale, name] of Object.entries(names)) {
    await db.query('INSERT INTO membership_plan_translations (membership_plan_id, locale, name, description) VALUES (?, ?, ?, ?)',
      [id, locale, name, `${name} description`]);
  }
  return id;
}

let spanishOnly: number;
let spanishAndCatalan: number;
let esName: string;
let caName: string;

beforeAll(async () => {
  gymId = await createTestGym('Plan Display Name Gym');
  await createTestMembership(gymId, 'admin');
  memberUser = `pdn-member-${uniq('u')}`;
  memberId = Number((await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'PDN Member', `${memberUser}@test.com`, memberUser])).insertId);
  await createTestMembership(gymId, 'member', memberUser);
  esName = uniq('Ilimitado');
  caName = uniq('Il·limitat');
  // `membership_plans_gym_name_unique` still allows one empty base name per gym (stage 3 changes it).
  spanishAndCatalan = await plan({ es: esName, ca: caName });
  spanishOnly = spanishAndCatalan;
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('the Members App catalogue', () => {
  it("names a plan in the member's language", async () => {
    asMember();
    const res = await request.get('/me/membership-plans').set(h('es'));
    expect(res.status).toBe(200);
    const byId = new Map((res.body.plans ?? res.body).map((p: any) => [Number(p.id), p]));
    expect((byId.get(spanishAndCatalan) as any).name).toBe(esName);
  });

  it('falls back to the first language alphabetically when English is empty', async () => {
    asMember();
    const res = await request.get('/me/membership-plans').set(h('en'));
    const byId = new Map((res.body.plans ?? res.body).map((p: any) => [Number(p.id), p]));
    // ca sorts before es.
    expect((byId.get(spanishAndCatalan) as any).name).toBe(caName);
    expect((byId.get(spanishAndCatalan) as any).description).toBe(`${caName} description`);
  });
});

describe('an assignment of a plan with no English name', () => {
  let assignmentId: number;
  beforeAll(async () => {
    assignmentId = await createTestDraftAssignment(gymId, memberId, spanishOnly);
  });

  it('is never named blank on the Admin reads', async () => {
    const one = await request.get(`/user-memberships/${assignmentId}`).set(h('en'));
    expect(one.status).toBe(200);
    expect(one.body.plan_name).toBe(caName);

    const cfg = await request.get(`/user-memberships/member/${memberId}/configuration`).set(h('ca'));
    expect(cfg.status).toBe(200);
    const row = cfg.body.plans.find((p: any) => Number(p.id) === assignmentId);
    expect(row.plan_name).toBe(caName);
  });

  it('keeps the base column empty', async () => {
    const { rows } = await db.query<any>('SELECT name FROM membership_plans WHERE id = ?', [spanishOnly]);
    expect(rows[0].name).toBe('');
    const { rows: snap } = await db.query<any>('SELECT plan_name FROM plan_snapshots WHERE id = ?', [assignmentId]);
    expect(snap[0].plan_name).toBe('');
  });
});
