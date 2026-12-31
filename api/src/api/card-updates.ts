import { RUNNING_ASSIGNMENT_STATUSES_SQL } from '../domain/assignmentStatus';
import crypto from 'crypto';
import { recordPaymentAttempt } from './payment-attempt';
import { methodForNewEvent } from './billing-event-method-default';
import { payerCheckoutUrl } from './checkout-url';
import { db, type Tx } from '../infra/db';
import { getPaymentProvider } from '../payments';
import { eventPayerSql, payerForNewEvent, payerMemberSql } from './payer-resolution';
import { ANCHOR_PLAN_SNAPSHOT_VALUE_SQL, isCurrentAssignmentSnapshotSql, OWNED_ASSIGNMENT_ROWS_SQL, productSetCarriesNoAssignmentSql } from '../domain/planAssignments';
import {
  CARD_UPDATE_SOURCE,
  cardRemovalBlock,
  describeStoredCard,
  withPurposeParam,
  type RemovalBlockReason,
  type StoredCard,
  type StoredCardRow,
} from '../domain/storedCards';
import { recordBillingEventCreatedAudit } from './billing-event-audit';
import { onScheduleSql } from '../domain/billingEventPersistedStatus';

/**
 * #788: creating a card replacement and reading back the card on file. Shared by
 * the member's own routes (`/me/payment-method`) and the staff router
 * (`/payment-methods`), so "replace this member's card" has one implementation
 * and the two surfaces cannot drift — the staff action is the same request the
 * member would raise, handed over as a link.
 */

export interface CardUpdateRequest {
  id: number;
  checkoutUrl: string;
}

export interface CreateCardUpdateInput {
  gymId: string;
  memberId: number;
  /** #1480: the caller's language, only when the caller is the member paying. */
  requestLocale?: string | null;
  memberEmail: string;
  /**
   * The assignment the row hangs off (`payment_requests.anchor_plan_snapshot_id`,
   * #2125 N3a): the hosted page joins it for the gym and plan it renders, so a
   * card update names one even though the card belongs to the member rather than
   * to any one assignment — `resolveCardUpdateMembership()` picks it. `null` for
   * a member who holds no plan: the request is then written with no anchor (the
   * column is nullable and the hosted page LEFT JOINs it), so a member can
   * register with the payment gateway before choosing a plan.
   */
  userMembershipId: number | null;
  /** #1182: plain-text actor snapshot (`resolveRequestActor()`) of whoever raised it — staff or the member. */
  actor: string | null;
  /**
   * Stamped when the member themselves went through the consent checkbox on the
   * hosted page's flow, exactly as a customer-initiated payment does. A staff
   * member sending the link does not consent on the member's behalf — the member
   * still ticks the box on the page before the card widget is enabled.
   */
  stampConsent: boolean;
}

/**
 * The assignment a card update is recorded against: an `active` one first (the
 * card exists to pay for it), else the most recent of any status, because a
 * member whose membership lapsed may still be tidying up their card. `null`
 * when the member has no assignment at all. The Members App's route then writes
 * the request with no anchor (Register now, a member registers before holding a
 * plan); staff's route still answers a 400 for it.
 */
export async function resolveCardUpdateMembership(
  gymId: string,
  memberId: number,
): Promise<number | null> {
  const { rows } = await db.query<{ id: number }>(
    `SELECT um.id
       FROM ${OWNED_ASSIGNMENT_ROWS_SQL} um
      ORDER BY (um.status IN (${RUNNING_ASSIGNMENT_STATUSES_SQL})) DESC, um.starts_at DESC, um.id DESC
      LIMIT 1`,
    [gymId, memberId],
  );
  return rows[0]?.id ?? null;
}

/**
 * Creates the provider-side verification and the `payment_requests` row that
 * carries its page token.
 *
 * The amount is not a parameter and not zero-by-convention: the provider call is
 * `createCardVerificationRequest()`, which takes no amount at all, so this path
 * cannot charge the member however it is called. The row's own `amount` is
 * `0.00` because the column is NOT NULL, and its `charge_type_id` is NULL
 * (migration 195) because a verification bills nothing.
 */
export async function createCardUpdateRequest(
  input: CreateCardUpdateInput,
): Promise<CardUpdateRequest> {
  const orderId = crypto.randomUUID();
  const pageToken = crypto.randomUUID();
  const pageTokenExpires = new Date(Date.now() + 10 * 60 * 1000);

  const provider = getPaymentProvider();
  const result = await provider.createCardVerificationRequest({
    orderId,
    currency: 'EUR',
    description: 'Card verification',
    memberEmail: input.memberEmail,
    // The member app's return page needs to tell a replaced card from a paid
    // fee: both land on PAYMENT_OK_URL, and only one of them has a payment to
    // report.
    okUrl: withPurposeParam(process.env.PAYMENT_OK_URL ?? '', 'card_update'),
    koUrl: withPurposeParam(process.env.PAYMENT_KO_URL ?? '', 'card_update'),
    notificationUrl: process.env.PAYMENT_NOTIFICATION_URL ?? '',
  });

  const insertId = await db.transaction(async (tx) => {
    // #1325 PR 2: every payment request has a Billing Event, a verification's
    // included. It is a `card_verification` event of amount 0 that belongs to
    // the member's Active ProductSet when there is one (NULL otherwise — the
    // member may hold none), is never counted as revenue or as an obligation
    // (`isNonObligationEvent()`), and settles by its request's status.
    const { rows: setRows } = await tx.query<{ id: number }>(
      `SELECT id FROM product_sets
        WHERE gym_id = ? AND owner_member_id = ? AND status = 'active'
        LIMIT 1`,
      [input.gymId, input.memberId],
    );
    const payerId = await payerForNewEvent(tx, input.gymId, input.memberId);
    const { insertId: billingEventId } = await tx.query(
      // #4669: the payer is recorded at creation, like every other writer (`payerForNewEvent()`).
      `INSERT INTO billing_events
         (gym_id, product_set_id, member_id, payer_member_id, payment_method, event_type, amount,
          charge_type_id, source, created_by)
       VALUES (?, ?, ?, ?, ?, 'card_verification', 0, NULL, 'provider', ?)`,
      [
        input.gymId, setRows[0]?.id ?? null, input.memberId,
        payerId, await methodForNewEvent(tx, input.gymId, payerId),
        input.actor,
      ],
    );
    await recordBillingEventCreatedAudit(tx, input.gymId, Number(billingEventId));
    const { insertId: requestId } = await tx.query(
      `INSERT INTO payment_requests
         (gym_id, anchor_plan_snapshot_id, member_id, amount, currency, charge_type_id,
          status, provider, provider_order, provider_ref, page_token, page_token_expires,
          consent_given_at, created_by, source, billing_event_id)
       VALUES (?, ${ANCHOR_PLAN_SNAPSHOT_VALUE_SQL}, ?, '0.00', 'EUR', NULL, 'pending', 'monei', ?, ?, ?, ?, ${
         input.stampConsent ? 'UTC_TIMESTAMP()' : 'NULL'
       }, ?, '${CARD_UPDATE_SOURCE}', ?)`,
      [
        input.gymId, input.userMembershipId, input.gymId, input.memberId,
        orderId, result.providerOrderId, pageToken, pageTokenExpires,
        input.actor, billingEventId,
      ],
    );
    await recordPaymentAttempt(tx, requestId);
    return requestId;
  });

  const checkoutUrl = await payerCheckoutUrl({
    gymId: input.gymId, memberId: input.memberId, pageToken, requestLocale: input.requestLocale,
  });
  return { id: insertId, checkoutUrl };
}

/** The card on file, without the token that can charge it. */
export async function loadStoredCard(
  gymId: string,
  memberId: number,
  conn: Pick<typeof db, 'query'> | Tx = db,
): Promise<StoredCard | null> {
  // `payment_methods`' unique key is (gym_id, member_id, provider), so a member
  // could in principle hold a row per provider. Only `monei` exists today, but an
  // unordered LIMIT 1 would make *which* card the screens show arbitrary the day a
  // second adapter lands — so the most recently stored one wins, deterministically.
  const { rows } = await conn.query<StoredCardRow>(
    `SELECT provider, card_brand, card_last4, created_at, updated_at
       FROM payment_methods
      WHERE gym_id = ? AND member_id = ?
      ORDER BY COALESCE(updated_at, created_at) DESC, id DESC
      LIMIT 1`,
    [gymId, memberId],
  );
  return describeStoredCard(rows[0]);
}

export interface CardUpdateAttempt {
  id: number;
  status: string;
  created_at: string | Date;
  completed_at: string | Date | null;
}

/**
 * The member's most recent card replacement attempt. The member app's return
 * page polls it: a card update writes no Billing Event and no payment, so
 * "did it work?" has nothing else to read.
 */
export async function loadLatestCardUpdate(
  gymId: string,
  memberId: number,
): Promise<CardUpdateAttempt | null> {
  const { rows } = await db.query<CardUpdateAttempt>(
    `SELECT id, status, created_at, completed_at
       FROM payment_requests
      WHERE gym_id = ? AND member_id = ? AND source = ?
      ORDER BY created_at DESC, id DESC
      LIMIT 1`,
    [gymId, memberId, CARD_UPDATE_SOURCE],
  );
  return rows[0] ?? null;
}

/**
 * `null` when the member may remove their card — see `cardRemovalBlock()`. Since #2123 the
 * card pays for every obligation whose payer it is: a Family Owner's covers their family
 * members' Product Sets as well as their own, and a family member's own card pays for none
 * of the family's.
 */
export async function loadCardRemovalBlock(
  gymId: string,
  memberId: number,
): Promise<RemovalBlockReason | null> {
  // #2125 M6b-8: an assignment's status is its current plan snapshot's.
  const payer = payerMemberSql('pa.member_id', 'pa.gym_id');
  const { rows } = await db.query<{ status: string }>(
    `SELECT pa.status FROM plan_snapshots pa
      WHERE pa.gym_id = ? AND ${isCurrentAssignmentSnapshotSql('pa')} AND ${payer} = ?`,
    [gymId, memberId],
  );
  // #1325: what is scheduled to be charged is the ProductSet's persisted
  // events. Any scheduled event, or a failed one still owed, of a version whose
  // owner this member pays for makes the card billable.
  const { rows: scheduled } = await db.query<{ n: number }>(
    `SELECT COUNT(*) AS n
       FROM billing_events be JOIN product_sets ps ON ps.id = be.product_set_id
      WHERE be.gym_id = ? AND ${eventPayerSql('be')} = ? AND ps.status = 'active'
        AND (${onScheduleSql('be')} OR (be.event_type = 'failed_billing'
             AND NOT EXISTS (SELECT 1 FROM payment_requests pr
                              WHERE pr.billing_event_id = be.id AND pr.status = 'completed')))`,
    [gymId, memberId],
  );
  const owedByProductSet = Number(scheduled[0]?.n ?? 0) > 0;
  // #2126 stage 4: an Active set with no Membership Plan assignment (recurring
  // Products only) has no assignment for the read above to find, yet
  // the nightly run charges its obligations from the payer's card all the same.
  // #4471 stage 7: "no assignment" is read over every plan of the set, never its first one.
  const { rows: productOnly } = await db.query<{ n: number }>(
    `SELECT COUNT(*) AS n
       FROM billing_events be JOIN product_sets ps ON ps.id = be.product_set_id
      WHERE be.gym_id = ? AND ${eventPayerSql('be')} = ? AND ps.status = 'active'
        AND ${productSetCarriesNoAssignmentSql('ps')}
        AND (${onScheduleSql('be')} OR (be.event_type = 'failed_billing'
             AND NOT EXISTS (SELECT 1 FROM payment_requests pr
                              WHERE pr.billing_event_id = be.id AND pr.status = 'completed')))`,
    [gymId, memberId],
  );
  return cardRemovalBlock(
    rows.map((r) => ({ status: r.status, has_pending_obligation: owedByProductSet })),
    { productOnlyObligation: Number(productOnly[0]?.n ?? 0) > 0 },
  );
}
