// #4124 — a member pays a pending payment with their saved payment method instead of the hosted
// checkout. Integration against the real stack; only the calls that would reach the provider are
// stubbed: creating the hosted payment, confirming it with a token and reading it back.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyToken } from '@clerk/backend';

/** What the stubbed provider says about a payment once it is confirmed with a token. */
let confirmAnswer: { status: string; redirectUrl?: string } | 'throw' = { status: 'SUCCEEDED' };
const confirmCalls: Array<{ providerRef: string; paymentToken: string }> = [];
/** provider payment id -> its status as the provider would report it on a read-back. */
const providerState = new Map<string, string>();
let checkoutCalls = 0;

vi.mock('../payments', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../payments')>();
  return {
    ...mod,
    getPaymentProvider: () => ({
      createPaymentRequest: async (p: { orderId: string }) => {
        checkoutCalls += 1;
        providerState.set(`monei-${p.orderId}`, 'PENDING');
        return { providerOrderId: `monei-${p.orderId}`, checkoutUrl: 'https://pay.test/x' };
      },
      confirmWithSavedMethod: async (p: { providerRef: string; paymentToken: string }) => {
        confirmCalls.push(p);
        if (confirmAnswer === 'throw') throw new Error(`Monei API error 400: token ${p.paymentToken} refused`);
        providerState.set(p.providerRef, confirmAnswer.status);
        return {
          providerStatus: confirmAnswer.status, redirectUrl: confirmAnswer.redirectUrl ?? null,
          errorCode: null, errorMessage: null,
        };
      },
      getPaymentStatus: async (providerRef: string) => {
        const providerStatus = providerState.get(providerRef) ?? 'PENDING';
        return {
          orderId: providerRef.replace(/^monei-/, ''), providerRef, providerStatus,
          status: providerStatus === 'SUCCEEDED' ? 'completed' : providerStatus === 'FAILED' ? 'failed' : 'pending',
          paymentToken: null, sequenceId: null, cardLast4: null, cardBrand: null,
        };
      },
      executeRecurring: vi.fn(),
    }),
  };
});

import { db } from '../infra/db';
import {
  TEST_AUTH_HEADER, cleanupTestGyms, createTestGym, createTestMembership, request,
  ensureTestProductSet, legacyAssignmentQuery, legacyChildQuery,
} from './helpers';
import { TEST_PURCHASES } from './productSnapshotReads';
import { encryptStoredCardOf, makeStoredCardUnreadable, withPaymentTokensKey } from './paymentTokenFixture';

const TOKEN = 'tok_secret_4124';
const SEQUENCE = 'seq_secret_4124';

let gymId: string;
let seq = 0;
const uniq = () => `${Date.now()}-${(seq += 1)}-${Math.random().toString(36).slice(2, 6)}`;

const staff = (method: 'post' | 'get', path: string) =>
  (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);

function asMember(clerk: string, method: 'post' | 'get', path: string) {
  vi.mocked(verifyToken).mockResolvedValueOnce({ sub: clerk } as any);
  return (request as any)[method](path).set('Authorization', TEST_AUTH_HEADER).set('x-gym-id', gymId);
}

async function member(opts: { card?: boolean } = {}): Promise<{ id: number; clerk: string }> {
  const clerk = `smp-${uniq()}`;
  await createTestMembership(gymId, 'member', clerk);
  const { insertId } = await db.query('INSERT INTO members (gym_id, name, email, clerk_user_id) VALUES (?, ?, ?, ?)',
    [gymId, 'Saved Card Member', `smp-${uniq()}@test.com`, clerk]);
  if (opts.card !== false) {
    await db.query(
      `INSERT INTO payment_methods (gym_id, member_id, provider, payment_token, sequence_id, card_last4, card_brand)
       VALUES (?, ?, 'monei', ?, ?, '4242', 'visa')`, [gymId, insertId, TOKEN, SEQUENCE]);
  }
  return { id: Number(insertId), clerk };
}

async function product(amount: string): Promise<number> {
  const { insertId } = await db.query(
    `INSERT INTO products (gym_id, name, type, billing_frequency, status, enrollment_status, currency, amount, tax_behavior)
     VALUES (?, ?, 'fee', 'once', 'active', 'public', 'EUR', ?, 'inclusive')`,
    [gymId, `SMP-${uniq()}`, amount]);
  return insertId;
}

/** A purchase staff handed off to the Members App (#4121): pending, with no financial record yet. */
async function handedOffPurchase(memberId: number, amounts: string[]): Promise<{ cartId: number; lineIds: number[] }> {
  const lineIds: number[] = [];
  for (const amount of amounts) {
    const res = await staff('post', `/members/${memberId}/product-purchases`).send({ product_id: await product(amount), draft: true });
    expect(res.status).toBe(201);
    lineIds.push(Number(res.body.purchaseId));
  }
  const res = await staff('post', `/members/${memberId}/product-purchases/checkout`).send({ method: 'members_app' });
  expect(res.status).toBe(201);
  const { rows } = await db.query<any>(
    'SELECT id FROM purchases WHERE gym_id = ? AND owner_member_id = ? ORDER BY id DESC LIMIT 1', [gymId, memberId]);
  return { cartId: Number(rows[0].id), lineIds };
}

const lineStatus = async (id: number) =>
  (await db.query<any>(`SELECT status FROM ${TEST_PURCHASES} AS legacy WHERE id = ?`, [id])).rows[0]?.status ?? null;
const requestsOf = async (memberId: number) =>
  (await db.query<any>(
    `SELECT id, status, amount, page_token, billing_event_id, provider_ref, provider_status, consent_given_at,
            failure_code, failure_message
       FROM payment_requests WHERE gym_id = ? AND member_id = ? ORDER BY id`, [gymId, memberId])).rows;
const eventsOf = async (memberId: number) =>
  (await db.query<any>(
    'SELECT id, amount, status, attempt_count FROM billing_events WHERE gym_id = ? AND member_id = ? ORDER BY id',
    [gymId, memberId])).rows;

beforeAll(async () => {
  gymId = await createTestGym('Saved Method Gym');
  await createTestMembership(gymId, 'admin');
});
beforeEach(() => {
  confirmAnswer = { status: 'SUCCEEDED' };
  confirmCalls.length = 0;
});
afterAll(async () => {
  await cleanupTestGyms();
  await db.end();
});

describe('GET /me/payment-method reports whether the saved method can pay (#4124)', () => {
  it('is usable with a stored token, and never returns the token or sequence id', async () => {
    const m = await member();
    const res = await asMember(m.clerk, 'get', '/me/payment-method');
    expect(res.status).toBe(200);
    expect(res.body.usable_for_payment).toBe(true);
    expect(res.body.payment_method).toMatchObject({ card_brand: 'visa', card_last4: '4242' });
    expect(JSON.stringify(res.body)).not.toContain(TOKEN);
    expect(JSON.stringify(res.body)).not.toContain(SEQUENCE);
  });

  it('is not usable without a stored method', async () => {
    const m = await member({ card: false });
    const res = await asMember(m.clerk, 'get', '/me/payment-method');
    expect(res.body.usable_for_payment).toBe(false);
    expect(res.body.payment_method).toBeNull();
  });

  it('is not usable for a member whose family owner pays', async () => {
    const owner = await member();
    const child = await member();
    const { insertId: familyId } = await db.query('INSERT INTO families (gym_id, name) VALUES (?, ?)', [gymId, `Fam-${uniq()}`]);
    await db.query('DELETE FROM family_members WHERE gym_id = ? AND member_id IN (?, ?)', [gymId, owner.id, child.id]);
    await db.query('INSERT INTO family_members (gym_id, family_id, member_id, is_owner) VALUES (?, ?, ?, 1), (?, ?, ?, 0)',
      [gymId, familyId, owner.id, gymId, familyId, child.id]);
    const res = await asMember(child.clerk, 'get', '/me/payment-method');
    expect(res.body.usable_for_payment).toBe(false);
  });
});

describe("Pay with the saved method on a purchase awaiting payment (#4124)", () => {
  it('charges the saved token once, at the purchase amount, and completes the purchase', async () => {
    const m = await member();
    const { cartId, lineIds } = await handedOffPurchase(m.id, ['12.00', '8.00']);
    const before = checkoutCalls;
    const res = await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`).send({ payment_choice: 'saved' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ outcome: 'paid' });
    expect(JSON.stringify(res.body)).not.toContain(TOKEN);

    const events = await eventsOf(m.id);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ amount: '20.00', status: 'paid', attempt_count: 1 });
    const reqs = await requestsOf(m.id);
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({ status: 'completed', amount: '20.00', page_token: null, provider_status: 'SUCCEEDED' });
    expect(reqs[0].consent_given_at).not.toBeNull();
    // One provider payment, confirmed once with the stored token.
    expect(checkoutCalls).toBe(before + 1);
    expect(confirmCalls).toEqual([{ providerRef: reqs[0].provider_ref, paymentToken: TOKEN }]);
    for (const id of lineIds) expect(await lineStatus(id)).toBe('active');
  });

  it("works from My Products' own Pay route too", async () => {
    const m = await member();
    const { lineIds } = await handedOffPurchase(m.id, ['7.00']);
    const res = await asMember(m.clerk, 'post', `/me/purchases/${lineIds[0]}/pay`).send({ payment_choice: 'saved' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ outcome: 'paid' });
    expect(await lineStatus(lineIds[0])).toBe('active');
  });

  it('hands back the challenge when authentication is required, and settles nothing yet', async () => {
    const m = await member();
    const { cartId, lineIds } = await handedOffPurchase(m.id, ['30.00']);
    confirmAnswer = { status: 'PENDING', redirectUrl: 'https://secure.monei.test/challenge/abc' };
    const res = await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`).send({ payment_choice: 'saved' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ outcome: 'authentication_required', redirectUrl: 'https://secure.monei.test/challenge/abc' });
    const reqs = await requestsOf(m.id);
    expect(reqs).toHaveLength(1);
    expect(reqs[0]).toMatchObject({ status: 'pending', page_token: null });
    expect(await lineStatus(lineIds[0])).toBe('pending_payment');
  });

  it('a rejected saved card fails the attempt, keeps the purchase payable, and hosted checkout then pays the same event', async () => {
    const m = await member();
    const { cartId, lineIds } = await handedOffPurchase(m.id, ['15.00']);
    confirmAnswer = { status: 'FAILED' };
    const res = await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`).send({ payment_choice: 'saved' });
    expect(res.body).toEqual({ outcome: 'failed' });
    expect((await requestsOf(m.id))[0]).toMatchObject({ status: 'failed' });
    expect(await lineStatus(lineIds[0])).toBe('pending_payment');

    const hosted = await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`);
    expect(hosted.status).toBe(200);
    expect(hosted.body.checkoutUrl).toContain('token=');
    const events = await eventsOf(m.id);
    expect(events).toHaveLength(1);
    expect(events[0].attempt_count).toBe(2);
    const reqs = await requestsOf(m.id);
    expect(reqs.map((r: any) => r.status)).toEqual(['failed', 'pending']);
    expect(reqs[1].billing_event_id).toBe(events[0].id);
  });

  it('a provider error leaves the same attempt payable through hosted checkout, with no secret recorded', async () => {
    const m = await member();
    const { cartId } = await handedOffPurchase(m.id, ['11.00']);
    confirmAnswer = 'throw';
    const res = await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`).send({ payment_choice: 'saved' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ outcome: 'error' });
    let reqs = await requestsOf(m.id);
    expect(reqs).toHaveLength(1);
    expect(reqs[0].status).toBe('pending');
    expect(`${reqs[0].failure_code} ${reqs[0].failure_message}`).not.toContain(TOKEN);

    const hosted = await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`);
    expect(hosted.body.checkoutUrl).toContain('token=');
    reqs = await requestsOf(m.id);
    expect(reqs).toHaveLength(1);
    expect(await eventsOf(m.id)).toHaveLength(1);
  });

  it('a second Pay after the payment succeeded charges nothing more', async () => {
    const m = await member();
    const { cartId } = await handedOffPurchase(m.id, ['9.00']);
    await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`).send({ payment_choice: 'saved' });
    const again = await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`).send({ payment_choice: 'saved' });
    expect(again.status).toBe(404);
    expect(confirmCalls).toHaveLength(1);
    expect(await eventsOf(m.id)).toHaveLength(1);
    expect(await requestsOf(m.id)).toHaveLength(1);
  });

  it('two Pays at the same time leave one event, one attempt and one collected payment', async () => {
    const m = await member();
    const { cartId } = await handedOffPurchase(m.id, ['14.00']);
    const [a, b] = await Promise.all([
      asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`).send({ payment_choice: 'saved' }),
      asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`).send({ payment_choice: 'saved' }),
    ]);
    expect([a.status, b.status].every((s) => s === 200 || s === 404 || s === 409)).toBe(true);
    const events = await eventsOf(m.id);
    expect(events).toHaveLength(1);
    expect(events[0].status).toBe('paid');
    const reqs = await requestsOf(m.id);
    expect(reqs).toHaveLength(1);
    expect(reqs[0].status).toBe('completed');
    // Every confirmation named the one provider payment of that attempt.
    expect(new Set(confirmCalls.map((c) => c.providerRef))).toEqual(new Set([reqs[0].provider_ref]));
  });

  it('refuses the saved choice before anything is written when no method is stored', async () => {
    const m = await member({ card: false });
    const { cartId } = await handedOffPurchase(m.id, ['6.00']);
    const res = await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`).send({ payment_choice: 'saved' });
    expect(res.status).toBe(409);
    expect(res.body.error).toBe('saved_method_unavailable');
    expect(await eventsOf(m.id)).toHaveLength(0);
    expect(await requestsOf(m.id)).toHaveLength(0);
    expect(confirmCalls).toHaveLength(0);
  });

  it('refuses an unknown payment_choice', async () => {
    const m = await member();
    const { cartId } = await handedOffPurchase(m.id, ['6.00']);
    const res = await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`).send({ payment_choice: 'crypto' });
    expect(res.status).toBe(400);
    expect(await eventsOf(m.id)).toHaveLength(0);
  });

  it("without a choice, or with 'hosted', Pay opens the hosted checkout as before", async () => {
    const m = await member();
    const { cartId } = await handedOffPurchase(m.id, ['6.00']);
    const res = await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`).send({ payment_choice: 'hosted' });
    expect(res.status).toBe(200);
    expect(res.body.checkoutUrl).toContain('token=');
    expect(confirmCalls).toHaveLength(0);
    expect((await requestsOf(m.id))[0]).toMatchObject({ status: 'pending' });
  });

  it("cannot pay another member's purchase with one's own card", async () => {
    const owner = await member();
    const other = await member();
    const { cartId } = await handedOffPurchase(owner.id, ['6.00']);
    const res = await asMember(other.clerk, 'post', `/me/purchase-history/${cartId}/pay`).send({ payment_choice: 'saved' });
    expect(res.status).toBe(404);
    expect(confirmCalls).toHaveLength(0);
    expect(await eventsOf(owner.id)).toHaveLength(0);
  });
});

describe('Pay with the saved method on a Billing Event staff sent to the Members App (#4124)', () => {
  async function memberWithSentEvent() {
    const m = await member();
    const { insertId: planId } = await db.query(
      `INSERT INTO membership_plans (gym_id, name, lifecycle_status, enrollment_status) VALUES (?, ?, 'active', 'staff_only')`,
      [gymId, `SMP-${uniq()}`]);
    await db.query(
      `INSERT INTO billing_policies (gym_id, membership_plan_id, recurring_billing_interval, recurring_billing_unit)
       VALUES (?, ?, 1, 'month')`, [gymId, planId]);
    const { insertId: membershipId } = await legacyAssignmentQuery(
      `INSERT INTO user_memberships (gym_id, member_id, membership_plan_id, status, starts_at, base_price)
       VALUES (?, ?, ?, 'active', '2000-01-01', '40.00')`, [gymId, m.id, planId]);
    await legacyChildQuery(
      `INSERT INTO user_membership_members (gym_id, user_membership_id, member_id, is_owner) VALUES (?, ?, ?, 1)`,
      [gymId, membershipId, m.id]);
    const setId = await ensureTestProductSet(gymId, m.id, membershipId);
    const { rows: ct } = await db.query<{ id: number }>("SELECT id FROM charge_types WHERE code = 'membership_fee' LIMIT 1");
    const { insertId: eventId } = await db.query(
      `INSERT INTO billing_events
         (gym_id, product_set_id, member_id, event_type, amount, charge_type_id, source, billing_date)
       VALUES (?, ?, ?, 'charge_created', '40.00', ?, 'system', CURRENT_DATE())`,
      [gymId, setId, m.id, ct[0].id]);
    const sent = await staff('post', `/payments/billing-events/${eventId}/pay-now`).send({ method: 'members_app' });
    expect(sent.status).toBe(201);
    return { ...m, eventId: Number(eventId) };
  }

  it('pays the event with the saved token on the attempt staff raised', async () => {
    const f = await memberWithSentEvent();
    const res = await asMember(f.clerk, 'post', `/me/event-payments/${f.eventId}/pay`).send({ payment_choice: 'saved' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ outcome: 'paid' });
    const { rows } = await db.query<any>(
      'SELECT status, provider_ref FROM payment_requests WHERE billing_event_id = ? ORDER BY id', [f.eventId]);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe('completed');
    expect(confirmCalls).toEqual([{ providerRef: rows[0].provider_ref, paymentToken: TOKEN }]);
    const { rows: ev } = await db.query<any>('SELECT status FROM billing_events WHERE id = ?', [f.eventId]);
    expect(ev[0].status).toBe('paid');
  });
});

describe('an encrypted saved method (#4688)', () => {
  withPaymentTokensKey();

  it('is offered and confirms the payment with the original token', async () => {
    const m = await member();
    await encryptStoredCardOf(m.id);
    expect((await asMember(m.clerk, 'get', '/me/payment-method')).body.usable_for_payment).toBe(true);
    const { cartId } = await handedOffPurchase(m.id, ['18.00']);
    const res = await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`).send({ payment_choice: 'saved' });
    expect(res.body).toEqual({ outcome: 'paid' });
    expect(confirmCalls.map((c) => c.paymentToken)).toEqual([TOKEN]);
  });

  it('charges and writes nothing when it cannot be decrypted, and hosted checkout still pays', async () => {
    const m = await member();
    await makeStoredCardUnreadable(m.id);
    const { cartId } = await handedOffPurchase(m.id, ['19.00']);
    const res = await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`).send({ payment_choice: 'saved' });
    expect(res.status).toBe(503);
    expect(res.body.error).toBe('payment_token_unreadable');
    expect(confirmCalls).toEqual([]);
    expect(await requestsOf(m.id)).toEqual([]);
    const hosted = await asMember(m.clerk, 'post', `/me/purchase-history/${cartId}/pay`);
    expect(hosted.body.checkoutUrl).toContain('token=');
  });
});
