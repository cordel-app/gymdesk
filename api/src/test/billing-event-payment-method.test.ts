// #4896: Change payment method on a scheduled Billing Event. The API decides again whether the
// event is scheduled and the method usable, changes nothing else, and audits the change.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { TEST_AUTH_HEADER, cleanupTestGyms, createTestFamily, createTestGym, createTestMembership, request } from './helpers';

let gymId: string;
let otherGymId: string;
let readOnlyGymId: string;
let memberGymId: string;

const isoDay = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const DUE = isoDay(12);
const uniq = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

beforeAll(async () => {
  gymId = await createTestGym('BE Method Gym');
  otherGymId = await createTestGym('BE Method Other');
  readOnlyGymId = await createTestGym('BE Method Trainer');
  memberGymId = await createTestGym('BE Method Member');
  await createTestMembership(gymId, 'admin');
  await createTestMembership(otherGymId, 'admin');
  await createTestMembership(readOnlyGymId, 'trainer_performance');
  await createTestMembership(memberGymId, 'member');
});
afterAll(async () => { await cleanupTestGyms(); await db.end(); });

async function createMember(opts: { card?: boolean; gym?: string } = {}): Promise<number> {
  const gym = opts.gym ?? gymId;
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)', [gym, 'Method Member', `bem-${uniq()}@test.com`]);
  if (opts.card) {
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id) VALUES (?, ?, 'monei', 'tok', 'seq')`,
      [gym, insertId]);
  }
  return Number(insertId);
}

async function createEvent(memberId: number, gym = gymId): Promise<number> {
  const { insertId: setId } = await db.query(
    `INSERT INTO product_sets (gym_id, owner_member_id, status, starts_at) VALUES (?, ?, 'active', ?)`, [gym, memberId, isoDay(-1)]);
  const { insertId } = await db.query(
    `INSERT INTO billing_events (gym_id, member_id, event_type, name, source, amount, product_set_id, billing_date)
     VALUES (?, ?, 'charge_created', 'Gym · February · Gold', 'system', '45.00', ?, ?)`, [gym, memberId, setId, DUE]);
  return Number(insertId);
}

const auth = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const path = (id: number) => `/payments/billing-events/${id}/payment-method`;
const get = (id: number, gym?: string) => auth(request.get(path(id)), gym);
const put = (id: number, payment_method: unknown, gym?: string) => auth(request.put(path(id)), gym).send({ payment_method });
const row = async (id: number) => (await db.query<any>('SELECT * FROM billing_events WHERE id = ?', [id])).rows[0];
const listed = async (id: number, query = '') =>
  (await auth(request.get(`/payments/billing-events?id=${id}${query}`))).body.items[0];
const audits = async (id: number) => (await db.query<any>(
  "SELECT * FROM audit_logs WHERE gym_id = ? AND entity_type = 'billing_event' AND entity_id = ? AND action = 'change_payment_method'",
  [gymId, String(id)])).rows;
const json = (v: unknown) => (typeof v === 'string' ? JSON.parse(v) : v);

describe('/payments/billing-events/:id/payment-method (#4896)', () => {
  it('is refused without a session, to a role that cannot write payments, to a member and to another gym', async () => {
    const id = await createEvent(await createMember());
    expect((await request.get(path(id)).set('x-gym-id', gymId)).status).toBe(401);
    expect((await request.put(path(id)).set('x-gym-id', gymId).send({ payment_method: 'cash' })).status).toBe(401);
    for (const gym of [readOnlyGymId, memberGymId]) {
      const own = await createEvent(await createMember({ gym }), gym);
      expect((await get(own, gym)).status).toBe(403);
      expect((await put(own, 'cash', gym)).status).toBe(403);
      expect((await row(own)).payment_method).toBeNull();
    }
    expect((await get(id, otherGymId)).status).toBe(404);
    expect((await put(id, 'cash', otherGymId)).status).toBe(404);
    expect((await row(id)).payment_method).toBeNull();
  });

  it('reads the event, the payer default as its current method, and the methods with their images', async () => {
    const memberId = await createMember();
    await db.query("UPDATE members SET default_payment_method = 'cash' WHERE id = ?", [memberId]);
    const res = await get(await createEvent(memberId));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ name: 'Gym · February · Gold', amount: '45.00', billing_date: DUE, current: { code: 'cash' } });
    const byCode = Object.fromEntries(res.body.options.map((o: any) => [o.code, o]));
    expect(byCode.card).toMatchObject({ available: true });
    expect(byCode.card).toHaveProperty('image_thumbnail_url');
    // No stored card: the member cannot be charged automatically.
    expect(byCode.automated).toMatchObject({ available: false, reason: 'monei_token_missing' });
  });

  it('changes the method and nothing else, shows it in the list, and audits both methods and the actor', async () => {
    const id = await createEvent(await createMember({ card: true }));
    const before = await row(id);
    const res = await put(id, 'cash');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ payment_method: 'cash', previous_payment_method: 'automated', changed: true });

    const { payment_method, modified_at, modified_by, ...rest } = await row(id);
    expect(payment_method).toBe('cash');
    expect(before).toMatchObject(rest);
    const { rows: requests } = await db.query('SELECT id FROM payment_requests WHERE billing_event_id = ?', [id]);
    expect(requests).toEqual([]);

    expect((await get(id)).body.current.code).toBe('cash');
    expect(await listed(id)).toMatchObject({ status: 'scheduled', payment_method_name: 'Cash', can_change_payment_method: true });
    expect(await listed(id, '&payment_method=cash')).toMatchObject({ id });
    expect(await listed(id, '&payment_method=card')).toBeUndefined();
    const options = await auth(request.get('/payments/billing-events/filter-options'));
    expect(options.body.payment_methods.map((m: any) => m.code)).toContain('cash');
    // Pay now opens on the method chosen for the event.
    expect((await auth(request.get(`/payments/billing-events/${id}/pay-now`))).body.default_method).toBe('cash');

    const entries = await audits(id);
    expect(entries).toHaveLength(1);
    expect(entries[0].actor_user_id).toBe('test-user-id');
    expect(entries[0].created_at).toBeTruthy();
    expect(json(entries[0].previous_values)).toMatchObject({ payment_method: 'automated' });
    expect(json(entries[0].new_values)).toMatchObject({ payment_method: 'cash' });
  });

  it('writes nothing for the method the event already has', async () => {
    const id = await createEvent(await createMember());
    const res = await put(id, 'automated');
    expect(res.status).toBe(200);
    expect(res.body.changed).toBe(false);
    expect((await row(id)).payment_method).toBeNull();
    expect(await audits(id)).toEqual([]);
  });

  it('refuses an unknown method, a missing one, an inactive one and Automated without a stored card', async () => {
    const id = await createEvent(await createMember());
    expect((await put(id, 'bitcoin')).status).toBe(400);
    expect((await put(id, undefined)).status).toBe(400);
    expect((await put(id, 'cash')).status).toBe(200);
    const noCard = await put(id, 'automated');
    expect(noCard.status).toBe(409);
    expect(noCard.body).toMatchObject({ error: 'payment_method_unavailable', reason: 'monei_token_missing' });
    await db.query("UPDATE base_payment_methods SET status = 'inactive' WHERE code = 'card'");
    try {
      expect((await get(id)).body.options.map((o: any) => o.code)).not.toContain('card');
      expect((await put(id, 'card')).status).toBe(409);
    } finally {
      await db.query("UPDATE base_payment_methods SET status = 'active' WHERE code = 'card'");
    }
    expect((await row(id)).payment_method).toBe('cash');
    expect(await audits(id)).toHaveLength(1);
  });

  it('judges Automated by the card of the payer: the Family Owner, not the child', async () => {
    const owner = await createMember({ card: true });
    const child = await createMember();
    await createTestFamily(gymId, owner, [child]);
    await db.query("UPDATE members SET default_payment_method = 'cash' WHERE id = ?", [owner]);
    const id = await createEvent(child);
    expect((await get(id)).body.current.code).toBe('cash');
    expect((await put(id, 'automated')).status).toBe(200);
  });

  it.each([
    ['cancelled', 'UPDATE billing_events SET cancelled_at = UTC_TIMESTAMP() WHERE id = ?'],
    ['failed', "UPDATE billing_events SET event_type = 'failed_billing' WHERE id = ?"],
    ['overdue', 'UPDATE billing_events SET overdue_at = UTC_TIMESTAMP() WHERE id = ?'],
    ['paid', `INSERT INTO payment_requests (gym_id, member_id, amount, currency, billing_event_id, status, provider, provider_order, source, method, created_at)
              SELECT gym_id, member_id, amount, 'EUR', id, 'completed', 'manual', UUID(), 'manual', 'cash', UTC_TIMESTAMP() FROM billing_events WHERE id = ?`],
    ['pending', `INSERT INTO payment_requests (gym_id, member_id, amount, currency, billing_event_id, status, provider, provider_order, source, method, created_at)
              SELECT gym_id, member_id, amount, 'EUR', id, 'pending', 'monei', UUID(), 'admin', 'provider', UTC_TIMESTAMP() FROM billing_events WHERE id = ?`],
  ])('is neither offered nor accepted on a %s event', async (status, sql) => {
    const id = await createEvent(await createMember());
    await db.query(sql, [id]);
    const res = await put(id, 'cash');
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('billing_event_not_scheduled');
    expect((await row(id)).payment_method).toBeNull();
    expect(await listed(id)).toMatchObject({ status, can_change_payment_method: false });
    expect((await get(id)).status).toBe(409);
    expect(await audits(id)).toEqual([]);
  });
});
