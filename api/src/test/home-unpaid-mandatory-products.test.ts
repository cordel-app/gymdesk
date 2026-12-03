// #3186: Home's "Members without mandatory product" section.
// #3568: only the Product's own `products.mandatory` flag decides inclusion.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, ensureTestProductSet, request,
  snapshotTestAssignment,
} from './helpers';
import { testAssignmentWrite } from './assignmentFixture';

const get = (gym: string) =>
  request.get('/dashboard/home').set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

let gym: string;
let gymB: string;
let planId: number;
let lockerId: number;
let towelId: number;
let insuranceId: number;

async function product(name: string, mandatory: 0 | 1): Promise<number> {
  const r = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, is_system, mandatory)
     VALUES (?, ?, 'service', '10.00', 'EUR', 'month', 'active', 0, ?)`, [gym, name, mandatory]);
  return Number(r.insertId);
}

/**
 * A member holding the plan, with three recurring lines:
 * - Locker: Product NOT mandatory, but the plan line says Mandatory and a Promotion requires it.
 * - Towel: Product NOT mandatory, plan line optional.
 * - Insurance: Product mandatory, plan line optional.
 */
async function memberWithPlan(name: string, status = 'active') {
  const m = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gym, name, `${name.replace(/\W/g, '')}-${Date.now()}@example.com`]);
  const memberId = Number(m.insertId);
  const um = await testAssignmentWrite(
    `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, status, starts_at)
     VALUES (?, ?, ?, ?, '2026-01-01')`, [gym, memberId, planId, status]);
  const setId = Number(await ensureTestProductSet(gym, memberId, Number(um.insertId)));
  const snapshotId = await snapshotTestAssignment(Number(um.insertId));
  // The member's Active Product Set carries the plan, as it does once a plan is committed.
  await db.query('INSERT IGNORE INTO product_set_plan_snapshots (product_set_id, plan_snapshot_id) VALUES (?, ?)',
    [setId, snapshotId]);
  for (const [productId, itemName, mandatory] of
    [[lockerId, 'Locker', 1], [towelId, 'Towel', 0], [insuranceId, 'Insurance', 0]] as const) {
    await db.query(
      `INSERT INTO plan_periodical_snapshots (gym_id, plan_snapshot_id, product_id, item_name, item_type, mandatory)
       VALUES (?, ?, ?, ?, 'service', ?)`, [gym, snapshotId, productId, itemName, mandatory]);
  }
  return { memberId, setId };
}

async function event(
  setId: number, memberId: number, productId: number,
  opts: { scheduled?: boolean; dueInDays?: number; tx?: string | null; amount?: string } = {},
) {
  const e = await db.query(
    `INSERT INTO billing_events (gym_id, product_set_id, member_id, event_type, amount, source, billing_date)
     VALUES (?, ?, ?, ?, '10.00', 'system', DATE_ADD(UTC_DATE(), INTERVAL ? DAY))`,
    // #3816 stage 6: an obligation off its schedule is one the run already failed to collect.
    [gym, setId, memberId, opts.scheduled === false ? 'failed_billing' : 'charge_created', opts.dueInDays ?? 0]);
  const eventId = Number(e.insertId);
  await db.query(
    `INSERT INTO billing_event_lines (gym_id, billing_event_id, kind, product_id, item_name, quantity, amount)
     VALUES (?, ?, 'product', ?, 'line', 1, ?)`, [gym, eventId, productId, opts.amount ?? '10.00']);
  if (opts.tx) {
    await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, billing_event_id, amount, status, source, provider_order)
       VALUES (?, ?, ?, '10.00', ?, 'admin', ?)`,
      [gym, memberId, eventId, opts.tx, `h3186-${Math.random().toString(36).slice(2)}`]);
  }
  return eventId;
}

beforeAll(async () => {
  gym = await createTestGym('Home Mandatory');
  gymB = await createTestGym('Home Mandatory B');
  await createTestMembership(gym, 'admin');
  await createTestMembership(gymB, 'admin');
  const p = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status)
     VALUES (?, 'Gold', 'active', 'public')`, [gym]);
  planId = Number(p.insertId);
  lockerId = await product('Locker', 0);
  towelId = await product('Towel', 0);
  insuranceId = await product('Insurance', 1);
  // A live Promotion that grants Locker as a mandatory requirement: it must not make Locker mandatory.
  const promo = await db.query(
    `INSERT INTO promotions (gym_id, name, starts_at, ends_at, lifecycle_status)
     VALUES (?, 'Locker deal', DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY), DATE_ADD(UTC_TIMESTAMP(), INTERVAL 30 DAY), 'active')`,
    [gym]);
  await db.query(
    `INSERT INTO promotion_periodical (gym_id, promotion_id, product_id, quantity, requirement)
     VALUES (?, ?, ?, 1, 'mandatory')`, [gym, Number(promo.insertId), lockerId]);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const registerOf = (g: string, memberId: number) =>
  request.get(`/members/${memberId}/mandatory-products`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', g);

describe('GET /dashboard/home — members without mandatory product (#3186, #3681 stage 2)', () => {
  it('lists exactly the members the Mandatory Products register reports Missing or Expired', async () => {
    // #3816 stage 4: a rejected attempt the run took leaves the obligation unscheduled and `failed`
    // (a still-scheduled obligation reads `scheduled` whatever an earlier attempt did).
    const failed = await memberWithPlan('Failed Fiona');
    await event(failed.setId, failed.memberId, insuranceId, { dueInDays: -5, tx: 'failed', scheduled: false });

    const pending = await memberWithPlan('Pending Pablo');
    await event(pending.setId, pending.memberId, insuranceId, { dueInDays: -1, tx: 'pending' });

    const due = await memberWithPlan('Due Dora');
    await event(due.setId, due.memberId, insuranceId, { dueInDays: 0 });

    const paid = await memberWithPlan('Paid Paula');
    await event(paid.setId, paid.memberId, insuranceId, { dueInDays: -3, tx: 'completed' });

    const future = await memberWithPlan('Future Fred');
    await event(future.setId, future.memberId, insuranceId, { dueInDays: 10 });

    // Towel is not Mandatory: its failed payment does not make the member out of date.
    const optional = await memberWithPlan('Optional Olga');
    await event(optional.setId, optional.memberId, towelId, { dueInDays: -2, tx: 'failed', scheduled: false });

    // Locker Rental: unpaid and due, the plan line says Mandatory and a Promotion requires it,
    // but the Product itself is not Mandatory — never listed (#3568).
    const locker = await memberWithPlan('Locker Lena');
    await event(locker.setId, locker.memberId, lockerId, { dueInDays: -4, tx: 'failed', scheduled: false });
    await event(locker.setId, locker.memberId, lockerId, { dueInDays: 0 });

    const waived = await memberWithPlan('Zero Zack');
    await event(waived.setId, waived.memberId, insuranceId, { dueInDays: -2, amount: '0.00' });

    // A member holding nothing is Missing on the Mandatory Product.
    // #3699: her photo's thumbnail travels with her entry.
    const noraThumb = 'https://cdn.example.com/members/nora-thumbnail.webp';
    const nobody = Number((await db.query(
      'INSERT INTO members (gym_id, name, email, image_thumbnail_url) VALUES (?, ?, ?, ?)',
      [gym, 'Nobody Nora', `nora-${Date.now()}@example.com`, noraThumb])).insertId);

    const res = await get(gym);
    expect(res.status).toBe(200);
    const section = res.body.unpaid_mandatory_products;
    const byName = Object.fromEntries(section.items.map((i: any) => [i.name, i]));
    expect(Object.keys(byName).sort()).toEqual(['Due Dora', 'Failed Fiona', 'Nobody Nora', 'Pending Pablo']);
    expect(section.count).toBe(4);
    expect(byName['Failed Fiona']).toEqual({
      member_id: failed.memberId, name: 'Failed Fiona', image_thumbnail_url: null,
      products: [{ product_id: insuranceId, product_name: 'Insurance', status: 'expired', payment_status: 'failed' }],
    });
    expect(byName['Pending Pablo'].products[0]).toMatchObject({ status: 'expired', payment_status: 'pending' });
    expect(byName['Due Dora'].products[0]).toMatchObject({ status: 'expired', payment_status: 'overdue' });
    expect(byName['Nobody Nora'].image_thumbnail_url).toBe(noraThumb);
    expect(byName['Nobody Nora'].products).toEqual([
      { product_id: insuranceId, product_name: 'Insurance', status: 'missing', payment_status: null },
    ]);
    // A lapse leads a never-held Product; then by name.
    expect(section.items.map((i: any) => i.name)).toEqual(['Due Dora', 'Failed Fiona', 'Pending Pablo', 'Nobody Nora']);

    // The card and the Products tab's register agree for every member.
    for (const id of [failed.memberId, paid.memberId, future.memberId, optional.memberId, nobody]) {
      const reg = await registerOf(gym, id);
      expect(reg.status).toBe(200);
      const outOfDate = reg.body.items.filter((r: any) => r.member.id === id && r.status !== 'active');
      const listed = section.items.find((i: any) => i.member_id === id);
      expect(listed?.products.map((p: any) => [p.product_id, p.status]) ?? [])
        .toEqual(outOfDate.map((r: any) => [r.product.id, r.status]));
    }

    // A successful payment makes the member up to date on the next read.
    const { rows } = await db.query<{ id: number }>(
      'SELECT id FROM billing_events WHERE member_id = ? LIMIT 1', [failed.memberId]);
    await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, billing_event_id, amount, status, source, provider_order)
       VALUES (?, ?, ?, '10.00', 'completed', 'admin', ?)`,
      [gym, failed.memberId, rows[0].id, `h3186-paid-${Date.now()}`]);
    const after = await get(gym);
    expect(after.body.unpaid_mandatory_products.items.find((i: any) => i.member_id === failed.memberId)).toBeUndefined();
    expect(after.body.unpaid_mandatory_products.count).toBe(3);

    // Another gym never sees them.
    const other = await get(gymB);
    expect(other.body.unpaid_mandatory_products).toEqual({ count: 0, items: [] });
  });

  it('lists nobody when the gym has no Mandatory Product, even a member holding nothing', async () => {
    const g = await createTestGym('Home No Mandatory');
    await createTestMembership(g, 'admin');
    await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [g, 'Test2', `t2-${Date.now()}@example.com`]);
    const res = await get(g);
    expect(res.status).toBe(200);
    expect(res.body.unpaid_mandatory_products).toEqual({ count: 0, items: [] });
  });

  it('is absent for a role that cannot read payments', async () => {
    const g = await createTestGym('Home Mandatory Role');
    await createTestMembership(g, 'trainer_performance');
    const res = await get(g);
    expect(res.status).toBe(200);
    expect(res.body.unpaid_mandatory_products).toBeUndefined();
  });
});
