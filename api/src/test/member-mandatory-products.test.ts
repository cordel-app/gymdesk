// #3681 stage 1 — the family-wide Mandatory Products register on the Member card.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestFamily, createTestGym, createTestMembership,
  ensureTestProductSet, request, snapshotTestAssignment,
} from './helpers';
import { testAssignmentWrite } from './assignmentFixture';
import { legacyProductInsert } from './legacyProductFixture';
import { loadGymMandatoryProductRegister } from '../api/mandatory-product-register';

const get = (gym: string, memberId: number) =>
  request.get(`/members/${memberId}/mandatory-products`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);

let gym: string;
let gymB: string;
let planId: number;
let insuranceId: number;
let licenceId: number;
let towelId: number;
let seq = 0;

async function product(name: string, mandatory: 0 | 1, frequency = 'month'): Promise<number> {
  const r = await db.query(
    `INSERT INTO products (gym_id, name, type, amount, currency, billing_frequency, status, is_system, mandatory)
     VALUES (?, ?, 'service', '10.00', 'EUR', ?, 'active', 0, ?)`, [gym, name, frequency, mandatory]);
  return Number(r.insertId);
}

async function member(name: string): Promise<number> {
  seq += 1;
  const m = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gym, name, `mpr-${seq}-${Date.now()}@example.com`]);
  return Number(m.insertId);
}

/** The member holds the plan, which includes Insurance (mandatory) and Towel (not). */
async function holdPlan(memberId: number, status = 'active') {
  const um = await testAssignmentWrite(
    `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, status, starts_at)
     VALUES (?, ?, ?, ?, '2026-01-01')`, [gym, memberId, planId, status]);
  const setId = Number(await ensureTestProductSet(gym, memberId, Number(um.insertId)));
  const snapshotId = await snapshotTestAssignment(Number(um.insertId));
  await db.query('INSERT IGNORE INTO product_set_plan_snapshots (product_set_id, plan_snapshot_id) VALUES (?, ?)',
    [setId, snapshotId]);
  for (const [productId, itemName] of [[insuranceId, 'Insurance'], [towelId, 'Towel']] as const) {
    await db.query(
      `INSERT INTO plan_periodical_snapshots (gym_id, plan_snapshot_id, product_id, item_name, item_type, mandatory)
       VALUES (?, ?, ?, ?, 'service', 1)`, [gym, snapshotId, productId, itemName]);
  }
  return { setId };
}

async function event(setId: number, memberId: number, productId: number,
  opts: { dueInDays: number; tx?: string | null; periodEnd?: string }) {
  const e = await db.query(
    `INSERT INTO billing_events (gym_id, product_set_id, member_id, event_type, amount, source, billing_date)
     VALUES (?, ?, ?, 'charge_created', '10.00', 'system', DATE_ADD(UTC_DATE(), INTERVAL ? DAY))`,
    [gym, setId, memberId, opts.dueInDays]);
  const eventId = Number(e.insertId);
  await db.query(
    `INSERT INTO billing_event_lines (gym_id, billing_event_id, kind, product_id, item_name, quantity, amount,
       period_start, period_end)
     VALUES (?, ?, 'product', ?, 'line', 1, '10.00', DATE_ADD(UTC_DATE(), INTERVAL ? DAY), ?)`,
    [gym, eventId, productId, opts.dueInDays, opts.periodEnd ?? null]);
  if (opts.tx) {
    await db.query(
      `INSERT INTO payment_requests (gym_id, member_id, billing_event_id, amount, status, source, provider_order)
       VALUES (?, ?, ?, '10.00', ?, 'admin', ?)`,
      [gym, memberId, eventId, opts.tx, `mpr-${Math.random().toString(36).slice(2)}`]);
  }
  return eventId;
}

beforeAll(async () => {
  gym = await createTestGym('Mandatory Register');
  gymB = await createTestGym('Mandatory Register B');
  await createTestMembership(gym, 'admin');
  await createTestMembership(gymB, 'admin');
  const p = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status)
     VALUES (?, 'Gold', 'active', 'public')`, [gym]);
  planId = Number(p.insertId);
  insuranceId = await product('Insurance', 1);
  licenceId = await product('Licence', 1, 'year');
  towelId = await product('Towel', 0);
});

afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

const cell = (items: any[], productId: number, memberId: number) =>
  items.find((r) => r.product.id === productId && r.member.id === memberId);

describe('GET /members/:id/mandatory-products (#3681)', () => {
  it('a new family is every Mandatory Product × member as Missing, the same from each member', async () => {
    const owner = await member('Anna New');
    const child = await member('Bruno New');
    await createTestFamily(gym, owner, [child]);

    const a = await get(gym, owner);
    const b = await get(gym, child);
    expect(a.status).toBe(200);
    expect(b.body).toEqual(a.body);
    // Only the catalogue's own Mandatory Products, sorted by product then member.
    expect(a.body.items.map((r: any) => [r.product.name, r.member.name])).toEqual([
      ['Insurance', 'Anna New'], ['Insurance', 'Bruno New'],
      ['Licence', 'Anna New'], ['Licence', 'Bruno New'],
    ]);
    expect(a.body.items.every((r: any) => r.status === 'missing' && r.last_renewal === null
      && r.purchase_id === null && r.billing_event_id === null)).toBe(true);
  });

  it('a plan-included Mandatory Product is Active when paid, Expired when its renewal failed', async () => {
    const paid = await member('Carla Paid');
    const other = await member('Dani Other');
    await createTestFamily(gym, paid, [other]);
    const { setId } = await holdPlan(paid);
    const eventId = await event(setId, paid, insuranceId, { dueInDays: -3, tx: 'completed', periodEnd: '2099-01-31' });

    const res = await get(gym, other);
    expect(res.status).toBe(200);
    const row = cell(res.body.items, insuranceId, paid);
    expect(row.status).toBe('active');
    expect(row.expiry).toBe('2099-01-31');
    expect(row.last_renewal).not.toBeNull();
    expect(row.billing_event_id).toBe(eventId);
    expect(row.sources).toEqual(['plan_line']);
    // Another member is not covered because a family member holds the Product.
    expect(cell(res.body.items, insuranceId, other).status).toBe('missing');
    // A non-mandatory plan line never appears.
    expect(res.body.items.some((r: any) => r.product.id === towelId)).toBe(false);

    const failed = await member('Eva Failed');
    const { setId: failedSet } = await holdPlan(failed);
    await event(failedSet, failed, insuranceId, { dueInDays: -40, tx: 'completed' });
    const failedEvent = await event(failedSet, failed, insuranceId, { dueInDays: -5, tx: 'failed' });
    const f = await get(gym, failed);
    const fr = cell(f.body.items, insuranceId, failed);
    expect(fr.status).toBe('expired');
    // The last renewal is the successful payment, never the failed one.
    const { rows: [okDate] } = await db.query<any>(
      'SELECT DATE_FORMAT(DATE_ADD(UTC_DATE(), INTERVAL -40 DAY), \'%Y-%m-%d\') AS d');
    expect(fr.last_renewal).toBe(okDate.d);
    expect(fr.billing_event_id).toBe(failedEvent);
  });

  it('a paid one-time purchase covers its member until its validity ends', async () => {
    const buyer = await member('Fran Buyer');
    await legacyProductInsert(`INSERT INTO member_products_oneoff_snapshot
       (gym_id, member_id, product_id, status, product_name, product_type, billing_frequency,
        units, amount, currency, purchased_at, valid_until, created_by)
     VALUES (?, ?, ?, 'active', 'Licence', 'other', 'year', NULL, '20.00', 'EUR',
             DATE_SUB(UTC_TIMESTAMP(), INTERVAL 10 DAY), DATE_ADD(UTC_DATE(), INTERVAL 355 DAY), 'Test')`,
    [gym, buyer, licenceId]);
    const lapsed = await member('Gil Lapsed');
    await legacyProductInsert(`INSERT INTO member_products_oneoff_snapshot
       (gym_id, member_id, product_id, status, product_name, product_type, billing_frequency,
        units, amount, currency, purchased_at, valid_until, created_by)
     VALUES (?, ?, ?, 'active', 'Licence', 'other', 'year', NULL, '20.00', 'EUR',
             DATE_SUB(UTC_TIMESTAMP(), INTERVAL 400 DAY), DATE_SUB(UTC_DATE(), INTERVAL 35 DAY), 'Test')`,
    [gym, lapsed, licenceId]);

    const a = cell((await get(gym, buyer)).body.items, licenceId, buyer);
    expect(a.status).toBe('active');
    expect(a.sources).toEqual(['purchase']);
    expect(a.expiry).not.toBeNull();
    const b = cell((await get(gym, lapsed)).body.items, licenceId, lapsed);
    expect(b.status).toBe('expired');
  });

  // #3695 — the register follows the lifecycle of the coverage behind each row.
  describe('lifecycle sync (#3695)', () => {
    const dayOffset = async (days: number) => (await db.query<any>(
      "SELECT DATE_FORMAT(DATE_ADD(UTC_DATE(), INTERVAL ? DAY), '%Y-%m-%d') AS d", [days])).rows[0].d as string;
    const setPlanLifecycle = (setId: number, status: string, endsInDays: number) => db.query(
      `UPDATE plan_snapshots SET status = ?, ends_at = DATE_ADD(UTC_DATE(), INTERVAL ? DAY)
        WHERE id IN (SELECT plan_snapshot_id FROM product_set_plan_snapshots WHERE product_set_id = ?)`,
      [status, endsInDays, setId]);

    it('a plan cancelling at its End Date reads Cancels at End Date with that end as the expiry', async () => {
      const holder = await member('Ines Cancelling');
      const sibling = await member('Joan Sibling');
      await createTestFamily(gym, holder, [sibling]);
      const { setId } = await holdPlan(holder);
      // Last paid long enough ago that the monthly term it bought is over: the plan's end governs.
      await event(setId, holder, insuranceId, { dueInDays: -40, tx: 'completed' });
      const { setId: siblingSet } = await holdPlan(sibling);
      await event(siblingSet, sibling, insuranceId, { dueInDays: -40, tx: 'completed' });
      expect(cell((await get(gym, holder)).body.items, insuranceId, holder).status).toBe('active');

      await setPlanLifecycle(setId, 'active_cancel_at_period_end', 10);
      const items = (await get(gym, holder)).body.items;
      const row = cell(items, insuranceId, holder);
      expect(row.status).toBe('cancels_on_end_date');
      expect(row.expiry).toBe(await dayOffset(10));
      // The sibling's own plan is untouched.
      const sib = cell(items, insuranceId, sibling);
      expect(sib.status).toBe('active');

      // Once the end date has passed the row is Expired at that date.
      await setPlanLifecycle(setId, 'cancelled', -2);
      const ended = cell((await get(gym, holder)).body.items, insuranceId, holder);
      expect(ended.status).toBe('expired');
      expect(ended.expiry).toBe(await dayOffset(-2));
    });

    it('another coverage source keeps the Product Active when one plan cancels', async () => {
      const holder = await member('Kai Two Sources');
      const { setId } = await holdPlan(holder);
      await setPlanLifecycle(setId, 'active_cancel_at_period_end', 5);
      await legacyProductInsert(`INSERT INTO member_products_oneoff_snapshot
         (gym_id, member_id, product_id, status, product_name, product_type, billing_frequency,
          units, amount, currency, purchased_at, valid_until, created_by)
       VALUES (?, ?, ?, 'active', 'Insurance', 'other', 'once', NULL, '10.00', 'EUR',
               DATE_SUB(UTC_TIMESTAMP(), INTERVAL 1 DAY), NULL, 'Test')`, [gym, holder, insuranceId]);
      const row = cell((await get(gym, holder)).body.items, insuranceId, holder);
      expect(row.status).toBe('active');
      expect(row.expiry).toBeNull();
      expect(row.sources.sort()).toEqual(['plan_line', 'purchase']);
    });

    it('a cancelled one-time purchase reads Cancels at End Date until its validity ends', async () => {
      const buyer = await member('Lia Cancelled');
      await legacyProductInsert(`INSERT INTO member_products_oneoff_snapshot
         (gym_id, member_id, product_id, status, product_name, product_type, billing_frequency,
          units, amount, currency, purchased_at, valid_until, cancelled_on, created_by)
       VALUES (?, ?, ?, 'active', 'Licence', 'other', 'year', NULL, '20.00', 'EUR',
               DATE_SUB(UTC_TIMESTAMP(), INTERVAL 10 DAY), DATE_ADD(UTC_DATE(), INTERVAL 30 DAY), UTC_DATE(), 'Test')`,
      [gym, buyer, licenceId]);
      const row = cell((await get(gym, buyer)).body.items, licenceId, buyer);
      expect(row.status).toBe('cancels_on_end_date');
      expect(row.expiry).toBe(await dayOffset(30));
    });

    it('a recurring Product line with an end date reads Cancels at End Date; a new line restores Active', async () => {
      const owner = await member('Mia Recurring');
      const { setId } = await holdPlan(owner);
      await legacyProductInsert(`INSERT INTO member_products_recurrent_snapshot
         (gym_id, product_set_id, product_id, quantity, starts_at, ends_at, item_name, item_type, item_billing_frequency, unit_price, currency)
       VALUES (?, ?, ?, 1, DATE_SUB(UTC_DATE(), INTERVAL 20 DAY), DATE_ADD(UTC_DATE(), INTERVAL 8 DAY),
               'Licence', 'service', 'year', 20.00, 'EUR')`, [gym, setId, licenceId]);
      const row = cell((await get(gym, owner)).body.items, licenceId, owner);
      expect(row.status).toBe('cancels_on_end_date');
      expect(row.expiry).toBe(await dayOffset(8));
      expect(row.sources).toEqual(['recurring_line']);

      // New coverage added: an open-ended line of the same Product.
      await legacyProductInsert(`INSERT INTO member_products_recurrent_snapshot
         (gym_id, product_set_id, product_id, quantity, starts_at, item_name, item_type, item_billing_frequency, unit_price, currency)
       VALUES (?, ?, ?, 1, DATE_SUB(UTC_DATE(), INTERVAL 1 DAY), 'Licence', 'service', 'year', 20.00, 'EUR')`,
      [gym, setId, licenceId]);
      const again = cell((await get(gym, owner)).body.items, licenceId, owner);
      expect(again.status).toBe('active');
      expect(again.expiry).toBeNull();
    });

    describe('a paid Product follows its own term, not the plan (#3695 stage 2)', () => {
      const ownTermEnd = async (paidDaysAgo: number, unit: 'YEAR' | 'MONTH') => (await db.query<any>(
        `SELECT DATE_FORMAT(DATE_SUB(DATE_ADD(DATE_SUB(UTC_DATE(), INTERVAL ? DAY), INTERVAL 1 ${unit}), INTERVAL 1 DAY), '%Y-%m-%d') AS d`,
        [paidDaysAgo])).rows[0].d as string;
      const linePlan = async (memberId: number, productId: number) => {
        const { setId } = await holdPlan(memberId);
        await db.query(
          `INSERT INTO plan_periodical_snapshots (gym_id, plan_snapshot_id, product_id, item_name, item_type, mandatory)
           SELECT ?, plan_snapshot_id, ?, 'Line', 'service', 1 FROM product_set_plan_snapshots WHERE product_set_id = ?`,
          [gym, productId, setId]);
        return setId;
      };

      it('a plan cancelled before a paid Yearly Product ends keeps it covered for its own year', async () => {
        const holder = await member('Olga Yearly');
        const setId = await linePlan(holder, licenceId);
        await event(setId, holder, licenceId, { dueInDays: -4, tx: 'completed' });
        await setPlanLifecycle(setId, 'active_cancel_at_period_end', 26);
        const row = cell((await get(gym, holder)).body.items, licenceId, holder);
        expect(row.status).toBe('cancels_on_end_date');
        expect(row.expiry).toBe(await ownTermEnd(4, 'YEAR'));

        // The plan's End Date passed: still covered by the Product's own paid year.
        await setPlanLifecycle(setId, 'cancelled', -1);
        const after = cell((await get(gym, holder)).body.items, licenceId, holder);
        expect(after.status).toBe('cancels_on_end_date');
        expect(after.expiry).toBe(await ownTermEnd(4, 'YEAR'));
      });

      it('once the Product\'s own term has passed the row is Expired at that date', async () => {
        const holder = await member('Pau Lapsed');
        const setId = await linePlan(holder, licenceId);
        await event(setId, holder, licenceId, { dueInDays: -400, tx: 'completed' });
        await setPlanLifecycle(setId, 'cancelled', -300);
        const row = cell((await get(gym, holder)).body.items, licenceId, holder);
        expect(row.status).toBe('expired');
        expect(row.expiry).toBe(await ownTermEnd(400, 'YEAR'));
      });

      it('a paid Once Product does not expire because its plan is cancelled', async () => {
        const holder = await member('Quim Once');
        const registrationId = await product('Registration', 1, 'once');
        const setId = await linePlan(holder, registrationId);
        await event(setId, holder, registrationId, { dueInDays: -60, tx: 'completed', periodEnd: '2020-01-31' });
        await setPlanLifecycle(setId, 'cancelled', -5);
        const row = cell((await get(gym, holder)).body.items, registrationId, holder);
        expect(row.status).toBe('active');
        expect(row.expiry).toBeNull();
      });

      it('an unpaid plan line still ends with its plan', async () => {
        const holder = await member('Rita Unpaid');
        const setId = await linePlan(holder, licenceId);
        await setPlanLifecycle(setId, 'active_cancel_at_period_end', 6);
        const row = cell((await get(gym, holder)).body.items, licenceId, holder);
        expect(row.status).toBe('cancels_on_end_date');
        expect(row.expiry).toBe(await dayOffset(6));
      });
    });

    // #4875 — a coverage that starts later is Pending, and an end date is inclusive.
    describe('future start and end-date boundary (#4875)', () => {
      const startPlan = (setId: number, status: string, startsInDays: number) => db.query(
        `UPDATE plan_snapshots SET status = ?, starts_at = DATE_ADD(UTC_DATE(), INTERVAL ? DAY)
          WHERE id IN (SELECT plan_snapshot_id FROM product_set_plan_snapshots WHERE product_set_id = ?)`,
        [status, startsInDays, setId]);
      const recurringLine = (setId: number, startsInDays: number, endsInDays: number | null) => legacyProductInsert(
        `INSERT INTO member_products_recurrent_snapshot
           (gym_id, product_set_id, product_id, quantity, starts_at, ends_at, item_name, item_type, item_billing_frequency, unit_price, currency)
         VALUES (?, ?, ?, 1, DATE_ADD(UTC_DATE(), INTERVAL ? DAY), DATE_ADD(UTC_DATE(), INTERVAL ? DAY),
                 'Licence', 'service', 'year', 20.00, 'EUR')`, [gym, setId, licenceId, startsInDays, endsInDays]);
      const statusOf = async (productId: number, memberId: number) =>
        cell((await get(gym, memberId)).body.items, productId, memberId).status;

      it('a plan that starts tomorrow is Pending, on the register and on Home, and Active once it starts', async () => {
        const holder = await member('Sara Future');
        const { setId } = await holdPlan(holder);
        for (const status of ['active', 'pending_payment']) {
          await startPlan(setId, status, 1);
          expect(await statusOf(insuranceId, holder)).toBe('pending');
        }
        const home = await loadGymMandatoryProductRegister(gym);
        expect(home.find((r) => r.product.id === insuranceId && r.member.id === holder)?.status).toBe('pending');

        await startPlan(setId, 'active', 0);
        expect(await statusOf(insuranceId, holder)).toBe('active');
        // Its start arrived and it was never paid: nothing was contracted.
        await startPlan(setId, 'pending_payment', 0);
        expect(await statusOf(insuranceId, holder)).toBe('missing');
        // Cancelled before it began: nothing is ahead.
        await startPlan(setId, 'cancelled', 1);
        expect(await statusOf(insuranceId, holder)).toBe('expired');
      });

      it('a recurring Product line that starts later is Pending, also on a set awaiting payment', async () => {
        const owner = await member('Teo Future Line');
        const { setId } = await holdPlan(owner);
        await recurringLine(setId, 5, null);
        expect(await statusOf(licenceId, owner)).toBe('pending');
        await db.query("UPDATE product_sets SET status = 'pending_payment' WHERE id = ?", [setId]);
        expect(await statusOf(licenceId, owner)).toBe('pending');
      });

      it('on its end date a Product is not Expired yet; the day after it is', async () => {
        const holder = await member('Uma Last Day');
        const { setId } = await holdPlan(holder);
        await setPlanLifecycle(setId, 'active_cancel_at_period_end', 0);
        expect(await statusOf(insuranceId, holder)).toBe('cancels_on_end_date');
        await setPlanLifecycle(setId, 'active_cancel_at_period_end', -1);
        expect(await statusOf(insuranceId, holder)).toBe('expired');

        for (const [name, endsIn, status] of [['Vera Line', 0, 'cancels_on_end_date'], ['Will Line', -1, 'expired']] as const) {
          const m = await member(name);
          const held = await holdPlan(m);
          await recurringLine(held.setId, -20, endsIn);
          expect(await statusOf(licenceId, m)).toBe(status);
        }
      });
    });

    it('creates no purchase, renewal, billing event or payment', async () => {
      const count = async () => (await db.query<any>(
        `SELECT (SELECT COUNT(*) FROM billing_events WHERE gym_id = ?) AS e,
                (SELECT COUNT(*) FROM payment_requests WHERE gym_id = ?) AS p,
                (SELECT COUNT(*) FROM product_oneoff_snapshots WHERE gym_id = ?) AS o`, [gym, gym, gym])).rows[0];
      const before = await count();
      const m = await member('Nil Reader');
      await get(gym, m);
      expect(await count()).toEqual(before);
    });
  });

  it('is tenant-scoped and authenticated', async () => {
    const m = await member('Hugo Tenant');
    expect((await get(gymB, m)).status).toBe(404);
    expect((await request.get(`/members/${m}/mandatory-products`).set('x-gym-id', gym)).status).toBe(401);
  });
});
