/**
 * #4688, #4860 — what a settlement and a charge call for a card's MONEI credentials,
 * `payment_methods.payment_token` and `sequence_id`. Both are stored encrypted with the gym's own
 * key (`infra/gym-payment-token-keys.ts`).
 *
 * `storeCardCredentials()` gives the values to store; `readCardCredentials()` gives back what
 * MONEI issued, for the call that charges it. "Has a saved card" stays a SQL check on the columns
 * and never comes here.
 *
 * Credentials that cannot be decrypted are an error of that charge (`PaymentTokenUnreadable`):
 * they are never sent to MONEI, never read as "no card saved" and never a decline, so callers read
 * them before they write an attempt. Neither a stored value nor a credential is logged.
 */
import {
  PAYMENT_TOKENS_KEY_ENV, type CardCredentials, type TokenOwner, type TokenReading, type UnreadableReason,
} from '../domain/paymentTokenEncryption';
import { SYSTEM_ACTOR } from '../domain/auditActor';
import { recordGymPlatformAuditIn } from '../infra/audit';
import type { Tx } from '../infra/db';
import {
  PaymentKeyUnreadable, PaymentTokensKeyMissing, canEncryptPaymentTokens, openCard, sealCard, type SealedCard,
} from '../infra/gym-payment-token-keys';
import { logger } from '../lib/logger';

type ErrorLog = { error: (obj: object, msg: string) => void };
type Q = Pick<Tx, 'query'>;

export class PaymentTokenUnreadable extends Error {
  readonly status = 503;
  readonly code = 'payment_token_unreadable';
  constructor(public readonly reason: UnreadableReason) {
    super('The saved card cannot be read right now, so nothing was charged. Use another payment method.');
  }
}

/** #4860: the system gave the gym its first payment tokens key. The row holds the version alone. */
export function auditPaymentKeyCreated(tx: Tx, gymId: string, version: number): Promise<void> {
  return recordGymPlatformAuditIn(tx, null, gymId, {
    action: 'key_generated', entityType: 'gym_payment_token_key', entityId: gymId, next: { version },
    actor: { userId: null, name: SYSTEM_ACTOR }, source: 'system',
  });
}

/**
 * The values to store for a card the provider just issued, written by the caller in the same
 * transaction. `null` when they cannot be encrypted: the card is then not saved, and never saved
 * in plain text, but the payment that brought it is still recorded.
 */
export async function storeCardCredentials(tx: Tx, owner: TokenOwner, card: CardCredentials, log: ErrorLog = logger): Promise<SealedCard | null> {
  let sealed: SealedCard;
  try {
    sealed = await sealCard(tx, owner, card, SYSTEM_ACTOR);
  } catch (err) {
    if (!(err instanceof PaymentTokensKeyMissing) && !(err instanceof PaymentKeyUnreadable)) throw err;
    log.error({ gymId: owner.gymId, memberId: owner.memberId, variable: PAYMENT_TOKENS_KEY_ENV },
      'A card could not be encrypted, so it was not saved: the member has to register it again');
    return null;
  }
  if (sealed.keyCreated) await auditPaymentKeyCreated(tx, owner.gymId, sealed.token_key_version);
  return sealed;
}

/** The reading alone, for a caller that decides what unreadable credentials mean (the billing run). `null` with no card. */
export async function tryReadCardCredentials(on: Q, owner: TokenOwner): Promise<TokenReading | null> {
  return (await openCard(on, owner))?.reading ?? null;
}

export function logUnreadablePaymentToken(owner: TokenOwner, reason: UnreadableReason, context: string, log: ErrorLog = logger): void {
  log.error({ gymId: owner.gymId, memberId: owner.memberId, reason },
    `${context}: the stored payment credentials cannot be decrypted; nothing was charged`);
}

/**
 * The member's stored credentials, to charge them. `null` when they have no card with both. Logs
 * and throws `PaymentTokenUnreadable` when they cannot be decrypted.
 */
export async function readCardCredentials(
  on: Q, owner: TokenOwner, context: string, log?: ErrorLog,
): Promise<(CardCredentials & { provider: string }) | null> {
  const card = await openCard(on, owner);
  if (!card) return null;
  const { reading, provider } = card;
  if (!reading.ok) {
    logUnreadablePaymentToken(owner, reading.reason, context, log);
    throw new PaymentTokenUnreadable(reading.reason);
  }
  return { paymentToken: reading.paymentToken, sequenceId: reading.sequenceId, provider };
}

/** Called once, when the API starts. */
export function warnWithoutPaymentTokensKey(log: { warn: (obj: object, msg: string) => void } = logger): void {
  if (canEncryptPaymentTokens()) return;
  const set = !!process.env[PAYMENT_TOKENS_KEY_ENV]?.trim();
  log.warn({ variable: PAYMENT_TOKENS_KEY_ENV },
    `${set ? 'The payment tokens key is not 32 bytes of base64' : 'No payment tokens key is configured'}: new cards are not saved, and encrypted ones cannot be charged`);
}
