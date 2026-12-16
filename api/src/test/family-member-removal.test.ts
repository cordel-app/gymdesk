// #4483 stage 1 — Remove member: the preview of what a removal blocks and moves, and the
// refusal of a removal that would split a shared plan or a shared recurring Product.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestFamily, createTestGym, createTestMembership, request } from './helpers';

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

let gymId: string;
let otherGymId: string;

const api = (gym: string) => ({
  get: (p: string) => request.get(p).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym),
  del: (p: string) => request.delete(p).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym),
});

async function member(name: string): Promise<number> {
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gymId, name, `rm-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`]);
  return Number(insertId);
}

async function activeSet(ownerId: number): Promise<number> {
  const { insertId } = await db.query(
    "INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, 'active', '2026-01-01')",
    [gymId, ownerId]);
  return Number(insertId);
}

/** A running plan linked to `setId`, covering `beneficiaryIds`. Returns its assignment id. */
async function runningPlan(setId: number, ownerId: number, name: string, beneficiaryIds: number[]): Promise<number> {
  const { insertId: planId } = await db.query(
    'INSERT INTO membership_plans (gym_id, name, image_thumbnail_url) VALUES (?, ?, ?)', [gymId, name, `https://img/${name}.jpg`]);
  const { insertId } = await db.query(
    `INSERT INTO plan_snapshots (gym_id, member_id, membership_plan_id, status, starts_at, plan_name)
     VALUES (?, ?, ?, 'active', '2026-01-01', ?)`, [gymId, ownerId, planId, name]);
  await db.query('UPDATE plan_snapshots SET anchor_plan_snapshot_id = id WHERE id = ?', [insertId]);
  await db.query('INSERT INTO product_set_plan_snapshots (product_set_id, plan_snapshot_id) VALUES (?, ?)', [setId, insertId]);
  for (const b of beneficiaryIds) {
    await db.query('INSERT INTO plan_snapshot_beneficiaries (gym_id, plan_snapshot_id, member_id, is_owner) VALUES (?, ?, ?, ?)',
      [gymId, insertId, b, b === ownerId ? 1 : 0]);
  }
  return Number(insertId);
}

async function product(name: string, sharing: 'individual' | 'shared', professionalService = false): Promise<number> {
  const { insertId } = await db.query(
    "INSERT INTO products (gym_id, name, type, sharing_type, image_thumbnail_url) VALUES (?, ?, 'other', ?, ?)",
    [gymId, name, sharing, `https://img/${name}.jpg`]);
  if (professionalService) {
    const { insertId: psId } = await db.query('INSERT INTO professional_services (gym_id, name) VALUES (?, ?)', [gymId, `${name} service`]);
    await db.query('INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
      [gymId, insertId, psId]);
  }
  return Number(insertId);
}

/** A live standalone recurring line of `setId`. Returns its line id. */
async function recurringLine(setId: number, ownerId: number, productId: number, name: string, assignedMemberId: number | null): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO product_periodical_snapshots (gym_id, member_id, product_id, product_name, status, starts_at, assigned_member_id)
     VALUES (?, ?, ?, ?, 'active', '2026-01-01', ?)`, [gymId, ownerId, productId, name, assignedMemberId]);
  await db.query('UPDATE product_periodical_snapshots SET source_id = id WHERE id = ?', [insertId]);
  await db.query('INSERT INTO product_set_periodical_snapshots (product_set_id, product_periodical_snapshot_id) VALUES (?, ?)', [setId, insertId]);
  return Number(insertId);
}

async function familyMemberIds(familyId: number): Promise<number[]> {
  const { rows } = await db.query<{ member_id: number }>(
    'SELECT member_id FROM family_members WHERE family_id = ? ORDER BY member_id', [familyId]);
  return rows.map((r) => Number(r.member_id));
}

beforeAll(async () => {
  gymId = await createTestGym('Family Removal Gym');
  otherGymId = await createTestGym('Family Removal Other Gym');
  await createTestMembership(gymId);
  await createTestMembership(otherGymId);
});

describe('Remove member — shared plan or shared product', () => {
  let owner: number; let leaver: number; let kid: number; let familyId: number;
  let duo: number; let single: number; let otherPlan: number; let line: number; let familyLine: number;

  beforeAll(async () => {
    owner = await member('Owner');
    leaver = await member('Leaver');
    kid = await member('Kid');
    familyId = await createTestFamily(gymId, owner, [leaver, kid]);
    const set = await activeSet(owner);
    duo = await runningPlan(set, owner, 'Duo', [owner, leaver]);
    single = await runningPlan(set, owner, 'Single', [leaver]);
    otherPlan = await runningPlan(set, owner, 'Kid plan', [kid]);
    line = await recurringLine(set, owner, await product('Locker', 'individual'), 'Locker', leaver);
    familyLine = await recurringLine(set, owner, await product('Family towels', 'shared'), 'Family towels', null);
    await recurringLine(set, owner, await product('PT pack', 'shared', true), 'PT pack', null);
  });

  it('the preview lists the blocking shared plan and shared product, and what would move', async () => {
    const res = await api(gymId).get(`/members/${owner}/family/members/${leaver}/removal`);
    expect(res.status).toBe(200);
    const r = res.body.removal;
    expect(r.member_id).toBe(leaver);
    expect(r.can_remove).toBe(false);
    expect(r.blocking.plans).toEqual([expect.objectContaining({
      anchor_plan_snapshot_id: duo, name: 'Duo', image_thumbnail_url: 'https://img/Duo.jpg',
      product_set_owner_member_id: owner,
    })]);
    expect(r.blocking.products).toEqual([expect.objectContaining({
      line_id: familyLine, name: 'Family towels', image_thumbnail_url: 'https://img/Family towels.jpg',
      product_set_owner_member_id: owner,
    })]);
    expect(r.moving.plans.map((p: any) => p.anchor_plan_snapshot_id)).toEqual([single]);
    expect(r.moving.products.map((p: any) => p.line_id)).toEqual([line]);
    expect(r.moving.plans.map((p: any) => p.anchor_plan_snapshot_id)).not.toContain(otherPlan);
  });

  it('the removal is refused with what blocks it, and the family is unchanged', async () => {
    const res = await api(gymId).del(`/members/${owner}/family/members/${leaver}`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('removal_blocked');
    expect(res.body.blocking.plans.map((p: any) => p.anchor_plan_snapshot_id)).toEqual([duo]);
    expect(res.body.blocking.products.map((p: any) => p.line_id)).toEqual([familyLine]);
    expect(await familyMemberIds(familyId)).toEqual([owner, leaver, kid].sort((a, b) => a - b));
  });

  it('a member the shared items do not block is still blocked by the Family product, which the whole family holds', async () => {
    const res = await api(gymId).get(`/members/${owner}/family/members/${kid}/removal`);
    expect(res.status).toBe(200);
    expect(res.body.removal.can_remove).toBe(false);
    expect(res.body.removal.blocking.plans).toEqual([]);
    expect(res.body.removal.moving.plans.map((p: any) => p.anchor_plan_snapshot_id)).toEqual([otherPlan]);
  });

  it('the owner is never removable', async () => {
    const res = await api(gymId).get(`/members/${leaver}/family/members/${owner}/removal`);
    expect(res.status).toBe(200);
    expect(res.body.removal.can_remove).toBe(false);
  });
});

describe('Remove member — nothing shared', () => {
  it('a member with only individual items previews them and is removed into a family of their own', async () => {
    const owner = await member('Owner 2');
    const leaver = await member('Leaver 2');
    const familyId = await createTestFamily(gymId, owner, [leaver]);
    const set = await activeSet(owner);
    const single = await runningPlan(set, owner, 'Solo plan', [leaver]);
    await runningPlan(set, owner, 'Owner plan', [owner]);
    // A Professional Service balance product is the family's: it neither blocks nor moves.
    await recurringLine(set, owner, await product('Sessions', 'shared', true), 'Sessions', null);

    const preview = await api(gymId).get(`/members/${owner}/family/members/${leaver}/removal`);
    expect(preview.status).toBe(200);
    expect(preview.body.removal.can_remove).toBe(true);
    expect(preview.body.removal.blocking).toEqual({ plans: [], products: [] });
    expect(preview.body.removal.moving.plans.map((p: any) => p.anchor_plan_snapshot_id)).toEqual([single]);
    expect(preview.body.removal.moving.products).toEqual([]);

    const res = await api(gymId).del(`/members/${owner}/family/members/${leaver}`);
    expect(res.status).toBe(200);
    expect(await familyMemberIds(familyId)).toEqual([owner]);
    const { rows } = await db.query<{ is_owner: number }>(
      'SELECT is_owner FROM family_members WHERE member_id = ? AND family_id <> ?', [leaver, familyId]);
    expect(rows.map((r) => Number(r.is_owner))).toEqual([1]);
  });

  it('a plan that has ended does not block', async () => {
    const owner = await member('Owner 3');
    const leaver = await member('Leaver 3');
    await createTestFamily(gymId, owner, [leaver]);
    const set = await activeSet(owner);
    const ended = await runningPlan(set, owner, 'Old duo', [owner, leaver]);
    await db.query("UPDATE plan_snapshots SET status = 'cancelled', ends_at = '2026-02-01' WHERE id = ?", [ended]);
    const res = await api(gymId).get(`/members/${owner}/family/members/${leaver}/removal`);
    expect(res.body.removal.can_remove).toBe(true);
  });
});

describe('Remove member preview — auth and tenancy', () => {
  it('requires authentication', async () => {
    const res = await request.get('/members/1/family/members/2/removal');
    expect(res.status).toBe(401);
  });

  it("another gym cannot read a family's removal preview", async () => {
    const owner = await member('Owner 4');
    const leaver = await member('Leaver 4');
    await createTestFamily(gymId, owner, [leaver]);
    const res = await api(otherGymId).get(`/members/${owner}/family/members/${leaver}/removal`);
    expect(res.status).toBe(404);
  });

  it('a member outside the family is 404', async () => {
    const owner = await member('Owner 5');
    await createTestFamily(gymId, owner, [await member('Kid 5')]);
    const stranger = await member('Stranger');
    const res = await api(gymId).get(`/members/${owner}/family/members/${stranger}/removal`);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe('not_a_family_member');
  });
});
