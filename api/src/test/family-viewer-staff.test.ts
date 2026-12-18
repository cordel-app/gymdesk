// #4405: staff give or remove the #4309 Viewer role of a non-owner family member from the
// Admin's Family tab. The route is MEMBERS write, reaches only a member of the named
// member's own family, never the owner, and changes no owner or payer; the Family Owner
// reads the change in the Members App and the Viewer gains the owner's Payments read.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestFamily, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
const stamp = Date.now();
const OWNER = `fvs-owner-${stamp}`;
const PARENT = `fvs-parent-${stamp}`;
const ADMIN = `fvs-admin-${stamp}`;
const TRAINER = `fvs-trainer-${stamp}`;
const OTHER_ADMIN = `fvs-other-admin-${stamp}`;
let owner: number;
let parent: number;
let child: number;
let stranger: number;

function as(clerk: string, gym = () => gymId) {
  vi.mocked(verifyToken).mockResolvedValue({ sub: clerk } as any);
  const auth = (r: any) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym());
  return {
    get: (path: string) => auth(request.get(path)),
    put: (path: string, body: unknown) => auth(request.put(path)).send(body),
  };
}

async function member(name: string, clerk: string | null): Promise<number> {
  if (clerk) await createTestMembership(gymId, 'member', clerk);
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, name, `${clerk ?? `${name}-${stamp}`}@test.com`, clerk]);
  return insertId as number;
}

const viewerPath = (anchor: number, target: number) => `/members/${anchor}/family/members/${target}/viewer`;

beforeAll(async () => {
  gymId = await createTestGym('Family Viewer Staff Gym');
  otherGymId = await createTestGym('Family Viewer Staff Other Gym');
  owner = await member('Owner', OWNER);
  parent = await member('Parent', PARENT);
  child = await member('Child', null);
  stranger = await member('Stranger', null);
  await createTestMembership(gymId, 'admin', ADMIN);
  await createTestMembership(gymId, 'trainer_performance', TRAINER);
  await createTestMembership(otherGymId, 'admin', OTHER_ADMIN);
  await createTestFamily(gymId, owner, [parent, child]);
  await createTestFamily(gymId, stranger);
});

afterAll(async () => { await cleanupTestGyms(); await db.end(); });

describe('Staff manage the family Viewer role (#4405)', () => {
  it('reports is_viewer on every member of the family read', async () => {
    const res = await as(ADMIN).get(`/members/${child}/family`);
    expect(res.status).toBe(200);
    expect(res.body.family.members.map((m: any) => m.is_viewer)).toEqual([false, false, false]);
  });

  it('refuses unauthenticated, read-only roles and another gym', async () => {
    const anon = await request.put(viewerPath(owner, parent)).set('x-gym-id', gymId).send({ is_viewer: true });
    expect(anon.status).toBe(401);
    expect((await as(TRAINER).put(viewerPath(owner, parent), { is_viewer: true })).status).toBe(403);
    expect((await as(OTHER_ADMIN, () => otherGymId).put(viewerPath(owner, parent), { is_viewer: true })).status).toBe(404);
    const { rows } = await db.query<any>('SELECT COUNT(*) AS n FROM family_members WHERE gym_id = ? AND is_viewer = 1', [gymId]);
    expect(Number(rows[0].n)).toBe(0);
  });

  it('refuses the owner, another family\'s member and a malformed body', async () => {
    const own = await as(ADMIN).put(viewerPath(parent, owner), { is_viewer: true });
    expect(own.status).toBe(400);
    expect(own.body.code).toBe('owner_cannot_be_viewer');
    const other = await as(ADMIN).put(viewerPath(owner, stranger), { is_viewer: true });
    expect(other.status).toBe(404);
    expect(other.body.code).toBe('family_member_not_found');
    expect((await as(ADMIN).put(viewerPath(owner, parent), { is_viewer: 'yes' })).status).toBe(400);
  });

  it('grants the role from any family member\'s card, keeps owner and payer, and the Viewer reads the owner\'s Payments', async () => {
    const grant = await as(ADMIN).put(viewerPath(child, parent), { is_viewer: true });
    expect(grant.status).toBe(200);
    const fam = grant.body.family;
    expect(fam.owner_member_id).toBe(owner);
    expect(fam.payer_member_id).toBe(owner);
    expect(fam.members.find((m: any) => m.member_id === parent).is_viewer).toBe(true);
    expect(fam.members.find((m: any) => m.member_id === child).is_viewer).toBe(false);

    // The same state reads in the Members App, for the owner and for the Viewer.
    const mine = await as(OWNER).get('/me/family');
    expect(mine.body.members.find((m: any) => m.member_id === parent).is_viewer).toBe(true);
    expect((await as(PARENT).get('/me/billing-events')).status).toBe(200);

    await vi.waitFor(async () => {
      const { rows } = await db.query<any>(
        "SELECT action FROM audit_logs WHERE gym_id = ? AND entity_type = 'family' AND action = 'grant_viewer'", [gymId]);
      expect(rows.length).toBe(1);
    });
  });

  it('a repeated grant changes nothing, and a removal takes the role away', async () => {
    const again = await as(ADMIN).put(viewerPath(owner, parent), { is_viewer: true });
    expect(again.status).toBe(200);
    expect(again.body.family.members.find((m: any) => m.member_id === parent).is_viewer).toBe(true);

    const remove = await as(ADMIN).put(viewerPath(owner, parent), { is_viewer: false });
    expect(remove.status).toBe(200);
    expect(remove.body.family.members.every((m: any) => m.is_viewer === false)).toBe(true);
    // #4645 stage 3: they read their own payments only (they pay none here).
    expect((await as(PARENT).get('/me/billing-events')).body.items).toEqual([]);
  });
});
