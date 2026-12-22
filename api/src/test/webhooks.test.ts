import crypto from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../infra/db';
import { cleanupTestGyms, createTestGym, ensureTestProductSet, request, billingEventsOfAssignment, legacyAssignmentQuery } from './helpers';

const MONEI_WEBHOOK_SECRET = 'test-webhook-secret';

const BILLING_SECRET = 'test-webhooks-billing-secret';

beforeAll(() => {
  // POST /webhooks/payment needs a real provider configured to verify
  // signatures — getPaymentProvider() throws (mapped to a generic 400
  // elsewhere) without these.
  process.env.MONEI_API_KEY = 'test-api-key';
  process.env.MONEI_WEBHOOK_SECRET = MONEI_WEBHOOK_SECRET;
  // #789's race test drives the real `POST /billing/cleanup` between the page
  // load and the webhook, rather than asserting against a hand-written status.
  process.env.INTERNAL_JOBS_SECRET = BILLING_SECRET;
});

afterAll(async () => {
  delete process.env.MONEI_API_KEY;
  delete process.env.MONEI_WEBHOOK_SECRET;
  delete process.env.INTERNAL_JOBS_SECRET;
  await cleanupTestGyms();
  await db.end();
});

describe('GET /webhooks/payment', () => {
  it('returns 200 so Monei can preflight the URL when registering the webhook', async () => {
    const res = await request.get('/webhooks/payment');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });
});

describe('POST /webhooks/payment', () => {
  it('returns 400 when the Monei signature header is missing', async () => {
    const res = await request.post('/webhooks/payment').send({});
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'Invalid signature' });
  });
});

// ─── Local fixtures for the completion-flow regression tests ─────────────────

async function createMember(gymId: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO members (gym_id, name, email) VALUES (?, 'Webhook Test Member', ?)`,
    [gymId, `webhook-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@test.com`],
  );
  return insertId;
}

async function createMembershipPlan(gymId: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status)
     VALUES (?, ?, 'active', 'staff_only')`,
    [gymId, `Webhook-Plan-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`],
  );
  return insertId;
}

async function createUserMembership(gymId: string, memberId: number, planId: number): Promise<number> {
  const { insertId } = await legacyAssignmentQuery(
    `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, status, starts_at, base_price)
     VALUES (?, ?, ?, 'active', CURDATE(), '5.00')`,
    [gymId, memberId, planId],
  );
  // #1325 PR 3b: every money row belongs to a ProductSet, so an assignment
  // seeded by hand gets the Active version it would have been imported as.
  await ensureTestProductSet(gymId, memberId, insertId);
  return insertId;
}

async function getChargeTypeId(): Promise<number> {
  const { rows } = await db.query<{ id: number }>(
    `SELECT id FROM charge_types WHERE code = 'membership_fee'`,
  );
  return rows[0].id;
}

async function insertPendingPaymentRequest(
  gymId: string,
  userMembershipId: number,
  memberId: number,
  chargeTypeId: number,
  providerOrder: string,
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO payment_requests
       (gym_id, anchor_plan_snapshot_id, member_id, amount, currency, charge_type_id,
        status, provider, provider_order, page_token, page_token_expires, initiated_by, source)
     VALUES (?, ?, ?, '5.00', 'EUR', ?, 'pending', 'monei',
             ?, UUID(), DATE_ADD(NOW(), INTERVAL 10 MINUTE), 'test-user-id', 'admin')`,
    [gymId, userMembershipId, memberId, chargeTypeId, providerOrder],
  );
  return insertId;
}

/** #788: a card verification request — zero amount, no charge type. */
async function insertPendingCardUpdate(
  gymId: string,
  userMembershipId: number,
  memberId: number,
  providerOrder: string,
): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO payment_requests
       (gym_id, anchor_plan_snapshot_id, member_id, amount, currency, charge_type_id,
        status, provider, provider_order, page_token, page_token_expires, consent_given_at, source)
     VALUES (?, ?, ?, '0.00', 'EUR', NULL, 'pending', 'monei',
             ?, UUID(), DATE_ADD(NOW(), INTERVAL 10 MINUTE), UTC_TIMESTAMP(), 'card_update')`,
    [gymId, userMembershipId, memberId, providerOrder],
  );
  return insertId;
}

/**
 * `card` is what a real CIT `charge.succeeded` carries when the request asked
 * for `generatePaymentToken` — the token, the sequence id and the card display
 * fields the `payment_methods` upsert reads. Omitted by the cases that only
 * care about the request's own status.
 */
type MoneiCard = {
  paymentToken: string;
  sequenceId: string;
  last4: string;
  brand: string;
};

function buildMoneiEnvelope(orderId: string, status: string, chargeId: string, card?: MoneiCard) {
  return {
    id: `evt_${chargeId}`,
    type: `charge.${status.toLowerCase()}`,
    accountId: 'acc_test',
    livemode: false,
    objectId: chargeId,
    objectType: 'charge',
    createdAt: Math.floor(Date.now() / 1000),
    object: {
      id: chargeId,
      orderId,
      status,
      ...(card
        ? {
            paymentToken: card.paymentToken,
            sequenceId: card.sequenceId,
            paymentMethod: { card: { last4: card.last4, brand: card.brand } },
          }
        : {}),
    },
  };
}

/** The same envelope with the token pair a tokenising charge returns. */
function buildTokenisedEnvelope(
  orderId: string,
  status: string,
  chargeId: string,
  token: { paymentToken: string; sequenceId: string; last4: string; brand: string },
) {
  const envelope = buildMoneiEnvelope(orderId, status, chargeId) as any;
  envelope.object.paymentToken = token.paymentToken;
  envelope.object.sequenceId = token.sequenceId;
  envelope.object.paymentMethod = { card: { last4: token.last4, brand: token.brand } };
  return envelope;
}

function signedHeaders(body: string, secret: string, timestamp = String(Math.floor(Date.now() / 1000))) {
  const sig = crypto.createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');
  return { 'monei-signature': `t=${timestamp},v1=${sig}` };
}

async function postWebhook(payload: unknown) {
  const raw = JSON.stringify(payload);
  return request
    .post('/webhooks/payment')
    .set(signedHeaders(raw, MONEI_WEBHOOK_SECRET))
    .set('Content-Type', 'application/json')
    .send(raw);
}

describe('POST /webhooks/payment — completion flow', () => {
  let gymId: string;
  let userMembershipId: number;
  let memberId: number;
  let chargeTypeId: number;

  beforeAll(async () => {
    gymId = await createTestGym('Webhook Completion Gym');
    memberId = await createMember(gymId);
    const planId = await createMembershipPlan(gymId);
    userMembershipId = await createUserMembership(gymId, memberId, planId);
    chargeTypeId = await getChargeTypeId();
  });

  it('an intermediate status (e.g. AUTHORIZED) does not strand the row — a later completed webhook still completes it', async () => {
    const orderId = crypto.randomUUID();
    const chargeId = crypto.randomBytes(20).toString('hex');
    const prId = await insertPendingPaymentRequest(gymId, userMembershipId, memberId, chargeTypeId, orderId);

    // Regression: this used to fall into the catch-all branch and mark the
    // row 'expired', which then made the real completed webhook below get
    // skipped by the "already processed" guard.
    const intermediateRes = await postWebhook(buildMoneiEnvelope(orderId, 'AUTHORIZED', chargeId));
    expect(intermediateRes.status).toBe(200);

    const { rows: afterIntermediate } = await db.query<{ status: string }>(
      'SELECT status FROM payment_requests WHERE id = ?',
      [prId],
    );
    expect(afterIntermediate[0].status).toBe('pending');

    const completedRes = await postWebhook(buildMoneiEnvelope(orderId, 'SUCCEEDED', chargeId));
    expect(completedRes.status).toBe(200);

    const { rows: afterCompleted } = await db.query<{ status: string; completed_at: string | null }>(
      'SELECT status, completed_at FROM payment_requests WHERE id = ?',
      [prId],
    );
    expect(afterCompleted[0].status).toBe('completed');
    expect(afterCompleted[0].completed_at).not.toBeNull();

    const billingEvents = (await billingEventsOfAssignment(gymId, userMembershipId, 'id, event_type'))
      .filter((e) => e.event_type === 'payment_recorded');
    expect(billingEvents.length).toBe(1);
  });

  it('a terminal EXPIRED status marks the payment_request as expired directly', async () => {
    const orderId = crypto.randomUUID();
    const chargeId = crypto.randomBytes(20).toString('hex');
    const prId = await insertPendingPaymentRequest(gymId, userMembershipId, memberId, chargeTypeId, orderId);

    const res = await postWebhook(buildMoneiEnvelope(orderId, 'EXPIRED', chargeId));
    expect(res.status).toBe(200);

    const { rows } = await db.query<{ status: string }>(
      'SELECT status FROM payment_requests WHERE id = ?',
      [prId],
    );
    expect(rows[0].status).toBe('expired');
  });
});

// ─── #789: the completed path, asserted end to end ───────────────────────────
//
// Before this, `webhooks.test.ts` asserted only `payment_requests.status`,
// `completed_at` and the `payment_recorded` event. Everything else the completed
// branch writes — the stored card, the first `next_billing_date`, the
// `billing_event_id` back-link — was untested, which is how the cleanup race
// below stayed invisible: the row it stranded looked fine in the one column
// anybody checked.

/** A plan with a billing policy, so the webhook's cadence join has something to read. */
async function createPlanWithPolicy(gymId: string, interval = 1, unit = 'month'): Promise<number> {
  const planId = await createMembershipPlan(gymId);
  await db.query(
    `INSERT INTO billing_policies
       (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
     VALUES (?, ?, ?, ?)`,
    [gymId, planId, interval, unit],
  );
  return planId;
}

/** An assignment with a known `starts_at`, which is what the first due date is computed from. */
async function createMembershipStartingOn(
  gymId: string,
  memberId: number,
  planId: number,
  startsAt: string,
): Promise<number> {
  const { insertId } = await legacyAssignmentQuery(
    `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, status, starts_at, base_price)
     VALUES (?, ?, ?, 'active', ?, '5.00')`,
    [gymId, memberId, planId, startsAt],
  );
  await ensureTestProductSet(gymId, memberId, insertId);
  return insertId;
}

/** mysql2 hands a DATE/DATETIME back as a string or a Date depending on the connection. */
function dateOnly(v: Date | string | null): string | null {
  if (v == null) return null;
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

async function readRequest(id: number) {
  const { rows } = await db.query<{
    status: string;
    billing_event_id: number | null;
    page_token: string | null;
    completed_at: Date | null;
  }>(
    'SELECT status, billing_event_id, page_token, completed_at FROM payment_requests WHERE id = ?',
    [id],
  );
  return rows[0];
}

async function readStoredCard(gymId: string, memberId: number) {
  const { rows } = await db.query<{
    payment_token: string;
    sequence_id: string;
    card_last4: string | null;
    card_brand: string | null;
  }>(
    'SELECT payment_token, sequence_id, card_last4, card_brand FROM payment_methods WHERE gym_id = ? AND member_id = ?',
    [gymId, memberId],
  );
  return rows;
}

function randomCard(): MoneiCard {
  const suffix = crypto.randomBytes(6).toString('hex');
  return {
    paymentToken: `tok_${suffix}`,
    sequenceId: `seq_${suffix}`,
    last4: '4242',
    brand: 'visa',
  };
}

describe('POST /webhooks/payment — what a completed CIT charge writes', () => {
  let gymId: string;
  let chargeTypeId: number;

  beforeAll(async () => {
    gymId = await createTestGym('Webhook Completed Writes Gym');
    chargeTypeId = await getChargeTypeId();
  });

  /** A fresh member + plan + assignment per case, so one test's card cannot be another's. */
  async function fixture(startsAt = '2099-01-15', interval = 1, unit = 'month') {
    const memberId = await createMember(gymId);
    const planId = await createPlanWithPolicy(gymId, interval, unit);
    const userMembershipId = await createMembershipStartingOn(gymId, memberId, planId, startsAt);
    return { memberId, planId, userMembershipId };
  }

  it('upserts payment_methods with the token, sequence id, brand and last4 from the payload', async () => {
    const { memberId, userMembershipId } = await fixture();
    const orderId = crypto.randomUUID();
    const card = randomCard();
    await insertPendingPaymentRequest(gymId, userMembershipId, memberId, chargeTypeId, orderId);

    const res = await postWebhook(
      buildMoneiEnvelope(orderId, 'SUCCEEDED', crypto.randomBytes(20).toString('hex'), card),
    );
    expect(res.status).toBe(200);

    const stored = await readStoredCard(gymId, memberId);
    expect(stored).toHaveLength(1);
    expect(stored[0].payment_token).toBe(card.paymentToken);
    expect(stored[0].sequence_id).toBe(card.sequenceId);
    expect(stored[0].card_last4).toBe(card.last4);
    expect(stored[0].card_brand).toBe(card.brand);
  });

  it('back-links the payment_request to the billing_events row it wrote', async () => {
    const { memberId, userMembershipId } = await fixture();
    const orderId = crypto.randomUUID();
    const prId = await insertPendingPaymentRequest(gymId, userMembershipId, memberId, chargeTypeId, orderId);

    expect(
      (await postWebhook(buildMoneiEnvelope(orderId, 'SUCCEEDED', crypto.randomBytes(20).toString('hex'))))
        .status,
    ).toBe(200);

    const pr = await readRequest(prId);
    // The `insertId` defect #635 stage 3 fixed: reading it off `rows` left this
    // NULL and rolled the whole transaction back on every real completion.
    expect(pr.billing_event_id).not.toBeNull();
    const { rows: events } = await db.query<{ id: number; event_type: string; amount: string }>(
      'SELECT id, event_type, amount FROM billing_events WHERE id = ?',
      [pr.billing_event_id],
    );
    expect(events).toHaveLength(1);
    expect(events[0].event_type).toBe('payment_recorded');
    expect(Number(events[0].amount)).toBe(5);
  });

  it('stores no card when the provider returned no reusable token', async () => {
    const { memberId, userMembershipId } = await fixture();
    const orderId = crypto.randomUUID();
    const prId = await insertPendingPaymentRequest(gymId, userMembershipId, memberId, chargeTypeId, orderId);

    // No `card` on the envelope — a charge made without `generatePaymentToken`.
    expect(
      (await postWebhook(buildMoneiEnvelope(orderId, 'SUCCEEDED', crypto.randomBytes(20).toString('hex'))))
        .status,
    ).toBe(200);

    // The payment still lands; only the MIT-enabling half is absent.
    expect((await readRequest(prId)).status).toBe('completed');
    expect(await readStoredCard(gymId, memberId)).toHaveLength(0);
  });
});

describe('POST /webhooks/payment — cleanup must not lose a payment that was made (#789)', () => {
  let gymId: string;
  let chargeTypeId: number;

  beforeAll(async () => {
    gymId = await createTestGym('Webhook Cleanup Race Gym');
    chargeTypeId = await getChargeTypeId();
  });

  async function fixture() {
    const memberId = await createMember(gymId);
    const planId = await createMembershipPlan(gymId);
    await db.query(
      `INSERT INTO billing_policies
         (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
       VALUES (?, ?, 1, 'month')`,
      [gymId, planId],
    );
    const userMembershipId = await createMembershipStartingOn(gymId, memberId, planId, '2099-01-15');
    return { memberId, userMembershipId };
  }

  /** A request the payment page can actually load: real token, future TTL, provider_ref set. */
  async function insertLoadableRequest(
    userMembershipId: number,
    memberId: number,
    orderId: string,
  ): Promise<{ id: number; token: string }> {
    const token = crypto.randomUUID();
    const { insertId } = await db.query(
      `INSERT INTO payment_requests
         (gym_id, anchor_plan_snapshot_id, member_id, amount, currency, charge_type_id,
          status, provider, provider_order, provider_ref, page_token, page_token_expires,
          consent_given_at, source)
       VALUES (?, ?, ?, '5.00', 'EUR', ?, 'pending', 'monei', ?, ?, ?,
               DATE_ADD(UTC_TIMESTAMP(), INTERVAL 10 MINUTE), UTC_TIMESTAMP(), 'customer')`,
      [gymId, userMembershipId, memberId, chargeTypeId, orderId, `monei_${orderId}`, token],
    );
    return { id: insertId, token };
  }

  // The regression, end to end and with no hand-written statuses: the member
  // opens the checkout page (which consumes the token), the ten-minute TTL then
  // passes while they are in the Card Input and 3DS, cleanup runs, and the
  // provider's webhook arrives last. Every one of those is the real code path.
  it('a payment completed after the page was opened and cleanup ran is still recorded in full', async () => {
    const { memberId, userMembershipId } = await fixture();
    const orderId = crypto.randomUUID();
    const { id: prId, token } = await insertLoadableRequest(userMembershipId, memberId, orderId);

    const page = await request.get(`/payment-page/token/${token}`);
    expect(page.status).toBe(200);
    // Consuming the token is what marks the page as opened.
    expect((await readRequest(prId)).page_token).toBeNull();

    // The member is now in the Card Input; the token's ten minutes run out.
    await db.query(
      'UPDATE payment_requests SET page_token_expires = DATE_SUB(UTC_TIMESTAMP(), INTERVAL 5 MINUTE) WHERE id = ?',
      [prId],
    );

    const cleanup = await request.post('/billing/cleanup').set('x-internal-secret', BILLING_SECRET);
    expect(cleanup.status).toBe(200);
    // Before the fix this read 'expired', and every assertion below failed.
    expect((await readRequest(prId)).status).toBe('pending');

    const card = randomCard();
    expect(
      (await postWebhook(buildMoneiEnvelope(orderId, 'SUCCEEDED', crypto.randomBytes(20).toString('hex'), card)))
        .status,
    ).toBe(200);

    const pr = await readRequest(prId);
    expect(pr.status).toBe('completed');
    expect(pr.completed_at).not.toBeNull();
    expect(pr.billing_event_id).not.toBeNull();

    const stored = await readStoredCard(gymId, memberId);
    expect(stored).toHaveLength(1);
    expect(stored[0].payment_token).toBe(card.paymentToken);

  });

  // The second half of the fix, and the safety net for every other way a row can
  // reach a terminal status before the money's webhook does — Monei retrying
  // after a 5xx on our side, or the long abandonment window running out on a
  // member who paid at the very end of it.
  it('completes an already-expired request, because the provider is the source of truth about money', async () => {
    const { memberId, userMembershipId } = await fixture();
    const orderId = crypto.randomUUID();
    const { id: prId } = await insertLoadableRequest(userMembershipId, memberId, orderId);
    await db.query(`UPDATE payment_requests SET status = 'expired', page_token = NULL WHERE id = ?`, [prId]);

    const card = randomCard();
    expect(
      (await postWebhook(buildMoneiEnvelope(orderId, 'SUCCEEDED', crypto.randomBytes(20).toString('hex'), card)))
        .status,
    ).toBe(200);

    const pr = await readRequest(prId);
    expect(pr.status).toBe('completed');
    expect(pr.billing_event_id).not.toBeNull();
    expect((await readStoredCard(gymId, memberId))[0].payment_token).toBe(card.paymentToken);
  });

  it('does not revive an expired request on a failed webhook — only money reopens one', async () => {
    const { memberId, userMembershipId } = await fixture();
    const orderId = crypto.randomUUID();
    const { id: prId } = await insertLoadableRequest(userMembershipId, memberId, orderId);
    await db.query(`UPDATE payment_requests SET status = 'expired', page_token = NULL WHERE id = ?`, [prId]);

    expect(
      (await postWebhook(buildMoneiEnvelope(orderId, 'FAILED', crypto.randomBytes(20).toString('hex'))))
        .status,
    ).toBe(200);

    const pr = await readRequest(prId);
    expect(pr.status).toBe('expired');
    expect(pr.billing_event_id).toBeNull();
    expect(await readStoredCard(gymId, memberId)).toHaveLength(0);
  });

  it('stays idempotent: a retried completed webhook on a completed row writes nothing twice', async () => {
    const { memberId, userMembershipId } = await fixture();
    const orderId = crypto.randomUUID();
    const { id: prId } = await insertLoadableRequest(userMembershipId, memberId, orderId);
    const chargeId = crypto.randomBytes(20).toString('hex');
    const card = randomCard();

    expect((await postWebhook(buildMoneiEnvelope(orderId, 'SUCCEEDED', chargeId, card))).status).toBe(200);
    const firstEventId = (await readRequest(prId)).billing_event_id;

    // Monei retries the very same event.
    expect((await postWebhook(buildMoneiEnvelope(orderId, 'SUCCEEDED', chargeId, card))).status).toBe(200);

    expect((await readRequest(prId)).billing_event_id).toBe(firstEventId);
    const events = (await billingEventsOfAssignment(gymId, userMembershipId, 'id, event_type'))
      .filter((e) => e.event_type === 'payment_recorded');
    expect(events).toHaveLength(1);
  });
});

// #788: a card replacement is a zero-amount verification. It hands the webhook a
// new token and nothing else — no money arrived, so nothing may be recorded as
// if it had.
describe('POST /webhooks/payment — card update (#788)', () => {
  let gymId: string;
  let memberId: number;
  let userMembershipId: number;

  beforeAll(async () => {
    gymId = await createTestGym('Webhook Card Update Gym');
    memberId = await createMember(gymId);
    const planId = await createMembershipPlan(gymId);
    userMembershipId = await createUserMembership(gymId, memberId, planId);
  });

  async function storedCard() {
    const { rows } = await db.query<{
      payment_token: string; sequence_id: string; card_last4: string | null;
      card_brand: string | null; updated_at: Date | null;
    }>(
      'SELECT payment_token, sequence_id, card_last4, card_brand, updated_at FROM payment_methods WHERE gym_id = ? AND member_id = ?',
      [gymId, memberId],
    );
    return rows[0] ?? null;
  }

  it('stores the new token and records no payment at all', async () => {
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id, card_last4, card_brand)
       VALUES (?, ?, 'monei', 'tok_old', 'seq_old', '1111', 'visa')`,
      [gymId, memberId],
    );

    const orderId = crypto.randomUUID();
    const chargeId = crypto.randomBytes(20).toString('hex');
    const prId = await insertPendingCardUpdate(gymId, userMembershipId, memberId, orderId);

    const res = await postWebhook(buildTokenisedEnvelope(orderId, 'SUCCEEDED', chargeId, {
      paymentToken: 'tok_new', sequenceId: 'seq_new', last4: '4242', brand: 'mastercard',
    }));
    expect(res.status).toBe(200);

    const card = await storedCard();
    expect(card).toMatchObject({
      payment_token: 'tok_new', sequence_id: 'seq_new', card_last4: '4242', card_brand: 'mastercard',
    });
    // Migration 195: the upsert dates the card on file, so "stored since" does
    // not keep reporting the first payment's timestamp.
    expect(card!.updated_at).not.toBeNull();

    const { rows: request_row } = await db.query<{ status: string; completed_at: Date | null }>(
      'SELECT status, completed_at FROM payment_requests WHERE id = ?',
      [prId],
    );
    expect(request_row[0].status).toBe('completed');
    expect(request_row[0].completed_at).not.toBeNull();

    // No Billing Event of any kind: the ledger records money, and none moved.
    const events = await billingEventsOfAssignment(gymId, userMembershipId, 'id, event_type');
    expect(events).toEqual([]);
  });
  it('a rejected verification leaves the previous card in place', async () => {
    const ownMemberId = await createMember(gymId);
    const ownPlanId = await createMembershipPlan(gymId);
    const ownMembershipId = await createUserMembership(gymId, ownMemberId, ownPlanId);
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id, card_last4, card_brand)
       VALUES (?, ?, 'monei', 'tok_keep', 'seq_keep', '9999', 'visa')`,
      [gymId, ownMemberId],
    );

    const orderId = crypto.randomUUID();
    const chargeId = crypto.randomBytes(20).toString('hex');
    const prId = await insertPendingCardUpdate(gymId, ownMembershipId, ownMemberId, orderId);

    expect((await postWebhook(buildMoneiEnvelope(orderId, 'FAILED', chargeId))).status).toBe(200);

    const { rows } = await db.query<{ payment_token: string; card_last4: string | null }>(
      'SELECT payment_token, card_last4 FROM payment_methods WHERE gym_id = ? AND member_id = ?',
      [gymId, ownMemberId],
    );
    expect(rows[0]).toMatchObject({ payment_token: 'tok_keep', card_last4: '9999' });

    const { rows: request_row } = await db.query<{ status: string }>(
      'SELECT status FROM payment_requests WHERE id = ?',
      [prId],
    );
    expect(request_row[0].status).toBe('failed');
  });

  it('a verification that completes without a token keeps the card that is there', async () => {
    const ownMemberId = await createMember(gymId);
    const ownPlanId = await createMembershipPlan(gymId);
    const ownMembershipId = await createUserMembership(gymId, ownMemberId, ownPlanId);
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id, card_last4, card_brand)
       VALUES (?, ?, 'monei', 'tok_still_here', 'seq_still_here', '4444', 'visa')`,
      [gymId, ownMemberId],
    );

    const orderId = crypto.randomUUID();
    const chargeId = crypto.randomBytes(20).toString('hex');
    const prId = await insertPendingCardUpdate(gymId, ownMembershipId, ownMemberId, orderId);

    expect((await postWebhook(buildMoneiEnvelope(orderId, 'SUCCEEDED', chargeId))).status).toBe(200);

    const { rows } = await db.query<{ payment_token: string }>(
      'SELECT payment_token FROM payment_methods WHERE gym_id = ? AND member_id = ?',
      [gymId, ownMemberId],
    );
    expect(rows[0].payment_token).toBe('tok_still_here');

    const { rows: request_row } = await db.query<{ status: string }>(
      'SELECT status FROM payment_requests WHERE id = ?',
      [prId],
    );
    expect(request_row[0].status).toBe('completed');
  });
});

// ─── A paid event closes its other attempts ──────────────────────────────────
//
// Each Pay now raises a new attempt on the same initial Billing Event. On dev,
// after one of them was paid the abandoned ones stayed `pending`, so My
// Products kept offering a Pay now for a cycle that was already settled.
describe('POST /webhooks/payment — a completed attempt closes the event’s other pending attempts', () => {
  let gymId: string;
  let memberId: number;
  let userMembershipId: number;
  let chargeTypeId: number;
  let setId: number;

  beforeAll(async () => {
    gymId = await createTestGym('Webhook Sibling Attempts Gym');
    memberId = await createMember(gymId);
    const planId = await createMembershipPlan(gymId);
    userMembershipId = await createUserMembership(gymId, memberId, planId);
    chargeTypeId = await getChargeTypeId();
    setId = Number(await ensureTestProductSet(gymId, memberId, userMembershipId));
  });

  async function insertEvent(): Promise<number> {
    const { insertId } = await db.query(
      `INSERT INTO billing_events (gym_id, product_set_id, member_id, event_type, amount, charge_type_id, source)
       VALUES (?, ?, ?, 'payment_recorded', '5.00', ?, 'provider')`,
      [gymId, setId, memberId, chargeTypeId],
    );
    return insertId;
  }

  async function attemptOn(eventId: number): Promise<{ id: number; orderId: string }> {
    const orderId = crypto.randomUUID();
    const id = await insertPendingPaymentRequest(gymId, userMembershipId, memberId, chargeTypeId, orderId);
    await db.query('UPDATE payment_requests SET billing_event_id = ? WHERE id = ?', [eventId, id]);
    return { id, orderId };
  }

  it('expires the abandoned attempts on the paid event and leaves other events alone', async () => {
    const eventId = await insertEvent();
    const first = await attemptOn(eventId);
    const second = await attemptOn(eventId);
    const paid = await attemptOn(eventId);
    const otherEvent = await insertEvent();
    const unrelated = await attemptOn(otherEvent);

    const res = await postWebhook(buildMoneiEnvelope(paid.orderId, 'SUCCEEDED', crypto.randomBytes(20).toString('hex')));
    expect(res.status).toBe(200);

    expect((await readRequest(paid.id)).status).toBe('completed');
    for (const sibling of [first, second]) {
      const row = await readRequest(sibling.id);
      expect(row.status).toBe('expired');
      expect(row.page_token).toBeNull();
    }
    expect((await readRequest(unrelated.id)).status).toBe('pending');
  });

  it('still records a closed attempt that the provider later reports as paid (#789)', async () => {
    const eventId = await insertEvent();
    const abandoned = await attemptOn(eventId);
    const paid = await attemptOn(eventId);

    await postWebhook(buildMoneiEnvelope(paid.orderId, 'SUCCEEDED', crypto.randomBytes(20).toString('hex')));
    expect((await readRequest(abandoned.id)).status).toBe('expired');

    // Money that moved is never refused: the closed attempt is reopened.
    await postWebhook(buildMoneiEnvelope(abandoned.orderId, 'SUCCEEDED', crypto.randomBytes(20).toString('hex')));
    expect((await readRequest(abandoned.id)).status).toBe('completed');
  });
});

// #4694 — the provider's code and message are kept on every definitive outcome.
describe('POST /webhooks/payment — response code and message (#4694)', () => {
  let gymId: string;
  let memberId: number;
  let userMembershipId: number;
  let chargeTypeId: number;

  beforeAll(async () => {
    gymId = await createTestGym('Webhook Response Gym');
    memberId = await createMember(gymId);
    userMembershipId = await createUserMembership(gymId, memberId, await createMembershipPlan(gymId));
    chargeTypeId = await getChargeTypeId();
  });

  async function settle(kind: 'payment' | 'card_update', status: string, extra: Record<string, string>, diagnosis?: string) {
    const orderId = crypto.randomUUID();
    const id = kind === 'payment'
      ? await insertPendingPaymentRequest(gymId, userMembershipId, memberId, chargeTypeId, orderId)
      : await insertPendingCardUpdate(gymId, userMembershipId, memberId, orderId);
    if (diagnosis) await db.query('UPDATE payment_requests SET failure_code = ?, failure_message = ? WHERE id = ?', [diagnosis, 'timeout', id]);
    const envelope = buildMoneiEnvelope(orderId, status, crypto.randomBytes(20).toString('hex')) as any;
    Object.assign(envelope.object, extra);
    expect((await postWebhook(envelope)).status).toBe(200);
    const { rows } = await db.query<any>(
      'SELECT status, failure_code AS code, failure_message AS message FROM payment_requests WHERE id = ?', [id]);
    return rows[0];
  }

  const rejected = { statusCode: 'E202', statusMessage: 'Transacción rechazada por el banco emisor' };
  const approved = { statusCode: 'E000', statusMessage: 'Transaction approved' };

  it.each(['payment', 'card_update'] as const)('keeps them on a rejected and on a successful %s', async (kind) => {
    expect(await settle(kind, 'FAILED', rejected)).toEqual({ status: 'failed', code: rejected.statusCode, message: rejected.statusMessage });
    expect(await settle(kind, 'SUCCEEDED', approved)).toEqual({ status: 'completed', code: approved.statusCode, message: approved.statusMessage });
  });

  it('keeps them on a card verification MONEI approves as AUTHORIZED', async () => {
    expect(await settle('card_update', 'AUTHORIZED', approved)).toEqual({ status: 'completed', code: 'E000', message: 'Transaction approved' });
  });

  it('stores each value alone, and nothing when the provider sent neither', async () => {
    expect(await settle('payment', 'FAILED', { statusCode: 'E202' })).toEqual({ status: 'failed', code: 'E202', message: null });
    expect(await settle('payment', 'FAILED', { statusMessage: 'Declined' })).toEqual({ status: 'failed', code: null, message: 'Declined' });
    expect(await settle('payment', 'SUCCEEDED', {})).toEqual({ status: 'completed', code: null, message: null });
  });

  it('writes nothing for an outcome still in flight', async () => {
    expect(await settle('payment', 'PENDING_PROCESSING', approved)).toEqual({ status: 'pending', code: null, message: null });
  });

  it('replaces the diagnosis of an earlier call that never got an answer', async () => {
    expect(await settle('payment', 'SUCCEEDED', { statusCode: 'E000' }, 'provider_unreachable')).toEqual({ status: 'completed', code: 'E000', message: null });
  });

  it('settles whatever the length of the message', async () => {
    const row = await settle('payment', 'FAILED', { statusCode: 'E'.repeat(80), statusMessage: 'm'.repeat(700) });
    expect(row).toEqual({ status: 'failed', code: 'E'.repeat(64), message: 'm'.repeat(500) });
  });
});
