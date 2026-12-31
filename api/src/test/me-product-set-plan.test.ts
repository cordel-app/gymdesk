// #2496 stage 4 — Add Plan on the member's shared Draft (`/me/product-sets/:id/plans`).
// Integration: the member's first plan joins the Draft their Products are on, judged by the
// immediate purchase's own checks; one Draft is one purchase, and nothing is charged.
import { TEST_ASSIGNMENTS } from './assignmentReads';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { productSetOfLegacyAssignmentSql } from '../domain/planAssignments';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request } from './helpers';
import { activateWithEvents } from '../api/product-set-configuration';

let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}`;
const TODAY = new Date().toISOString().slice(0, 10);

const as = (clerk: string, method: 'get' | 'post' | 'put' | 'delete', path: string, gid = gymId) => {
  // `/me` (meRouter) authenticates first, then falls through to this router: two verifications.
  vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any).mockResolvedValueOnce({ sub: clerk } as any);
  return (request as any)[method](`/me/product-sets${path}`).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);
};

async function member(): Promise<{ clerk: string; id: number }> {
  const clerk = `me-psp-${uniq()}`;
  await createTestMembership(gymId, 'member', clerk);
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'M', `${clerk}@t.com`, clerk]);
  return { clerk, id: insertId };
}

async function product(name: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
     VALUES (?, ?, 'fee', 'month', 'active', 'public', 'EUR', '10.00', 'inclusive')`, [gymId, name]);
  return insertId;
}

async function plan(price: number, over: { enrollment?: string; optional?: number; mandatory?: number } = {}): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status)
     VALUES (?, ?, 'active', ?)`, [gymId, `Plan-${uniq()}`, over.enrollment ?? 'public']);
  await db.query(`INSERT INTO membership_plan_prices (gym_id, membership_plan_id, price, valid_from, status)
                  VALUES (?, ?, ?, '2020-01-01', 'active')`, [gymId, insertId, price]);
  await db.query(`INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
                  VALUES (?, ?, 1, 'month')`, [gymId, insertId]);
  for (const [pid, mandatory] of [[over.optional, 0], [over.mandatory, 1]] as const) {
    if (pid == null) continue;
    await db.query(`INSERT INTO membership_plan_periodical (gym_id, membership_plan_id, product_id, quantity, mandatory)
                    VALUES (?, ?, ?, 1, ?)`, [gymId, insertId, pid, mandatory]);
  }
  return Number(insertId);
}

beforeAll(async () => { gymId = await createTestGym('Me Product Set Plan Gym'); });
afterAll(async () => {
  await db.query('DELETE FROM billing_events WHERE gym_id = ?', [gymId]);
  await cleanupTestGyms();
  await db.end();
});

describe('POST /me/product-sets/:id/plans', () => {
  it('taking off the plan added first leaves the other plan what it was (#4881 stage 2)', async () => {
    const m = await member();
    const draft = (await as(m.clerk, 'post', '/draft')).body;
    const [first, second] = [await plan(40), await plan(60)];
    const added = [];
    for (const id of [first, second]) {
      const res = await as(m.clerk, 'post', `/${draft.id}/plans`).send({ membership_plan_id: id });
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      added.push(Number(res.body.plan_snapshot_id));
    }
    expect((await as(m.clerk, 'delete', `/${draft.id}/plans/${added[0]}`)).status).toBe(200);
    const { rows } = await db.query<any>(
      `SELECT s.id, s.membership_plan_id, ps.membership_plan_id AS set_plan FROM product_set_plan_snapshots j
         JOIN plan_snapshots s ON s.id = j.plan_snapshot_id JOIN product_sets ps ON ps.id = j.product_set_id
        WHERE j.product_set_id = ?`, [draft.id]);
    expect(rows.map((r: any) => [Number(r.id), Number(r.membership_plan_id), Number(r.set_plan)])).toEqual([[added[1], second, second]]);
  });

  it('puts the plan on the same Draft as the Products, and commits as one version', async () => {
    const m = await member();
    const draft = (await as(m.clerk, 'post', '/draft')).body;
    const locker = await product(`Locker-${uniq()}`);
    expect((await as(m.clerk, 'post', `/${draft.id}/services`).send({ product_id: locker })).status).toBe(200);
    const planId = await plan(40);

    const add = await as(m.clerk, 'post', `/${draft.id}/plans`).send({ membership_plan_id: planId });
    expect(add.status).toBe(200);
    expect(add.body.product_set_id).toBe(draft.id);

    const view = await as(m.clerk, 'get', `/${draft.id}`);
    expect(view.status).toBe(200);
    expect(view.body.membership_plan_id).toBe(planId);
    expect(view.body.plans).toHaveLength(1);
    expect(view.body.plans[0]).toMatchObject({ membership_plan_id: planId, change: 'added' });
    expect(view.body.lines.map((l: any) => l.product_id)).toEqual([locker]);

    // Still one in-flight version for the member, and nothing billed yet.
    const { rows: sets } = await db.query<any>(
      `SELECT COUNT(*) AS n FROM product_sets WHERE gym_id = ? AND owner_member_id = ? AND status = 'in_cart'`, [gymId, m.id]);
    expect(Number(sets[0].n)).toBe(1);
    const { rows: events } = await db.query<any>('SELECT COUNT(*) AS n FROM billing_events WHERE product_set_id = ?', [draft.id]);
    expect(Number(events[0].n)).toBe(0);

    // Committing the Draft activates the plan and the Product together.
    await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: draft.id, today: TODAY }));
    const { rows: um } = await db.query<any>(
      `SELECT um.status FROM ${TEST_ASSIGNMENTS} um JOIN product_sets ps ON ${productSetOfLegacyAssignmentSql('um.id', 'ps')}
        WHERE ps.id = ?`, [draft.id]);
    expect(um[0]?.status).toBe('active');
    // #3235: the committed plan names its assignment, the id the forecast tags its lines with.
    const { rows: umIds } = await db.query<any>(
      `SELECT um.id FROM ${TEST_ASSIGNMENTS} um JOIN product_sets ps ON ${productSetOfLegacyAssignmentSql('um.id', 'ps')}
        WHERE ps.id = ?`, [draft.id]);
    const active = await as(m.clerk, 'get', `/${draft.id}`);
    expect(active.body.plans[0].user_membership_id).toBe(Number(umIds[0].id));
    const { rows: lines } = await db.query<any>(
      `SELECT bl.kind FROM billing_events be JOIN billing_event_lines bl ON bl.billing_event_id = be.id
        WHERE be.product_set_id = ? AND be.event_type = 'charge_created'`, [draft.id]);
    const kinds = new Set(lines.map((l: any) => l.kind));
    expect(kinds.has('membership_fee')).toBe(true);
    expect(lines.length).toBeGreaterThan(1);
  });

  it('keeps a declined optional Product off the plan and refuses declining a mandatory one', async () => {
    const m = await member();
    const draft = (await as(m.clerk, 'post', '/draft')).body;
    const towel = await product(`Towel-${uniq()}`);
    const insurance = await product(`Insurance-${uniq()}`);
    const planId = await plan(30, { optional: towel, mandatory: insurance });

    const refused = await as(m.clerk, 'post', `/${draft.id}/plans`)
      .send({ membership_plan_id: planId, declined_benefits: [{ section: 'periodical', product_id: insurance }] });
    expect(refused.status).toBe(400);

    const ok = await as(m.clerk, 'post', `/${draft.id}/plans`)
      .send({ membership_plan_id: planId, declined_benefits: [{ section: 'periodical', product_id: towel }] });
    expect(ok.status).toBe(200);
    const { rows } = await db.query<any>(
      'SELECT product_id FROM plan_periodical_snapshots WHERE plan_snapshot_id = ?', [ok.body.plan_snapshot_id]);
    expect(rows.map((r: any) => Number(r.product_id))).toEqual([insurance]);
  });

  it("reports each plan line's Mandatory flag and the member a per-member line is for (#2805)", async () => {
    const m = await member();
    const draft = (await as(m.clerk, 'post', '/draft')).body;
    const towel = await product(`Towel-${uniq()}`);
    const insurance = await product(`Insurance-${uniq()}`);
    const planId = await plan(30, { optional: towel, mandatory: insurance });
    const add = await as(m.clerk, 'post', `/${draft.id}/plans`).send({ membership_plan_id: planId });
    expect(add.status).toBe(200);

    const benefitsOf = async () => {
      const view = await as(m.clerk, 'get', `/${draft.id}`);
      expect(view.status).toBe(200);
      return view.body.plans[0].benefits as any[];
    };
    const before = await benefitsOf();
    expect(before.find((b) => b.product_id === insurance)).toMatchObject({ mandatory: true });
    expect(before.find((b) => b.product_id === towel)).toMatchObject({ mandatory: false });

    // A line held per member (#2657 stage 3) names that member.
    await db.query(
      'UPDATE plan_periodical_snapshots SET assigned_member_id = ? WHERE plan_snapshot_id = ? AND product_id = ?',
      [m.id, add.body.plan_snapshot_id, insurance]);
    const after = await benefitsOf();
    expect(after.find((b) => b.product_id === insurance))
      .toMatchObject({ mandatory: true, assigned_member_id: m.id, member_name: 'M' });
    // #3750: an Individual Product is held per covered member from the Draft on.
    expect(after.find((b) => b.product_id === towel))
      .toMatchObject({ assigned_member_id: m.id, member_name: 'M' });
  });

  it("reports each plan line's final price: frozen unit price x quantity after its treatment and Direct Discount (#2892)", async () => {
    const m = await member();
    const draft = (await as(m.clerk, 'post', '/draft')).body;
    const towel = await product(`Towel-${uniq()}`);
    const insurance = await product(`Insurance-${uniq()}`);
    const planId = await plan(30, { optional: towel, mandatory: insurance });
    const add = await as(m.clerk, 'post', `/${draft.id}/plans`).send({ membership_plan_id: planId });
    expect(add.status).toBe(200);
    // The towel: 2 units at the frozen 10.00 with a 25% Direct Discount; the insurance waived.
    await db.query(
      `UPDATE plan_periodical_snapshots SET quantity = 2, direct_adjustment_action = 'percentage_discount', direct_adjustment_value = 25
        WHERE plan_snapshot_id = ? AND product_id = ?`, [add.body.plan_snapshot_id, towel]);
    await db.query(
      `UPDATE plan_periodical_snapshots SET \`action\` = 'waive', \`value\` = NULL
        WHERE plan_snapshot_id = ? AND product_id = ?`, [add.body.plan_snapshot_id, insurance]);
    // The catalogue price moving afterwards changes nothing: the line's own price is frozen.
    await db.query('UPDATE products SET amount = 99.00 WHERE id = ?', [towel]);

    const view = await as(m.clerk, 'get', `/${draft.id}`);
    expect(view.status).toBe(200);
    const benefits = view.body.plans[0].benefits as any[];
    expect(benefits.find((b) => b.product_id === towel).final_price).toBeCloseTo(15, 2);
    expect(benefits.find((b) => b.product_id === insurance).final_price).toBe(0);
  });

  it('adds further plans beside the first and beside the one the member holds, and refuses a plan not offered to members (#3312)', async () => {
    const m = await member();
    const draft = (await as(m.clerk, 'post', '/draft')).body;
    const hidden = await plan(25, { enrollment: 'staff_only' });
    expect((await as(m.clerk, 'post', `/${draft.id}/plans`).send({ membership_plan_id: hidden })).status).toBe(400);

    const first = await plan(25);
    expect((await as(m.clerk, 'post', `/${draft.id}/plans`).send({ membership_plan_id: first })).status).toBe(200);
    // #3312: a second plan joins the same Draft as its own plan snapshot.
    const secondPlan = await plan(26);
    const second = await as(m.clerk, 'post', `/${draft.id}/plans`).send({ membership_plan_id: secondPlan });
    expect(second.status).toBe(200);
    const both = (await as(m.clerk, 'get', `/${draft.id}`)).body;
    expect(both.plans.map((p: any) => Number(p.membership_plan_id)).sort()).toEqual([first, secondPlan].sort());

    // Once committed the member holds those plans: a new Draft carries them and takes another beside them.
    await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: draft.id, today: TODAY }));
    const next = (await as(m.clerk, 'post', '/draft')).body;
    const third = await plan(27);
    const held = await as(m.clerk, 'post', `/${next.id}/plans`).send({ membership_plan_id: third });
    expect(held.status).toBe(200);
    const view = (await as(m.clerk, 'get', `/${next.id}`)).body;
    expect(view.plans).toHaveLength(3);
    const inherited = view.plans.filter((p: any) => p.change === 'inherited');
    expect(inherited).toHaveLength(2);
    expect(view.plans.find((p: any) => p.change === 'added').membership_plan_id).toBe(third);
    // A plan the member holds still cannot be removed from the Draft.
    const remove = await as(m.clerk, 'delete', `/${next.id}/plans/${inherited[0].plan_snapshot_id}`);
    expect(remove.status).toBe(409);
    expect(remove.body.error).toBe('plan_not_removable');
  });

  it('a plan chosen from the catalogue joins the cart holding the Products, and the commit keeps the running plan (#3312)', async () => {
    const m = await member();
    const firstDraft = (await as(m.clerk, 'post', '/draft')).body;
    const running = await plan(30);
    expect((await as(m.clerk, 'post', `/${firstDraft.id}/plans`).send({ membership_plan_id: running })).status).toBe(200);
    await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: firstDraft.id, today: TODAY }));

    const cart = (await as(m.clerk, 'post', '/draft')).body;
    const locker = await product(`Locker-${uniq()}`);
    expect((await as(m.clerk, 'post', `/${cart.id}/services`).send({ product_id: locker })).status).toBe(200);
    const chosenPlan = await plan(35);
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: m.clerk } as any).mockResolvedValueOnce({ sub: m.clerk } as any);
    const chosen = await request.post(`/me/membership-plans/${chosenPlan}/assign`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId).send({});
    expect(chosen.status).toBe(201);
    expect(chosen.body.id).toBe(cart.id);

    const view = (await as(m.clerk, 'get', `/${cart.id}`)).body;
    expect(view.lines.map((l: any) => l.product_id)).toContain(locker);
    expect(view.plans.map((p: any) => [Number(p.membership_plan_id), p.change]))
      .toEqual(expect.arrayContaining([[running, 'inherited'], [chosenPlan, 'added']]));

    await db.transaction((tx) => activateWithEvents(tx, { gymId, productSetId: cart.id, today: TODAY }));
    // The running plan's assignment stays active and nothing was replaced. #4881 stage 1: the added plan
    // is an assignment of its own, like the first; before, only the set's first plan ever opened one.
    const { rows } = await db.query<any>(
      `SELECT um.membership_plan_id, um.status FROM ${TEST_ASSIGNMENTS} um WHERE um.gym_id = ? AND um.member_id = ?`, [gymId, m.id]);
    expect(rows.filter((r: any) => r.status === 'active').map((r: any) => Number(r.membership_plan_id)).sort((x: number, y: number) => x - y))
      .toEqual([running, chosenPlan].sort((x, y) => x - y));
    const { rows: snaps } = await db.query<any>(
      `SELECT s.membership_plan_id, s.status FROM product_set_plan_snapshots j JOIN plan_snapshots s ON s.id = j.plan_snapshot_id
        WHERE j.product_set_id = ? AND j.entitlement_only = 0 ORDER BY j.id`, [cart.id]);
    expect(snaps.map((r: any) => [Number(r.membership_plan_id), r.status])).toEqual([[running, 'active'], [chosenPlan, 'active']]);
  });

  it('removes the plan the Draft added and keeps its Products', async () => {
    const m = await member();
    const draft = (await as(m.clerk, 'post', '/draft')).body;
    const locker = await product(`Locker-${uniq()}`);
    await as(m.clerk, 'post', `/${draft.id}/services`).send({ product_id: locker });
    const added = await as(m.clerk, 'post', `/${draft.id}/plans`).send({ membership_plan_id: await plan(20) });
    expect(added.status).toBe(200);

    const removed = await as(m.clerk, 'delete', `/${draft.id}/plans/${added.body.plan_snapshot_id}`);
    expect(removed.status).toBe(200);
    const view = (await as(m.clerk, 'get', `/${draft.id}`)).body;
    expect(view.plans).toEqual([]);
    expect(view.membership_plan_id).toBeNull();
    expect(view.lines.map((l: any) => l.product_id)).toEqual([locker]);
    const { rows } = await db.query<any>('SELECT COUNT(*) AS n FROM plan_snapshots WHERE id = ?', [added.body.plan_snapshot_id]);
    expect(Number(rows[0].n)).toBe(0);

    // The selection can take a plan again.
    expect((await as(m.clerk, 'post', `/${draft.id}/plans`).send({ membership_plan_id: await plan(21) })).status).toBe(200);
  });

  it("another member cannot add a plan to someone else's Draft", async () => {
    const a = await member();
    const b = await member();
    const draft = (await as(a.clerk, 'post', '/draft')).body;
    const res = await as(b.clerk, 'post', `/${draft.id}/plans`).send({ membership_plan_id: await plan(10) });
    expect(res.status).toBe(404);
  });

  it('400 for a missing plan id', async () => {
    const m = await member();
    const draft = (await as(m.clerk, 'post', '/draft')).body;
    expect((await as(m.clerk, 'post', `/${draft.id}/plans`).send({})).status).toBe(400);
  });
});
