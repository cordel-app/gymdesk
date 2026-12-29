// Tests for invoices.ts router
// #4828 stage 2 — Finance → Income → Invoices: the gym's issued invoices, their
// traceability and their documents. Integration — only the private bucket is mocked.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';

const stored = new Map<string, Buffer>();
vi.mock('../infra/private-storage', () => ({
  isPrivateStorageConfigured: () => true,
  putPrivateDocument: async (key: string, body: Buffer) => {
    if (stored.has(key)) throw new Error('already exists');
    stored.set(key, body); return key;
  },
  getPrivateDocument: async (key: string) => ({ body: stored.get(key)!, contentType: 'application/pdf' }),
  privateObjectExists: async (key: string) => stored.has(key),
}));

import { db } from '../infra/db';
import { invalidateFeatureFlagsCache } from '../infra/featureFlags';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, ensureTestProductSet, request,
} from './helpers';

const PAID_AT = '2026-02-20T10:00:00.000Z';
const FLAGS = ['payments', 'payments.invoices', 'payments.transactions'];
const originalFlags: Record<string, number> = {};

let gymId = '';
let otherGymId = '';
let otherInvoiceId = 0;

interface Case { eventId: number; memberId: number }
// One event per payment status, and the invoices each one issued.
let paid: Case; let partial: Case; let refunded: Case; let unpaid: Case;
let paidInv = 0;
let partialInv = 0; let partialRect = 0;
let replacedInv = 0; let fullInv = 0; let fullRect = 0;
let unpaidInv = 0;

const as = (r: any, gym = gymId) => r.set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gym);
const get = (path: string, gym = gymId) => as(request.get(path), gym);
const list = async (query: Record<string, unknown> = {}) => {
  const res = await get('/invoices').query(query);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { ...res.body, ids: res.body.items.map((i: any) => i.id) as number[] };
};

/** A Billing Event with one cash attempt, collected on `PAID_AT` or still pending. */
async function createEvent(gym: string, amount: string, name: string, collected = true): Promise<Case> {
  const { insertId: memberId } = await db.query(
    'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
    [gym, name, `inv-${Date.now()}-${Math.random().toString(36).slice(2, 7)}@test.com`]);
  const { rows: [ct] } = await db.query<{ id: number }>("SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1");
  const { insertId: eventId } = await db.query(
    `INSERT INTO billing_events (gym_id, product_set_id, member_id, event_type, amount, charge_type_id, source, attempt_count)
     VALUES (?, ?, ?, 'payment_recorded', ?, ?, 'system', 1)`,
    [gym, await ensureTestProductSet(gym, Number(memberId)), memberId, amount, ct.id]);
  await db.query(
    `INSERT INTO billing_event_lines (gym_id, billing_event_id, kind, item_name, quantity, amount)
     VALUES (?, ?, 'product', 'Membership fee', 1, ?)`, [gym, eventId, amount]);
  await db.query(
    `INSERT INTO payment_requests
       (gym_id, member_id, amount, currency, charge_type_id, billing_event_id, status, provider, provider_order,
        source, attempt, method, payment_method_name, created_at, completed_at)
     VALUES (?, ?, ?, 'EUR', ?, ?, ?, 'manual', UUID(), 'manual', 1, 'cash', 'Cash', '2026-02-20 09:00:00', ?)`,
    [gym, memberId, amount, ct.id, eventId, collected ? 'completed' : 'pending', collected ? '2026-02-20 10:00:00' : null]);
  return { eventId: Number(eventId), memberId: Number(memberId) };
}

async function issue(eventId: number, body: object, gym = gymId): Promise<number> {
  const res = await as(request.post(`/payments/billing-events/${eventId}/invoices`), gym).send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.id;
}

/** Refunds the event and returns the rectifying invoice the refund issued. */
async function refund(eventId: number, body: object): Promise<number> {
  const res = await as(request.post(`/payments/billing-events/${eventId}/refund`)).send(body);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  const { rows } = await db.query<{ id: number }>(
    'SELECT id FROM invoices WHERE billing_event_id = ? AND related_invoice_id IS NOT NULL', [eventId]);
  expect(rows).toHaveLength(1);
  return rows[0].id;
}

const setIssuedAt = (id: number, at: string) => db.query('UPDATE invoices SET issued_at = ? WHERE id = ?', [at, id]);

async function pdf(id: number, gym = gymId) {
  return get(`/invoices/${id}/pdf`, gym).buffer(true).parse((res: any, cb: any) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
}

async function setFlag(key: string, enabled: boolean) {
  await db.query('UPDATE feature_flags SET enabled = ? WHERE feature_key = ?', [enabled ? 1 : 0, key]);
  invalidateFeatureFlagsCache();
}

beforeAll(async () => {
  const { rows } = await db.query<{ feature_key: string; enabled: number }>(
    'SELECT feature_key, enabled FROM feature_flags WHERE feature_key IN (?, ?, ?)', FLAGS);
  for (const r of rows) originalFlags[r.feature_key] = Number(r.enabled);

  gymId = await createTestGym('Invoices Gym');
  otherGymId = await createTestGym('Invoices Other Gym');
  for (const g of [gymId, otherGymId]) await createTestMembership(g, 'admin');
  await db.query("UPDATE gyms SET time_zone = 'Europe/Madrid' WHERE id = ?", [gymId]);

  paid = await createEvent(gymId, '30.00', 'Paid Member');
  paidInv = await issue(paid.eventId, { invoice_type: 'simplified' });

  partial = await createEvent(gymId, '40.00', 'Partial Member');
  partialInv = await issue(partial.eventId, { invoice_type: 'simplified' });
  partialRect = await refund(partial.eventId, { kind: 'adhoc', amount: '15.00' });

  refunded = await createEvent(gymId, '50.00', 'Refunded Member');
  replacedInv = await issue(refunded.eventId, { invoice_type: 'simplified' });
  fullInv = await issue(refunded.eventId, {
    invoice_type: 'full', customer_name: 'Acme SL', customer_tax_id: 'B12345674', customer_address: 'Calle 1, Madrid',
  });
  fullRect = await refund(refunded.eventId, { kind: 'full' });

  unpaid = await createEvent(gymId, '25.00', 'Unpaid Member', false);
  unpaidInv = await issue(unpaid.eventId, { invoice_type: 'simplified' });

  const other = await createEvent(otherGymId, '30.00', 'Other Gym Member');
  otherInvoiceId = await issue(other.eventId, { invoice_type: 'simplified' }, otherGymId);

  // The oldest id carries the newest date, so an order by id would show. 23:30 UTC
  // on the 10th is 00:30 on the 11th in Madrid.
  await setIssuedAt(paidInv, '2026-03-10 23:30:00');
  await setIssuedAt(fullRect, '2026-03-08 12:00:00');
  await setIssuedAt(fullInv, '2026-03-07 12:00:00');
  await setIssuedAt(replacedInv, '2026-03-06 12:00:00');
  await setIssuedAt(partialRect, '2026-03-05 12:00:00');
  await setIssuedAt(partialInv, '2026-03-04 12:00:00');
  await setIssuedAt(unpaidInv, '2026-03-03 12:00:00');
  // A number no invoice id can equal.
  await db.query("UPDATE invoices SET fiscal_number = 'S-2026-987654321' WHERE id = ?", [paidInv]);
}, 60_000);

afterEach(async () => {
  for (const [key, enabled] of Object.entries(originalFlags)) {
    await db.query('UPDATE feature_flags SET enabled = ? WHERE feature_key = ?', [enabled, key]);
  }
  invalidateFeatureFlagsCache();
});

afterAll(async () => { await cleanupTestGyms(); await db.end(); });

describe('GET /invoices', () => {
  it('lists the issued invoices newest first, with the status and paid date of their Billing Event', async () => {
    const body = await list();
    expect(body).toMatchObject({ total: 7, offset: 0 });
    expect(body.limit).toBeGreaterThanOrEqual(7);
    expect(body.ids).toEqual([paidInv, fullRect, fullInv, replacedInv, partialRect, partialInv, unpaidInv]);

    expect(body.items[0]).toMatchObject({
      fiscal_number: 'S-2026-987654321', member_id: paid.memberId, member_name: 'Paid Member',
      billing_event_id: paid.eventId, payment_method_name: 'Cash', issued_at: '2026-03-10T23:30:00.000Z',
    });
    // A rectifying invoice states minus its refund; a refund does not move the date the event was paid.
    expect(body.items.map((i: any) => [i.type, Number(i.total), i.payment_status, i.paid_at])).toEqual([
      ['simplified', 30, 'paid', PAID_AT],
      ['rectifying_full', -50, 'refunded', PAID_AT],
      ['full', 50, 'refunded', PAID_AT],
      ['simplified', 50, 'refunded', PAID_AT],
      ['rectifying_simplified', -15, 'partially_refunded', PAID_AT],
      ['simplified', 40, 'partially_refunded', PAID_AT],
      ['simplified', 25, 'pending', null],
    ]);
  });

  it('pages without a filter', async () => {
    const body = await list({ limit: 2, offset: 1 });
    expect(body).toMatchObject({ total: 7, limit: 2, offset: 1 });
    expect(body.ids).toEqual([fullRect, fullInv]);
  });

  it('finds an invoice by partial number, by id, and by #id only', async () => {
    expect((await list({ invoice: '2026-98765' })).ids).toEqual([paidInv]);
    // The same digits: a number matches the fiscal number, #number never does.
    expect((await list({ invoice: '987654321' })).ids).toEqual([paidInv]);
    expect((await list({ invoice: '#987654321' })).ids).toEqual([]);
    expect((await list({ invoice: String(partialInv) })).ids).toContain(partialInv);
    expect((await list({ invoice: `#${partialInv}` })).ids).toEqual([partialInv]);
  });

  it('filters by member', async () => {
    const body = await list({ member_id: partial.memberId });
    expect(body.total).toBe(2);
    expect(body.ids).toEqual([partialRect, partialInv]);
  });

  it('reads the issue dates as inclusive calendar days of the gym time zone', async () => {
    expect((await list({ from: '2026-03-05', to: '2026-03-07' })).ids).toEqual([fullInv, replacedInv, partialRect]);
    expect((await list({ from: '2026-03-11', to: '2026-03-11' })).ids).toEqual([paidInv]);
    expect((await list({ from: '2026-03-10', to: '2026-03-10' })).ids).toEqual([]);

    await db.query("UPDATE gyms SET time_zone = 'UTC' WHERE id = ?", [gymId]);
    try {
      expect((await list({ from: '2026-03-10', to: '2026-03-10' })).ids).toEqual([paidInv]);
    } finally {
      await db.query("UPDATE gyms SET time_zone = 'Europe/Madrid' WHERE id = ?", [gymId]);
    }
  });

  it('refuses an impossible date', async () => {
    for (const key of ['from', 'to']) {
      expect((await get('/invoices').query({ [key]: '2026-02-31' })).status).toBe(400);
    }
  });

  it('tells refunded, partially refunded, paid and pending apart, and pages the filtered set', async () => {
    expect(await list({ status: 'paid' })).toMatchObject({ total: 1, ids: [paidInv] });
    expect(await list({ status: 'partially_refunded' })).toMatchObject({ total: 2, ids: [partialRect, partialInv] });
    expect(await list({ status: 'refunded' })).toMatchObject({ total: 3, ids: [fullRect, fullInv, replacedInv] });
    expect(await list({ status: 'paid,pending' })).toMatchObject({ total: 2, ids: [paidInv, unpaidInv] });
    expect(await list({ status: 'refunded', limit: 2, offset: 1 })).toMatchObject({
      total: 3, limit: 2, offset: 1, ids: [fullInv, replacedInv],
    });
  });

  it('filters by the signed total, inclusive', async () => {
    expect((await list({ amount_max: -15 })).ids).toEqual([fullRect, partialRect]);
    expect((await list({ amount_min: -15, amount_max: 25 })).ids).toEqual([partialRect, unpaidInv]);
    expect((await list({ amount_min: 40 })).ids).toEqual([fullInv, replacedInv, partialInv]);
  });

  it('filters by type, a rectifying invoice being a type of its own', async () => {
    expect((await list({ type: 'simplified' })).ids).toEqual([paidInv, replacedInv, partialInv, unpaidInv]);
    expect((await list({ type: 'full' })).ids).toEqual([fullInv]);
    expect((await list({ type: 'rectifying_simplified,rectifying_full' })).ids).toEqual([fullRect, partialRect]);
  });
});

describe('GET /invoices/:id', () => {
  it('returns every linked invoice, the receipt and the transactions, from any invoice of the event', async () => {
    await db.query(
      "UPDATE billing_events SET receipt_number = 'RC-TEST-1', receipt_issued_at = '2026-02-20 10:00:00' WHERE id = ?",
      [refunded.eventId]);
    const { rows: [payment] } = await db.query<any>('SELECT id FROM payment_requests WHERE billing_event_id = ?', [refunded.eventId]);
    const { rows: [ref] } = await db.query<any>(
      `SELECT pr.id, rr.receipt_number FROM payment_requests pr JOIN refund_receipts rr ON rr.payment_request_id = pr.id
        WHERE pr.refund_of_payment_request_id = ?`, [payment.id]);

    for (const id of [replacedInv, fullRect]) {
      const { status, body } = await get(`/invoices/${id}`);
      expect(status).toBe(200);
      expect(body.id).toBe(id);
      expect(body.billing_event.id).toBe(refunded.eventId);
      expect(Number(body.billing_event.amount)).toBe(50);
      expect(body.billing_event.member_name).toBeTruthy();
      expect(body.receipt).toEqual({ number: 'RC-TEST-1', issued_at: PAID_AT });

      const none = { related_invoice_id: null, replaces_invoice_id: null, replaced_by_invoice_id: null, refund_payment_request_id: null };
      expect(body.invoices).toHaveLength(3);
      const byId = (i: number) => body.invoices.find((x: any) => x.id === i);
      expect(byId(replacedInv)).toMatchObject({ ...none, replaced_by_invoice_id: fullInv, has_document: true });
      expect(byId(fullInv)).toMatchObject({ ...none, replaces_invoice_id: replacedInv, has_document: true });
      expect(byId(fullRect)).toMatchObject({
        ...none, related_invoice_id: fullInv, refund_payment_request_id: ref.id, has_document: true,
      });
      expect([replacedInv, fullInv, fullRect].map((i) => Number(byId(i).total))).toEqual([50, 50, -50]);

      expect(body.transactions).toHaveLength(2);
      expect(body.transactions.find((t: any) => t.id === payment.id)).toMatchObject({
        transaction_type: 'payment', status: 'completed', completed_at: PAID_AT, refund_receipt: null,
      });
      expect(body.transactions.find((t: any) => t.id === ref.id)).toMatchObject({
        transaction_type: 'refund', status: 'completed', refund_of_payment_request_id: payment.id,
        refund_receipt: { receipt_number: ref.receipt_number },
      });
    }
  });

  it('says when an invoice has no stored document', async () => {
    const { rows: [before] } = await db.query<any>(
      'SELECT simplified_not_paid_pdf_key AS a, simplified_paid_pdf_key AS b FROM invoices WHERE id = ?', [unpaidInv]);
    await db.query('UPDATE invoices SET simplified_not_paid_pdf_key = NULL, simplified_paid_pdf_key = NULL WHERE id = ?', [unpaidInv]);
    try {
      expect((await get(`/invoices/${unpaidInv}`)).body.invoices).toMatchObject([{ id: unpaidInv, has_document: false }]);
      expect((await get(`/invoices/${unpaidInv}/pdf`)).status).toBe(404);
    } finally {
      await db.query('UPDATE invoices SET simplified_not_paid_pdf_key = ?, simplified_paid_pdf_key = ? WHERE id = ?', [before.a, before.b, unpaidInv]);
    }
  });
});

describe('GET /invoices/:id/pdf', () => {
  it('streams the document of an original and of a rectifying invoice', async () => {
    const bodies: Buffer[] = [];
    for (const id of [partialInv, partialRect]) {
      const res = await pdf(id);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('application/pdf');
      expect(res.body.subarray(0, 5).toString()).toBe('%PDF-');
      bodies.push(res.body);
    }
    expect(bodies[0].equals(bodies[1])).toBe(false);
  });
});

describe('tenant isolation', () => {
  it("never lists or serves another gym's invoice", async () => {
    const other = await get('/invoices', otherGymId);
    expect(other.status).toBe(200);
    expect(other.body.total).toBe(1);
    expect(other.body.items.map((i: any) => i.id)).toEqual([otherInvoiceId]);
    expect((await list({ invoice: `#${otherInvoiceId}` })).total).toBe(0);

    expect((await get(`/invoices/${paidInv}`, otherGymId)).status).toBe(404);
    expect((await get(`/invoices/${paidInv}/pdf`, otherGymId)).status).toBe(404);
  });

  it('returns 403 to a user with no membership in the gym', async () => {
    const foreign = await createTestGym('Invoices Foreign Gym');
    expect((await get('/invoices', foreign)).status).toBe(403);
  });
});

describe('access', () => {
  const paths = () => ['/invoices', `/invoices/${paidInv}`, `/invoices/${paidInv}/pdf`];

  it('returns 401 without auth', async () => {
    for (const path of paths()) expect((await request.get(path).set('x-gym-id', gymId)).status, path).toBe(401);
  });

  it.each([
    ['accountant', 200], ['nutritionist', 403], ['trainer_performance', 403], ['member', 403],
  ] as const)('%s gets %i', async (role, expected) => {
    const userId = `invoices-${role}`;
    await createTestMembership(gymId, role, userId);
    for (const path of paths()) {
      vi.mocked(verifyToken).mockResolvedValueOnce({ sub: userId } as any);
      expect((await get(path)).status, path).toBe(expected);
    }
  });
});

// The caller is a gym admin: superadmins bypass the flags.
describe('feature flags', () => {
  const statuses = async () => [
    (await get('/invoices')).status,
    (await get(`/invoices/${paidInv}`)).status,
    (await get(`/invoices/${paidInv}/pdf`)).status,
  ];

  it('payments.invoices is seeded on and gates the whole section', async () => {
    expect(originalFlags['payments.invoices']).toBe(1);
    expect(await statuses()).toEqual([200, 200, 200]);
    await setFlag('payments.invoices', false);
    expect(await statuses()).toEqual([403, 403, 403]);
  });

  it('keeps working with Purchases (payments.transactions) off', async () => {
    expect(originalFlags).toHaveProperty(['payments.transactions']);
    await setFlag('payments.transactions', false);
    expect((await get(`/payments/invoices/${paidInv}/pdf`)).status).toBe(403);
    expect(await statuses()).toEqual([200, 200, 200]);
  });

  it('is refused with the whole payments group off', async () => {
    expect(originalFlags).toHaveProperty('payments');
    await setFlag('payments', false);
    expect(await statuses()).toEqual([403, 403, 403]);
  });
});
