// #1121 stages 1 and 2 — `GET /me/products`, the member's own read of the gym's
// Product catalogue, and `POST /me/products/:id/purchase`, how they buy one.
//
// Integration, not unit: what is under test is **which rows a member is shown**,
// that the catalogue is their gym's alone, and that a purchase moves the rows it
// should — the `member_products_oneoff_snapshot` row, its `payment_requests` row and, once the
// provider confirms, the Billing Event. What each row *says*, and how the
// Members App words it, is asserted in `member-products.unit.test.ts` and
// `member-product-purchase.unit.test.ts`, where both halves are pure.
//
// Only the provider's `createPaymentRequest` is stubbed, so no HTTP reaches
// Monei; the webhook still verifies a real Monei signature. Fixtures are
// inserted directly; the HTTP API is used only for the action under test
// (CLAUDE.md).

import crypto from 'crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';
import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER,
  cleanupTestGyms,
  createTestGym,
  createTestMembership,
  request, legacyAssignmentQuery
} from './helpers';
import { TEST_PURCHASES, TEST_PURCHASE_PROMOTIONS } from './productSnapshotReads';

const ROOT = '/me/products';
const MONEI_WEBHOOK_SECRET = 'test-1121-webhook-secret';

// Spread the real module so every *other* consumer of `../payments` that app.ts
// pulls in keeps its own exports, and keep `parseWebhook` real so the webhook
// below is signature-verified like a live one.
const providerCalls = vi.hoisted(() => ({
  createPaymentRequest: [] as Array<{ orderId: string; amount: number; currency: string; description?: string }>,
}));
vi.mock('../payments', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../payments')>();
  return {
    ...actual,
    getPaymentProvider: () => {
      const real = actual.getPaymentProvider();
      return {
        parseWebhook: real.parseWebhook.bind(real),
        createPaymentRequest: async (params: any) => {
          providerCalls.createPaymentRequest.push(params);
          return { providerOrderId: `monei-${params.orderId}`, checkoutUrl: 'https://pay.test/x' };
        },
      };
    },
  };
});

let gymId: string;

// `members.clerk_user_id` is globally UNIQUE (migration 003), so this file
// brings its own Clerk ids rather than claiming the shared `TEST_USER_ID` row.
const MEMBER_CLERK = `mep-member-${Date.now()}`;

let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

interface ItemOpts {
  name: string;
  type?: 'fee' | 'sessions' | 'service' | 'other';
  status?: 'active' | 'inactive';
  enrollment?: 'public' | 'staff_only';
  amount?: string | null;
  frequency?: string | null;
  units?: number | null;
  isSystem?: 0 | 1;
  taxRateId?: number | null;
  description?: string | null;
  deleted?: boolean;
  oneTimePurchase?: boolean;
  onePerMember?: boolean;
}

async function createItem(gid: string, opts: ItemOpts): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products
       (gym_id, name, description, type, units, billing_frequency, status,
        enrollment_status, is_system, currency, amount, tax_rate_id, tax_behavior,
        deleted_at, one_time_purchase, one_per_member)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'EUR', ?, ?, 'inclusive', ?, ?, ?)`,
    [
      gid, opts.name, opts.description ?? null, opts.type ?? 'fee', opts.units ?? null,
      opts.frequency ?? null, opts.status ?? 'active', opts.enrollment ?? 'public',
      opts.isSystem ?? 0, opts.amount === undefined ? '15.00' : opts.amount,
      opts.taxRateId ?? null, opts.deleted ? new Date() : null,
      opts.oneTimePurchase ? 1 : 0, opts.onePerMember ? 1 : 0,
    ],
  );
  return insertId;
}

/** A member row linked to a Clerk id, so `resolveMemberId()` finds it. */
async function createLinkedMember(gid: string, clerkId: string): Promise<number> {
  const { insertId } = await db.query(
    'INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gid, 'Catalogue Member', `mep-${uniq()}@test.com`, clerkId],
  );
  return insertId;
}

/** The member's own call: their token, their gym. */
function asMember(gid: string = gymId, clerkId: string = MEMBER_CLERK) {
  vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerkId } as any);
  return request.get(ROOT).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);
}

const names = (body: any): string[] => body.items.map((i: any) => i.name);

beforeAll(async () => {
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = MONEI_WEBHOOK_SECRET;
  gymId = await createTestGym('Member Products Gym');
  await createTestMembership(gymId, 'member', MEMBER_CLERK);
  await createLinkedMember(gymId, MEMBER_CLERK);
});

afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  await cleanupTestGyms();
  await db.end();
});

describe('auth and gating', () => {
  it('returns 401 without auth', async () => {
    const res = await request.get(ROOT).set('x-gym-id', gymId);
    expect(res.status).toBe(401);
  });

  it('returns 403 for a gym role that is not a member', async () => {
    const roleGymId = await createTestGym('Products Role Guard Gym');
    await createTestMembership(roleGymId, 'admin', 'mep-role-admin');
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: 'mep-role-admin' } as any);
    const res = await request.get(ROOT)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', roleGymId);
    expect(res.status).toBe(403);
  });
});

describe('which Products the member is shown (#1121 Q1)', () => {
  // #3990: in the order staff set in the Admin's Products section, not by name.
  it('lists the gym’s active, public items in the configured order', async () => {
    const gid = await createTestGym('Products Catalogue Gym');
    await createTestMembership(gid, 'member', 'mep-cat-member');
    await createLinkedMember(gid, 'mep-cat-member');
    const locker = await createItem(gid, { name: 'Locker Rental', frequency: 'month' });
    const key = await createItem(gid, { name: 'Access Key', frequency: 'once', amount: '5.00' });
    await db.query('UPDATE products SET position = 2 WHERE id = ?', [locker]);
    await db.query('UPDATE products SET position = 1 WHERE id = ?', [key]);

    const res = await asMember(gid, 'mep-cat-member');
    expect(res.status).toBe(200);
    expect(names(res.body)).toEqual(['Access Key', 'Locker Rental']);
  });

  it('excludes an inactive item, a staff-only one and a deleted one', async () => {
    const gid = await createTestGym('Products Exclusion Gym');
    await createTestMembership(gid, 'member', 'mep-excl-member');
    await createLinkedMember(gid, 'mep-excl-member');
    await createItem(gid, { name: 'Shown' });
    await createItem(gid, { name: 'Parking Fee', status: 'inactive' });
    await createItem(gid, { name: 'Insurance Fee', enrollment: 'staff_only' });
    await createItem(gid, { name: 'Retired Item', deleted: true });

    const res = await asMember(gid, 'mep-excl-member');
    expect(res.status).toBe(200);
    expect(names(res.body)).toEqual(['Shown']);
  });

  // `is_system` says an item was seeded from `charge_types`, not that it is
  // internal — a Locker Rental is a System row and a public one (#1149).
  it('includes a System item that the gym made public', async () => {
    const gid = await createTestGym('Products System Gym');
    await createTestMembership(gid, 'member', 'mep-sys-member');
    await createLinkedMember(gid, 'mep-sys-member');
    await createItem(gid, { name: 'Locker Rental', isSystem: 1, frequency: 'month' });

    const res = await asMember(gid, 'mep-sys-member');
    expect(names(res.body)).toEqual(['Locker Rental']);
  });

  it('is scoped to the caller’s gym', async () => {
    const otherGym = await createTestGym('Products Other Gym');
    await createItem(otherGym, { name: 'Another Gym Locker' });

    const res = await asMember();
    expect(res.status).toBe(200);
    expect(names(res.body)).not.toContain('Another Gym Locker');
  });

  it('a gym with nothing public answers an empty catalogue, not an error', async () => {
    const gid = await createTestGym('Products Empty Gym');
    await createTestMembership(gid, 'member', 'mep-empty-member');
    await createLinkedMember(gid, 'mep-empty-member');
    await createItem(gid, { name: 'Staff Only Fee', enrollment: 'staff_only' });

    const res = await asMember(gid, 'mep-empty-member');
    expect(res.status).toBe(200);
    expect(res.body.items).toEqual([]);
  });
});

// #2905 — the Add Product catalogue's Professional Service filter: the options
// come with the catalogue, and choosing one narrows it on the server.
describe('the Professional Service filter (#2905)', () => {
  async function createService(gid: string, name: string, status: 'active' | 'inactive' = 'active'): Promise<number> {
    const { insertId } = await db.query(
      'INSERT INTO professional_services (gym_id, name, is_system, system_key) VALUES (?, ?, 0, NULL)',
      [gid, name],
    );
    await db.query(
      'INSERT INTO gym_professional_services (gym_id, professional_service_id, status) VALUES (?, ?, ?)',
      [gid, insertId, status],
    );
    return insertId;
  }
  const link = (productId: number, serviceId: number) => db.query(
    'INSERT INTO product_professional_services (gym_id, product_id, professional_service_id) VALUES (?, ?, ?)',
    [gid, productId, serviceId],
  );

  let gid: string;
  let pilates: number;
  let training: number;
  beforeAll(async () => {
    gid = await createTestGym('Products Service Filter Gym');
    await createTestMembership(gid, 'member', 'mep-psf-member');
    await createLinkedMember(gid, 'mep-psf-member');
    pilates = await createService(gid, 'Pilates');
    training = await createService(gid, 'Personal Training');
    const unused = await createService(gid, 'Nutrition Coaching');
    const inactive = await createService(gid, 'Retired Service', 'inactive');
    const hidden = await createService(gid, 'Staff Only Service');
    await link(await createItem(gid, { name: 'Pilates Pack', type: 'sessions', units: 5 }), pilates);
    await link(await createItem(gid, { name: 'PT Pack', type: 'sessions', units: 10 }), training);
    await link(await createItem(gid, { name: 'Old Pack', type: 'sessions', units: 1 }), inactive);
    await link(await createItem(gid, { name: 'Desk Pack', type: 'sessions', units: 1, enrollment: 'staff_only' }), hidden);
    await createItem(gid, { name: 'Towel' });
    void unused;
  });

  it('lists only active services that a visible Product grants, by name', async () => {
    const res = await asMember(gid, 'mep-psf-member');
    expect(res.status).toBe(200);
    expect(res.body.professional_services).toEqual([
      { id: training, name: 'Personal Training' },
      { id: pilates, name: 'Pilates' },
    ]);
  });

  it('a chosen service narrows the list; the options stay the same', async () => {
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: 'mep-psf-member' } as any);
    const res = await request.get(`${ROOT}?professional_service_ids=${pilates}`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);
    expect(res.status).toBe(200);
    expect(names(res.body)).toEqual(['Pilates Pack']);
    expect(res.body.professional_services.map((s: any) => s.id)).toEqual([training, pilates]);
  });

  it('no filter keeps Products that grant no service', async () => {
    const res = await asMember(gid, 'mep-psf-member');
    expect([...names(res.body)].sort()).toEqual(['Old Pack', 'PT Pack', 'Pilates Pack', 'Towel'].sort());
  });

  it('names a service in the member’s language, falling back to the base name', async () => {
    await db.query(
      `INSERT INTO professional_service_translations (professional_service_id, locale, name, description) VALUES (?, 'es', 'Entrenamiento personal', NULL)`,
      [training],
    );
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: 'mep-psf-member' } as any);
    const res = await request.get(ROOT).set('Authorization', TEST_AUTH_HEADER)
      .set('x-gym-id', gid).set('x-locale', 'es');
    expect(res.body.professional_services).toEqual([
      { id: training, name: 'Entrenamiento personal' },
      { id: pilates, name: 'Pilates' },
    ]);
  });
});

describe('what each row carries (#1121 §4)', () => {
  it('quotes the VAT-inclusive price and says tax is included', async () => {
    const gid = await createTestGym('Products Tax Gym');
    await createTestMembership(gid, 'member', 'mep-tax-member');
    await createLinkedMember(gid, 'mep-tax-member');
    const { insertId: rateId } = await db.query(
      `INSERT INTO tax_rates (gym_id, name, rate_percent, is_system, status)
       VALUES (?, 'VAT 21%', 21, 0, 'active')`,
      [gid],
    );
    // Stored inclusive, so the gross figure is the stored amount itself — what
    // changes with the rate is only whether the row claims tax at all.
    await createItem(gid, {
      name: 'Taxed Locker', amount: '15.00', frequency: 'month', taxRateId: rateId,
    });

    const res = await asMember(gid, 'mep-tax-member');
    expect(res.body.items[0]).toMatchObject({
      name: 'Taxed Locker', price_incl_tax: 15, currency: 'EUR',
      tax_included: true, billing_frequency: 'month',
    });
  });

  it('an item with no tax rate claims no tax, and still reports its price', async () => {
    const gid = await createTestGym('Products Untaxed Gym');
    await createTestMembership(gid, 'member', 'mep-untax-member');
    await createLinkedMember(gid, 'mep-untax-member');
    await createItem(gid, { name: 'Plain Fee', amount: '20.00', frequency: 'once' });

    const res = await asMember(gid, 'mep-untax-member');
    expect(res.body.items[0]).toMatchObject({
      name: 'Plain Fee', price_incl_tax: 20, tax_included: false,
    });
  });

  it('an unpriced item reports null rather than zero', async () => {
    const gid = await createTestGym('Products Unpriced Gym');
    await createTestMembership(gid, 'member', 'mep-unpriced-member');
    await createLinkedMember(gid, 'mep-unpriced-member');
    await createItem(gid, { name: 'Premium Fitness App', amount: null, frequency: 'once' });

    const res = await asMember(gid, 'mep-unpriced-member');
    expect(res.body.items[0].price_incl_tax).toBeNull();
  });

  // #942 — the price is the whole package's, and `units` travels so the member
  // can be told so. Nothing divides by it.
  it('a Sessions package carries its units beside the package price', async () => {
    const gid = await createTestGym('Products Sessions Gym');
    await createTestMembership(gid, 'member', 'mep-sess-member');
    await createLinkedMember(gid, 'mep-sess-member');
    await createItem(gid, {
      name: 'Personal Training Class Package (10 Sessions)',
      type: 'sessions', units: 10, amount: '500.00', frequency: 'once',
    });

    const res = await asMember(gid, 'mep-sess-member');
    expect(res.body.items[0]).toMatchObject({ type: 'sessions', units: 10, price_incl_tax: 500 });
  });

  // #1121 stage 2 §6 — the catalogue now says what the member has done about
  // each Product, and whether the Buy action exists for it. A Product nobody
  // has bought is `available`, and `purchasable` is the server's answer rather
  // than something the page derives (a recurring Product is not buyable yet).
  it('reports a purchase state and whether it can be bought', async () => {
    const gid = await createTestGym('Products State Gym');
    await createTestMembership(gid, 'member', 'mep-state-member');
    await createLinkedMember(gid, 'mep-state-member');
    await createItem(gid, { name: 'Day Pass', amount: '10.00', frequency: 'once' });
    await createItem(gid, { name: 'Locker Rental', amount: '15.00', frequency: 'month' });
    await createItem(gid, { name: 'Unpriced Extra', amount: null, frequency: 'once' });

    const res = await asMember(gid, 'mep-state-member');
    const byName = Object.fromEntries(res.body.items.map((i: any) => [i.name, i]));
    expect(byName['Day Pass']).toMatchObject({ purchase_state: 'available', purchasable: true });
    expect(byName['Locker Rental']).toMatchObject({ purchase_state: 'available', purchasable: false });
    expect(byName['Unpriced Extra']).toMatchObject({ purchase_state: 'available', purchasable: false });
  });
});

/* ── #1121 stage 2: buying one ─────────────────────────────────────────────── */

/** The member's own purchase call. */
function buyAs(gid: string, clerkId: string, productId: number) {
  vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerkId } as any);
  return request.post(`${ROOT}/${productId}/purchase`)
    .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);
}

/** A gym with a member of its own, so each case starts from a clean catalogue. */
async function purchaseGym(label: string): Promise<{ gid: string; clerk: string }> {
  const gid = await createTestGym(`Products ${label} Gym`);
  const clerk = `mep-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${uniq()}`;
  await createTestMembership(gid, 'member', clerk);
  await createLinkedMember(gid, clerk);
  return { gid, clerk };
}

function signedHeaders(body: string) {
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac('sha256', MONEI_WEBHOOK_SECRET).update(`${ts}.${body}`).digest('hex');
  return { 'monei-signature': `t=${ts},v1=${sig}` };
}

/** Monei reports an outcome for the purchase's own order. */
async function deliverWebhook(orderId: string, status: 'SUCCEEDED' | 'FAILED') {
  const chargeId = crypto.randomBytes(20).toString('hex');
  const raw = JSON.stringify({
    id: `evt_${chargeId}`,
    type: status === 'SUCCEEDED' ? 'charge.succeeded' : 'charge.failed',
    accountId: 'acc_test',
    livemode: false,
    objectId: chargeId,
    objectType: 'charge',
    createdAt: Math.floor(Date.now() / 1000),
    object: {
      id: chargeId,
      orderId,
      status,
      // A Members App first payment opens the payer's recurring sequence (#4437),
      // so MONEI answers it with a token and a sequence id.
      paymentToken: `tok_${uniq()}`,
      sequenceId: `seq_${uniq()}`,
      paymentMethod: { card: { last4: '4242', brand: 'visa' } },
    },
  });
  const res = await request
    .post('/webhooks/payment')
    .set(signedHeaders(raw))
    .set('Content-Type', 'application/json')
    .send(raw);
  expect(res.status).toBe(200);
}

async function purchaseRows(gid: string) {
  const { rows } = await db.query<any>(
    `SELECT mp.*, pr.source, pr.status AS request_status, pr.provider_order,
            pr.anchor_plan_snapshot_id AS user_membership_id, pr.amount AS request_amount
       FROM ${TEST_PURCHASES} mp
       LEFT JOIN payment_requests pr ON pr.id = mp.payment_request_id
      WHERE mp.gym_id = ? ORDER BY mp.id`,
    [gid],
  );
  return rows;
}

describe('starting a purchase (#1121 stage 2 §5)', () => {
  it('raises a payment for the quoted price and writes a pending purchase', async () => {
    const { gid, clerk } = await purchaseGym('Buy');
    const productId = await createItem(gid, {
      name: 'Personal Training Session', amount: '50.00', frequency: 'once',
    });

    const res = await buyAs(gid, clerk, productId);
    expect(res.status).toBe(201);
    expect(res.body.checkoutUrl).toContain('/checkout?token=');
    expect(res.body).toMatchObject({ amount: 50, currency: 'EUR' });

    // The provider is handed cents, never euros (CLAUDE.md's boundary rule).
    const call = providerCalls.createPaymentRequest.at(-1)!;
    expect(call.amount).toBe(5000);
    // #3288: the payment is described by the purchase's canonical name, the one its event carries.
    const { rows: named } = await db.query<any>(
      `SELECT p.name FROM purchases p WHERE p.gym_id = ? ORDER BY p.id DESC LIMIT 1`, [gid]);
    expect(call.description).toBe(named[0].name);
    expect(call.description).toMatch(/ - Purchase - \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);

    const [row] = await purchaseRows(gid);
    expect(row).toMatchObject({
      product_id: productId,
      status: 'pending_payment',
      product_name: 'Personal Training Session',
      source: 'product_purchase',
      request_status: 'pending',
      created_by: 'Catalogue Member',
    });
    // The payment belongs to the member, not to an assignment (migration 228).
    expect(row.user_membership_id).toBeNull();
    expect(Number(row.amount)).toBe(50);
    expect(Number(row.request_amount)).toBe(50);
    expect(row.purchased_at).toBeNull();
  });

  it('freezes the Sessions package it was bought as, price and units', async () => {
    const { gid, clerk } = await purchaseGym('Snapshot');
    const productId = await createItem(gid, {
      name: 'Ten Sessions', type: 'sessions', units: 10, amount: '500.00', frequency: 'once',
    });

    expect((await buyAs(gid, clerk, productId)).status).toBe(201);
    // The Product is renamed and repriced afterwards: the purchase must not move
    // (#635 §16's rule, one table over).
    await db.query(`UPDATE products SET name = 'Twelve Sessions', amount = '900.00' WHERE id = ?`, [productId]);

    const [row] = await purchaseRows(gid);
    expect(row).toMatchObject({ product_name: 'Ten Sessions', product_type: 'sessions', units: 10 });
    expect(Number(row.amount)).toBe(500);
  });

  it('refuses a second checkout for the same Product', async () => {
    const { gid, clerk } = await purchaseGym('Duplicate');
    const productId = await createItem(gid, { name: 'Day Pass', amount: '10.00', frequency: 'once' });

    expect((await buyAs(gid, clerk, productId)).status).toBe(201);
    const second = await buyAs(gid, clerk, productId);
    expect(second.status).toBe(409);
    expect(second.body.error).toBe('purchase_pending');
    expect(await purchaseRows(gid)).toHaveLength(1);

    // …and the catalogue says so, so the Buy action is not offered again.
    const res = await asMember(gid, clerk);
    expect(res.body.items[0]).toMatchObject({ purchase_state: 'pending_payment', purchasable: false });
  });

  it('refuses a recurring Product, naming stage 2’s boundary', async () => {
    const { gid, clerk } = await purchaseGym('Recurring');
    const productId = await createItem(gid, { name: 'Locker Rental', amount: '15.00', frequency: 'month' });

    const res = await buyAs(gid, clerk, productId);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('recurring_not_supported');
    expect(await purchaseRows(gid)).toHaveLength(0);
  });

  it('refuses an unpriced Product', async () => {
    const { gid, clerk } = await purchaseGym('Unpriced Buy');
    const productId = await createItem(gid, { name: 'Premium App', amount: null, frequency: 'once' });

    const res = await buyAs(gid, clerk, productId);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('no_price');
  });

  // A member must not be able to buy what they cannot be shown: the route reads
  // the Product through the very predicate that built the catalogue.
  it('a staff-only, inactive or deleted Product is a 404', async () => {
    const { gid, clerk } = await purchaseGym('Hidden');
    const staffOnly = await createItem(gid, { name: 'Insurance Fee', enrollment: 'staff_only', frequency: 'once' });
    const inactive = await createItem(gid, { name: 'Parking', status: 'inactive', frequency: 'once' });
    const deleted = await createItem(gid, { name: 'Retired', deleted: true, frequency: 'once' });

    for (const id of [staffOnly, inactive, deleted]) {
      const res = await buyAs(gid, clerk, id);
      expect(res.status, String(id)).toBe(404);
    }
    expect(await purchaseRows(gid)).toHaveLength(0);
  });

  it('another gym’s Product is a 404', async () => {
    const { gid, clerk } = await purchaseGym('Tenant');
    const otherGym = await createTestGym('Products Foreign Gym');
    const foreign = await createItem(otherGym, { name: 'Foreign Pass', amount: '10.00', frequency: 'once' });

    const res = await buyAs(gid, clerk, foreign);
    expect(res.status).toBe(404);
    expect(await purchaseRows(gid)).toHaveLength(0);
    expect(await purchaseRows(otherGym)).toHaveLength(0);
  });

  it('returns 401 without auth and 403 for a role that is not a member', async () => {
    const { gid } = await purchaseGym('Purchase Auth');
    const productId = await createItem(gid, { name: 'Day Pass', amount: '10.00', frequency: 'once' });

    const anon = await request.post(`${ROOT}/${productId}/purchase`).set('x-gym-id', gid);
    expect(anon.status).toBe(401);

    await createTestMembership(gid, 'admin', 'mep-buy-admin');
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: 'mep-buy-admin' } as any);
    const staff = await request.post(`${ROOT}/${productId}/purchase`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);
    expect(staff.status).toBe(403);
  });
});

// #4163 — a past purchase is no reason to refuse another one; only the Product's
// own One-time purchase and One per Member settings are, in the catalogue and the
// purchase route alike.
describe('buying a Product again (#4163)', () => {
  async function buyAndPay(gid: string, clerk: string, productId: number) {
    expect((await buyAs(gid, clerk, productId)).status).toBe(201);
    const rows = await purchaseRows(gid);
    await deliverWebhook(rows[rows.length - 1].provider_order, 'SUCCEEDED');
  }

  it('a Product with neither setting stays on offer after it was bought, and can be bought again', async () => {
    const { gid, clerk } = await purchaseGym('Repeat');
    const productId = await createItem(gid, { name: 'Camiseta', amount: '20.00', frequency: 'once' });
    await buyAndPay(gid, clerk, productId);

    const res = await asMember(gid, clerk);
    expect(res.body.items[0]).toMatchObject({ purchase_state: 'purchased', purchasable: true });
    expect((await buyAs(gid, clerk, productId)).status).toBe(201);
  });

  it('a One-time purchase Product is not on offer once bought, and the route refuses it', async () => {
    const { gid, clerk } = await purchaseGym('RepeatOneTime');
    const productId = await createItem(gid, { name: 'Welcome Kit', amount: '20.00', frequency: 'once', oneTimePurchase: true });
    await buyAndPay(gid, clerk, productId);

    const res = await asMember(gid, clerk);
    expect(res.body.items[0]).toMatchObject({ purchase_state: 'purchased', purchasable: false });
    const again = await buyAs(gid, clerk, productId);
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('already_purchased');
  });

  it('a One per Member Product is refused while held, and on offer again once the instance is no longer active', async () => {
    const { gid, clerk } = await purchaseGym('RepeatOnePerMember');
    const productId = await createItem(gid, { name: 'Locker Key', amount: '20.00', frequency: 'once', onePerMember: true });
    await buyAndPay(gid, clerk, productId);

    expect((await asMember(gid, clerk)).body.items[0]).toMatchObject({ purchase_state: 'purchased', purchasable: false });
    const refused = await buyAs(gid, clerk, productId);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('one_per_member');

    // The instance ran out: it is no longer held, so another may be bought.
    await db.query(
      'UPDATE product_oneoff_snapshots SET valid_until = UTC_DATE() - INTERVAL 1 DAY WHERE gym_id = ? AND product_id = ?',
      [gid, productId],
    );
    expect((await asMember(gid, clerk)).body.items[0]).toMatchObject({ purchasable: true });
    expect((await buyAs(gid, clerk, productId)).status).toBe(201);
  });
});

describe('the payment decides whether the member holds it (#1121 stage 2 §6, #1118 §10)', () => {
  it('a completed payment makes the purchase the member’s, once', async () => {
    const { gid, clerk } = await purchaseGym('Complete');
    const productId = await createItem(gid, { name: 'Day Pass', amount: '10.00', frequency: 'once' });
    expect((await buyAs(gid, clerk, productId)).status).toBe(201);
    const [pending] = await purchaseRows(gid);

    await deliverWebhook(pending.provider_order, 'SUCCEEDED');

    const [row] = await purchaseRows(gid);
    expect(row).toMatchObject({ status: 'active', request_status: 'completed' });
    expect(row.purchased_at).not.toBeNull();

    // The ledger both the member's Payments card and the staff pages read, with
    // no assignment and the member on it.
    const { rows: events } = await db.query<any>(
      `SELECT be.event_type, be.member_id, be.product_set_id, be.amount,
              pr.id AS request_id
         FROM billing_events be
         JOIN payment_requests pr ON pr.billing_event_id = be.id
        WHERE be.gym_id = ?`,
      [gid],
    );
    expect(events).toHaveLength(1);
    // #1325 PR 2: written with the request, linked to it, owned by no ProductSet.
    expect(events[0]).toMatchObject({ event_type: 'product_purchase', member_id: row.member_id });
    expect(events[0].product_set_id).toBeNull();
    expect(events[0].request_id).toBe(pending.payment_request_id);
    expect(Number(events[0].amount)).toBe(10);

    // #4437: a Members App first payment opened the payer's recurring sequence,
    // so the card it returned is stored (token and sequence id).
    const { rows: cards } = await db.query<any>(
      'SELECT id FROM payment_methods WHERE gym_id = ?', [gid],
    );
    expect(cards).toHaveLength(1);

    // Monei retries: the second delivery changes nothing and writes no second
    // Billing Event.
    await deliverWebhook(pending.provider_order, 'SUCCEEDED');
    const { rows: again } = await db.query<any>(
      'SELECT COUNT(*) AS n FROM billing_events WHERE gym_id = ?', [gid],
    );
    expect(Number(again[0].n)).toBe(1);
    expect((await purchaseRows(gid))[0]).toMatchObject({ status: 'active' });

    // …and the catalogue reports it as held, with no Buy action.
    const res = await asMember(gid, clerk);
    expect(res.body.items[0]).toMatchObject({ purchase_state: 'purchased' });
  });

  // #3865: a failed attempt leaves the checkout open (the member may pay again); its Billing
  // Event's 24-hour deadline is what cancels the purchase.
  it('a failed payment keeps the purchase pending until its checkout expires, then leaves the Product available', async () => {
    const { gid, clerk } = await purchaseGym('Failed');
    const productId = await createItem(gid, { name: 'Day Pass', amount: '10.00', frequency: 'once' });
    expect((await buyAs(gid, clerk, productId)).status).toBe(201);
    const [pending] = await purchaseRows(gid);

    await deliverWebhook(pending.provider_order, 'FAILED');
    expect((await purchaseRows(gid))[0]).toMatchObject({ status: 'pending_payment', request_status: 'failed' });

    await db.query('UPDATE billing_events SET expires_at = UTC_TIMESTAMP() - INTERVAL 1 MINUTE WHERE gym_id = ?', [gid]);
    const { expireDueCheckouts } = await import('../api/checkout-expiry');
    await expireDueCheckouts(undefined, { gymId: gid });

    const [row] = await purchaseRows(gid);
    expect(row).toMatchObject({ status: 'cancelled', request_status: 'failed' });
    expect(row.purchased_at).toBeNull();
    // The event written with the request stays as the record of the attempt;
    // it derives `failed` from its request and is not an obligation.
    const { rows: events } = await db.query<any>(
      'SELECT event_type FROM billing_events WHERE gym_id = ?', [gid],
    );
    expect(events).toHaveLength(1);
    expect(events[0].event_type).toBe('product_purchase');

    // The member can try again: the pending key is free and the catalogue says
    // the Product is available.
    const res = await asMember(gid, clerk);
    expect(res.body.items[0]).toMatchObject({ purchase_state: 'available', purchasable: true });
    expect((await buyAs(gid, clerk, productId)).status).toBe(201);
  });

  it('the hosted page loads a purchase’s token and words it as one', async () => {
    const { gid, clerk } = await purchaseGym('Page');
    const productId = await createItem(gid, { name: 'Day Pass', amount: '10.00', frequency: 'once' });
    const res = await buyAs(gid, clerk, productId);
    const token = new URL(res.body.checkoutUrl).searchParams.get('token')!;

    // An INNER JOIN on the assignment answered 404 here for every purchase.
    const page = await request.get(`/payment-page/token/${token}`);
    expect(page.status).toBe(200);
    expect(page.body).toMatchObject({ purpose: 'product_purchase', amount: 10, itemName: 'Day Pass' });
  });
});

/* ── #1118: Promotions on a member's Product ──────────────────────────────── */

interface PromoOpts {
  name?: string;
  appliesTo?: 'product' | 'membership_plan';
  status?: 'active' | 'inactive' | 'expired';
  startsAt?: string;
  endsAt?: string;
  newMembersOnly?: 0 | 1;
}

async function createPromotion(gid: string, opts: PromoOpts = {}): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO promotions
       (gym_id, name, starts_at, ends_at, lifecycle_status, applies_to, stackable,
        only_applicable_for_new_members, free_months, paid_months, bonus_months)
     VALUES (?, ?, ?, ?, ?, ?, 1, ?, 0, 6, 0)`,
    [
      gid, opts.name ?? 'Summer Promotion',
      opts.startsAt ?? '2026-01-01', opts.endsAt ?? '2099-12-31',
      opts.status ?? 'active', opts.appliesTo ?? 'product',
      opts.newMembersOnly ?? 0,
    ],
  );
  return insertId;
}

/** A grant on the Promotion, in the section the Product classifies into. */
async function grantProduct(
  gid: string, promotionId: number, productId: number,
  category: 'session' | 'oneoff' | 'periodical' = 'oneoff',
  opts: { action?: string; value?: number | null; quantity?: number } = {},
) {
  await db.query(
    `INSERT INTO promotion_${category}
       (gym_id, promotion_id, product_id, quantity, \`action\`, \`value\`)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      gid, promotionId, productId, opts.quantity ?? 1,
      opts.action ?? 'percentage_discount', opts.value === undefined ? 50 : opts.value,
    ],
  );
}

function buyWithPromotion(gid: string, clerkId: string, productId: number, promotionId: number) {
  vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerkId } as any);
  return request.post(`${ROOT}/${productId}/purchase`)
    .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid)
    .send({ promotion_id: promotionId });
}

async function applicationRows(gid: string) {
  const { rows } = await db.query<any>(
    `SELECT * FROM ${TEST_PURCHASE_PROMOTIONS} AS legacy WHERE gym_id = ? ORDER BY id`, [gid],
  );
  return rows;
}

describe('which Promotions the catalogue offers (#1118 §4, the thread’s Q4)', () => {
  it('offers the Promotion that grants the Product, with both prices', async () => {
    const { gid, clerk } = await purchaseGym('Offer');
    const productId = await createItem(gid, { name: 'Day Pass', amount: '100.00', frequency: 'once' });
    const promotionId = await createPromotion(gid);
    await grantProduct(gid, promotionId, productId);

    const res = await asMember(gid, clerk);
    expect(res.status).toBe(200);
    expect(res.body.items[0].promotions).toHaveLength(1);
    expect(res.body.items[0].promotions[0]).toMatchObject({
      promotion_id: promotionId,
      promotion_name: 'Summer Promotion',
      action: 'percentage_discount',
      value: 50,
      // A one-off grant names no cycles (the thread's `Q5`).
      duration_cycles: null,
      regular_price_incl_tax: 100,
      final_price_incl_tax: 50,
    });
  });

  it('offers nothing for a Promotion that is not about a Product (#926)', async () => {
    const { gid, clerk } = await purchaseGym('PlanTarget');
    const productId = await createItem(gid, { name: 'Day Pass', amount: '100.00', frequency: 'once' });
    const promotionId = await createPromotion(gid, { appliesTo: 'membership_plan' });
    await grantProduct(gid, promotionId, productId);

    const res = await asMember(gid, clerk);
    expect(res.body.items[0].promotions).toEqual([]);
  });

  it('offers nothing outside the Promotion’s own window, or when it is switched off', async () => {
    const { gid, clerk } = await purchaseGym('Window');
    const productId = await createItem(gid, { name: 'Day Pass', amount: '100.00', frequency: 'once' });
    const ended = await createPromotion(gid, { name: 'Ended', startsAt: '2019-01-01', endsAt: '2020-01-01' });
    const future = await createPromotion(gid, { name: 'Future', startsAt: '2099-01-01' });
    const off = await createPromotion(gid, { name: 'Off', status: 'inactive' });
    for (const id of [ended, future, off]) await grantProduct(gid, id, productId);

    const res = await asMember(gid, clerk);
    expect(res.body.items[0].promotions).toEqual([]);
  });

  it('offers only a grant that lowers the price above nothing', async () => {
    const { gid, clerk } = await purchaseGym('Neutral');
    const productId = await createItem(gid, { name: 'Day Pass', amount: '100.00', frequency: 'once' });
    // Changes nothing.
    const neutral = await createPromotion(gid, { name: 'Neutral' });
    await grantProduct(gid, neutral, productId, 'oneoff', { action: 'no_benefit', value: null });
    // Prices it to nothing (#3082): it IS offered, and buying it completes with no payment.
    const free = await createPromotion(gid, { name: 'Free' });
    await grantProduct(gid, free, productId, 'oneoff', { action: 'waive', value: null });
    // Prices it *higher*: a configuration the vocabulary permits and a
    // promotion it is not.
    const dearer = await createPromotion(gid, { name: 'Dearer' });
    await grantProduct(gid, dearer, productId, 'oneoff', { action: 'fixed_price', value: 250 });

    const res = await asMember(gid, clerk);
    expect(res.body.items[0].promotions.map((p: any) => p.promotion_id)).toEqual([free]);
    // The neutral and the price-raising grants cannot be forced through the purchase.
    for (const id of [neutral, dearer]) {
      expect((await buyWithPromotion(gid, clerk, productId, id)).status).toBe(409);
    }
    // The waiving one completes at once: no hosted page, no payment request.
    const bought = await buyWithPromotion(gid, clerk, productId, free);
    expect(bought.status).toBe(201);
    expect(bought.body.completed).toBe(true);
    expect(bought.body.checkoutUrl).toBeNull();
    expect(bought.body.amount).toBe(0);
  });

  it('reads a Sessions package’s offers from the session section (#550)', async () => {
    const { gid, clerk } = await purchaseGym('Sessions');
    const productId = await createItem(gid, {
      name: 'Ten Pack', type: 'sessions', units: 10, amount: '200.00', frequency: 'once',
    });
    const promotionId = await createPromotion(gid);
    // The same grant in the wrong section is not an offer for it.
    await grantProduct(gid, promotionId, productId, 'oneoff');
    expect((await asMember(gid, clerk)).body.items[0].promotions).toEqual([]);

    await grantProduct(gid, promotionId, productId, 'session', { action: 'fixed_discount', value: 50 });
    const res = await asMember(gid, clerk);
    expect(res.body.items[0].promotions[0]).toMatchObject({
      action: 'fixed_discount', final_price_incl_tax: 150,
    });
  });

  it('honours only_applicable_for_new_members (#927)', async () => {
    const { gid, clerk } = await purchaseGym('NewOnly');
    const productId = await createItem(gid, { name: 'Day Pass', amount: '100.00', frequency: 'once' });
    const promotionId = await createPromotion(gid, { newMembersOnly: 1 });
    await grantProduct(gid, promotionId, productId);

    // A member who has never held a plan is new, so it is offered.
    expect((await asMember(gid, clerk)).body.items[0].promotions).toHaveLength(1);

    // One who holds a live plan is not.
    const { rows: members } = await db.query<any>(
      'SELECT id FROM members WHERE gym_id = ?', [gid],
    );
    const { insertId: planId } = await db.query(
      `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status)
       VALUES (?, 'Standard', 'active', 'public')`,
      [gid],
    );
    await legacyAssignmentQuery(
      `INSERT INTO user_memberships
         (gym_id, member_id, membership_plan_id, status, starts_at, base_price)
       VALUES (?, ?, ?, 'active', CURDATE(), 0)`,
      [gid, members[0].id, planId],
    );
    expect((await asMember(gid, clerk)).body.items[0].promotions).toEqual([]);
  });

  it('is scoped to the caller’s gym', async () => {
    const { gid, clerk } = await purchaseGym('PromoScope');
    const productId = await createItem(gid, { name: 'Day Pass', amount: '100.00', frequency: 'once' });
    const otherGym = await createTestGym('Products Promo Other Gym');
    const otherPromotion = await createPromotion(otherGym, { name: 'Other Gym Promo' });
    // The grant names this gym's Product from another gym's Promotion: the
    // query joins on `gym_id` so it is nobody's offer.
    await db.query(
      `INSERT INTO promotion_oneoff (gym_id, promotion_id, product_id, quantity, \`action\`, \`value\`)
       VALUES (?, ?, ?, 1, 'percentage_discount', 50)`,
      [otherGym, otherPromotion, productId],
    );

    expect((await asMember(gid, clerk)).body.items[0].promotions).toEqual([]);
  });
});

describe('buying with a Promotion (#1118 §5, §7, §10)', () => {
  it('charges the Promotion’s price and freezes the snapshot beside the purchase', async () => {
    const { gid, clerk } = await purchaseGym('ApplyBuy');
    const productId = await createItem(gid, { name: 'Day Pass', amount: '100.00', frequency: 'once' });
    const promotionId = await createPromotion(gid);
    await grantProduct(gid, promotionId, productId);

    const res = await buyWithPromotion(gid, clerk, productId, promotionId);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ amount: 50, currency: 'EUR' });

    // The provider is handed the discounted amount, in cents.
    expect(providerCalls.createPaymentRequest.at(-1)!.amount).toBe(5000);

    const [purchase] = await purchaseRows(gid);
    expect(purchase).toMatchObject({ status: 'pending_payment' });
    expect(Number(purchase.amount)).toBe(50);
    expect(Number(purchase.request_amount)).toBe(50);

    const [application] = await applicationRows(gid);
    expect(application).toMatchObject({
      member_product_id: purchase.id,
      promotion_id: promotionId,
      promotion_name: 'Summer Promotion',
      benefit_action: 'percentage_discount',
      duration_cycles: null,
    });
    expect(Number(application.benefit_value)).toBe(50);
    expect(Number(application.regular_amount)).toBe(100);
    expect(Number(application.final_amount)).toBe(50);
  });

  it('charges the regular price when no Promotion is applied', async () => {
    const { gid, clerk } = await purchaseGym('NoPromo');
    const productId = await createItem(gid, { name: 'Day Pass', amount: '100.00', frequency: 'once' });
    const promotionId = await createPromotion(gid);
    await grantProduct(gid, promotionId, productId);

    // The offer exists and is simply not taken: a Promotion is never applied
    // automatically (§4).
    const res = await buyAs(gid, clerk, productId);
    expect(res.status).toBe(201);
    expect(res.body.amount).toBe(100);
    expect(await applicationRows(gid)).toHaveLength(0);
  });

  it('refuses a Promotion that is no longer on offer, and writes nothing', async () => {
    const { gid, clerk } = await purchaseGym('Lapsed');
    const productId = await createItem(gid, { name: 'Day Pass', amount: '100.00', frequency: 'once' });
    const promotionId = await createPromotion(gid);
    await grantProduct(gid, promotionId, productId);
    // It lapses between the quote and the Buy.
    await db.query(
      "UPDATE promotions SET lifecycle_status = 'inactive' WHERE id = ?", [promotionId],
    );

    const res = await buyWithPromotion(gid, clerk, productId, promotionId);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('promotion_not_applicable');
    expect(await purchaseRows(gid)).toHaveLength(0);
    expect(await applicationRows(gid)).toHaveLength(0);
  });

  it('refuses a Promotion of another gym, and one that does not grant the Product', async () => {
    const { gid, clerk } = await purchaseGym('WrongPromo');
    const productId = await createItem(gid, { name: 'Day Pass', amount: '100.00', frequency: 'once' });
    const unrelated = await createPromotion(gid, { name: 'Unrelated' });

    expect((await buyWithPromotion(gid, clerk, productId, unrelated)).status).toBe(409);
    expect((await buyWithPromotion(gid, clerk, productId, 999_999)).status).toBe(409);
    expect(await purchaseRows(gid)).toHaveLength(0);
  });

  it('refuses a malformed promotion_id without reaching the provider', async () => {
    const { gid, clerk } = await purchaseGym('BadPromoId');
    const productId = await createItem(gid, { name: 'Day Pass', amount: '100.00', frequency: 'once' });
    const before = providerCalls.createPaymentRequest.length;

    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any);
    const res = await request.post(`${ROOT}/${productId}/purchase`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid)
      .send({ promotion_id: 'not-a-number' });
    expect(res.status).toBe(400);
    expect(providerCalls.createPaymentRequest).toHaveLength(before);
  });

  it('reports the frozen application once the payment lands, and stops offering it', async () => {
    const { gid, clerk } = await purchaseGym('AppliedRead');
    // #4163: only a Product that cannot be bought again stops offering; a One-time purchase one.
    const productId = await createItem(gid, { name: 'Day Pass', amount: '100.00', frequency: 'once', oneTimePurchase: true });
    const promotionId = await createPromotion(gid);
    await grantProduct(gid, promotionId, productId);
    await buyWithPromotion(gid, clerk, productId, promotionId);
    const [pending] = await purchaseRows(gid);
    await deliverWebhook(pending.provider_order, 'SUCCEEDED');

    const res = await asMember(gid, clerk);
    expect(res.body.items[0]).toMatchObject({ purchase_state: 'purchased' });
    // Held already: there is nothing left to apply.
    expect(res.body.items[0].promotions).toEqual([]);
    expect(res.body.items[0].applied_promotion).toMatchObject({
      promotion_id: promotionId,
      promotion_name: 'Summer Promotion',
      benefit_action: 'percentage_discount',
      regular_amount: 100,
      final_amount: 50,
    });

    // The Billing Event records the discounted charge, which is what §14 asks:
    // the events come from the snapshot, not from the catalogue price.
    const { rows: events } = await db.query<any>(
      'SELECT amount, event_type FROM billing_events WHERE gym_id = ?', [gid],
    );
    expect(events).toHaveLength(1);
    expect(Number(events[0].amount)).toBe(50);
  });

  it('keeps the snapshot when the Promotion is edited afterwards (§7, §13)', async () => {
    const { gid, clerk } = await purchaseGym('Immutable');
    const productId = await createItem(gid, { name: 'Day Pass', amount: '100.00', frequency: 'once' });
    const promotionId = await createPromotion(gid);
    await grantProduct(gid, promotionId, productId);
    await buyWithPromotion(gid, clerk, productId, promotionId);
    const [pending] = await purchaseRows(gid);
    await deliverWebhook(pending.provider_order, 'SUCCEEDED');

    // 50% → 30%, renamed, switched off, and the Product repriced under it.
    await db.query(
      "UPDATE promotions SET name = 'Winter Promotion', lifecycle_status = 'inactive' WHERE id = ?",
      [promotionId],
    );
    await db.query(
      "UPDATE promotion_oneoff SET `value` = 30 WHERE promotion_id = ?", [promotionId],
    );
    await db.query("UPDATE products SET amount = '250.00' WHERE id = ?", [productId]);

    const res = await asMember(gid, clerk);
    expect(res.body.items[0].applied_promotion).toMatchObject({
      promotion_name: 'Summer Promotion',
      benefit_value: 50,
      regular_amount: 100,
      final_amount: 50,
    });
  });

  it('expresses a Periodic grant’s duration in billing cycles (§6, #1135)', async () => {
    // Stage 2 cannot *buy* a recurring Product, so this asserts the duration
    // rule where it is readable: the offer a Periodic grant produces.
    const { gid, clerk } = await purchaseGym('Cycles');
    const productId = await createItem(gid, { name: 'Locker Rental', amount: '15.00', frequency: 'month' });
    const promotionId = await createPromotion(gid);
    await grantProduct(gid, promotionId, productId, 'periodical', { quantity: 3 });

    const res = await asMember(gid, clerk);
    expect(res.body.items[0]).toMatchObject({ purchasable: false });
    expect(res.body.items[0].promotions[0]).toMatchObject({
      duration_cycles: 3, regular_price_incl_tax: 15, final_price_incl_tax: 7.5,
    });
  });
});

describe('the Admin read of a member’s Products (#1118 §12, §13)', () => {
  const ADMIN_CLERK = `mep-admin-${Date.now()}`;

  function asAdmin(gid: string, memberId: number) {
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: ADMIN_CLERK } as any);
    return request.get(`/members/${memberId}/products`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);
  }

  it('reports the purchase and its frozen Promotion', async () => {
    const gid = await createTestGym('Products Admin Read Gym');
    await createTestMembership(gid, 'admin', ADMIN_CLERK);
    const clerk = `mep-admin-member-${uniq()}`;
    await createTestMembership(gid, 'member', clerk);
    const memberId = await createLinkedMember(gid, clerk);
    const productId = await createItem(gid, { name: 'Day Pass', amount: '100.00', frequency: 'once' });
    const promotionId = await createPromotion(gid);
    await grantProduct(gid, promotionId, productId);
    await buyWithPromotion(gid, clerk, productId, promotionId);

    const res = await asAdmin(gid, memberId);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({
      product_id: productId,
      product_name: 'Day Pass',
      status: 'pending_payment',
      amount: 50,
      regular_amount: 100,
      created_by: 'Catalogue Member',
    });
    expect(res.body.items[0].promotion).toMatchObject({
      promotion_name: 'Summer Promotion', benefit_action: 'percentage_discount',
    });
  });

  it('reports the charged price as both figures when no Promotion was applied', async () => {
    const gid = await createTestGym('Products Admin Plain Gym');
    await createTestMembership(gid, 'admin', `${ADMIN_CLERK}-plain`);
    const clerk = `mep-admin-plain-${uniq()}`;
    await createTestMembership(gid, 'member', clerk);
    const memberId = await createLinkedMember(gid, clerk);
    const productId = await createItem(gid, { name: 'Day Pass', amount: '100.00', frequency: 'once' });
    await buyAs(gid, clerk, productId);

    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: `${ADMIN_CLERK}-plain` } as any);
    const res = await request.get(`/members/${memberId}/products`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);
    expect(res.body.items[0]).toMatchObject({
      amount: 100, regular_amount: 100, promotion: null,
    });
  });

  it('resolves tax, payment status and the purchase’s own billing event (#1521)', async () => {
    const gid = await createTestGym('Products Admin Billing Gym');
    await createTestMembership(gid, 'admin', `${ADMIN_CLERK}-billing`);
    const clerk = `mep-admin-billing-${uniq()}`;
    await createTestMembership(gid, 'member', clerk);
    const memberId = await createLinkedMember(gid, clerk);
    const productId = await createItem(gid, { name: 'Day Pass', amount: '100.00', frequency: 'once' });
    await buyAs(gid, clerk, productId);

    const { rows: purchase } = await db.query<any>(
      `SELECT mp.payment_request_id, mp.tax_rate_percent, pr.billing_event_id, pr.status
         FROM ${TEST_PURCHASES} mp
         JOIN payment_requests pr ON pr.id = mp.payment_request_id
        WHERE mp.gym_id = ? AND mp.member_id = ?`,
      [gid, memberId],
    );
    expect(purchase[0].billing_event_id).not.toBeNull();

    // A newer, unrelated event of the same member must never be mistaken for
    // the event that paid for the product.
    await db.query(
      `INSERT INTO billing_events (gym_id, member_id, event_type, amount, source)
       VALUES (?, ?, 'product_purchase', 5.00, 'system')`,
      [gid, memberId],
    );

    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: `${ADMIN_CLERK}-billing` } as any);
    const res = await request.get(`/members/${memberId}/products`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);
    expect(res.status).toBe(200);
    expect(res.body.items[0]).toMatchObject({
      billing_event_id: Number(purchase[0].billing_event_id),
      payment_status: purchase[0].status,
      tax_rate_percent: purchase[0].tax_rate_percent == null ? null : Number(purchase[0].tax_rate_percent),
    });
  });

  it('reports no billing event and no payment status for a purchase without a request (#1521)', async () => {
    const gid = await createTestGym('Products Admin No Request Gym');
    await createTestMembership(gid, 'admin', `${ADMIN_CLERK}-norequest`);
    const clerk = `mep-admin-norequest-${uniq()}`;
    await createTestMembership(gid, 'member', clerk);
    const memberId = await createLinkedMember(gid, clerk);
    const productId = await createItem(gid, { name: 'Day Pass', amount: '100.00', frequency: 'once' });
    await buyAs(gid, clerk, productId);
    // #2126 stage 5a: a purchase reaches its payment through its snapshot's Billing Event junction,
    // so "no request" is a snapshot linked to no event (as a draft is).
    await db.query(
      `DELETE j FROM billing_event_oneoff_snapshots j
         JOIN product_oneoff_snapshots s ON s.id = j.product_oneoff_snapshot_id
        WHERE s.gym_id = ? AND s.member_id = ?`,
      [gid, memberId],
    );

    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: `${ADMIN_CLERK}-norequest` } as any);
    const res = await request.get(`/members/${memberId}/products`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);
    expect(res.body.items[0]).toMatchObject({ billing_event_id: null, payment_status: null });
  });

  it('opens one billing event by id and never one of another gym (#1521)', async () => {
    const gid = await createTestGym('Products Admin Event Gym');
    await createTestMembership(gid, 'admin', `${ADMIN_CLERK}-event`);
    const otherGym = await createTestGym('Products Admin Event Other Gym');
    const { insertId: otherMember } = await db.query(
      'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
      [otherGym, 'Other', `mep-event-${uniq()}@test.com`],
    );
    const { insertId: otherEvent } = await db.query(
      `INSERT INTO billing_events (gym_id, member_id, event_type, amount, source)
       VALUES (?, ?, 'product_purchase', 5.00, 'system')`,
      [otherGym, otherMember],
    );

    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: `${ADMIN_CLERK}-event` } as any);
    const res = await request.get(`/payments/billing-events?id=${otherEvent}`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(0);

    const { insertId: ownMember } = await db.query(
      'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
      [gid, 'Own', `mep-event-own-${uniq()}@test.com`],
    );
    const { insertId: ownEvent } = await db.query(
      `INSERT INTO billing_events (gym_id, member_id, event_type, amount, source)
       VALUES (?, ?, 'product_purchase', 5.00, 'system')`,
      [gid, ownMember],
    );
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: `${ADMIN_CLERK}-event` } as any);
    const own = await request.get(`/payments/billing-events?id=${ownEvent}`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);
    expect(own.body.items.map((i: any) => i.id)).toEqual([ownEvent]);
  });

  it('is scoped to the caller’s gym', async () => {
    const gid = await createTestGym('Products Admin Scope Gym');
    await createTestMembership(gid, 'admin', `${ADMIN_CLERK}-scope`);
    const otherGym = await createTestGym('Products Admin Other Gym');
    const { insertId: otherMember } = await db.query(
      'INSERT INTO members (gym_id, name, email) VALUES (?, ?, ?)',
      [otherGym, 'Other', `mep-other-${uniq()}@test.com`],
    );

    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: `${ADMIN_CLERK}-scope` } as any);
    const res = await request.get(`/members/${otherMember}/products`)
      .set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gid);
    expect(res.status).toBe(404);
  });
});
