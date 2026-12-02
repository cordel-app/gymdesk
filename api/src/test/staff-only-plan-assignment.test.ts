// #3818 — a Plan's enrollment status governs the Members App's self-service
// enrolment only. Staff assign any Active plan, Public or Staff Only, on every
// staff path (Assign New Plan, Plans → Assign, the staff cart); a member is
// offered, and may choose, only an Active + Public one. Draft, paused and
// inactive plans are refused on both channels.

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

async function plan(enrollment: 'public' | 'staff_only', lifecycle = 'active'): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status, member_limit)
     VALUES (?, ?, ?, ?, '1')`,
    [gymId, `SOP Plan ${uniq()}`, lifecycle, enrollment],
  );
  await db.query(
    `INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
     VALUES (?, ?, 30, '2020-01-01', 'active')`,
    [gymId, insertId],
  );
  await db.query(
    `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, 1, 'month')`,
    [gymId, insertId],
  );
  return insertId;
}

async function member(clerkUserId: string | null = null): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'SOP Member', `sop-${uniq()}@test.com`, clerkUserId],
  );
  return insertId;
}

const staff = <T extends { set: (k: string, v: string) => T }>(r: T) =>
  r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

beforeAll(async () => {
  gymId = await createTestGym();
  await createTestMembership(gymId, 'admin');
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('staff assignment of Membership Plans (#3818)', () => {
  it('POST /user-memberships accepts an Active plan, Public or Staff Only', async () => {
    for (const enrollment of ['staff_only', 'public'] as const) {
      const res = await staff(request.post('/user-memberships'))
        .send({ member_id: await member(), membership_plan_id: await plan(enrollment), starts_at: '2026-12-01' });
      expect(res.status).toBe(201);
    }
  });

  it('POST /user-memberships refuses a draft, paused or inactive plan', async () => {
    for (const lifecycle of ['draft', 'paused', 'inactive']) {
      const res = await staff(request.post('/user-memberships'))
        .send({ member_id: await member(), membership_plan_id: await plan('staff_only', lifecycle), starts_at: '2026-12-01' });
      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/active/);
    }
  });

  it('POST /user-memberships refuses a deleted plan as not found', async () => {
    const planId = await plan('staff_only');
    await db.query('UPDATE membership_plans SET deleted_at = UTC_TIMESTAMP() WHERE id = ?', [planId]);
    const res = await staff(request.post('/user-memberships'))
      .send({ member_id: await member(), membership_plan_id: planId, starts_at: '2026-12-01' });
    expect(res.status).toBe(404);
  });

  it('POST /membership-plans/:id/assign accepts a Staff Only plan and refuses a Draft one', async () => {
    const owner = await member();
    const ok = await staff(request.post(`/membership-plans/${await plan('staff_only')}/assign`))
      .send({ owner_member_id: owner, beneficiary_member_ids: [owner], starts_at: '2026-12-01' });
    expect(ok.status).toBe(201);

    const other = await member();
    const draft = await staff(request.post(`/membership-plans/${await plan('staff_only', 'draft')}/assign`))
      .send({ owner_member_id: other, beneficiary_member_ids: [other], starts_at: '2026-12-01' });
    expect(draft.status).toBe(400);
  });

  it('POST /product-sets/:id/plans (staff cart) accepts a Staff Only plan and refuses an inactive one', async () => {
    const owner = await member();
    const cart = await staff(request.post('/product-sets/draft')).send({ member_id: owner });
    expect(cart.status).toBeLessThan(300);
    const refused = await staff(request.post(`/product-sets/${cart.body.id}/plans`))
      .send({ membership_plan_id: await plan('staff_only', 'inactive') });
    expect(refused.status).toBe(400);
    const added = await staff(request.post(`/product-sets/${cart.body.id}/plans`))
      .send({ membership_plan_id: await plan('staff_only') });
    expect(added.status).toBeLessThan(300);
  });
});

describe('the Members App still sees and takes only Active + Public plans (#3818)', () => {
  it('excludes a Staff Only plan from the catalogue and refuses it on assignment', async () => {
    const clerk = `sop-member-${uniq()}`;
    await member(clerk);
    await createTestMembership(gymId, 'member', clerk);
    const staffOnly = await plan('staff_only');
    const pub = await plan('public');

    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any);
    const list = await request.get('/me/membership-plans').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
    expect(list.status).toBe(200);
    const ids = (list.body.plans ?? list.body).map((p: any) => p.id);
    expect(ids).toContain(pub);
    expect(ids).not.toContain(staffOnly);

    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any);
    const refused = await request.post(`/me/membership-plans/${staffOnly}/assign`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send({});
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/public/);
  });
});
