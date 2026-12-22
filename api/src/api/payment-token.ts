/**
 * #4688 — the one place the API writes or reads `payment_methods.payment_token`.
 *
 * `storedPaymentToken()` gives the value to store (encrypted when the key is configured);
 * `readPaymentToken()` gives back the token MONEI issued, for the call that charges it. A row
 * that is still plain reads as it is. "Has a saved card" stays a SQL check on the column and
 * never comes here.
 *
 * A value that cannot be decrypted is an error of that charge (`PaymentTokenUnreadable`): it is
 * never sent to MONEI, never read as "no card saved" and never a decline, so callers read the
 * token before they write an attempt. Neither the stored value nor the token is logged.
 */
import {
  PAYMENT_TOKENS_KEY_ENV, decryptPaymentToken, encryptPaymentToken, paymentTokensKey,
  type TokenOwner, type TokenReading, type UnreadableReason,
} from '../domain/paymentTokenEncryption';
import { logger } from '../lib/logger';

type ErrorLog = { error: (obj: object, msg: string) => void };

export class PaymentTokenUnreadable extends Error {
  readonly status = 503;
  readonly code = 'payment_token_unreadable';
  constructor(public readonly reason: UnreadableReason) {
    super('The saved card cannot be read right now, so nothing was charged. Use another payment method.');
  }
}

export function storedPaymentToken(owner: TokenOwner, token: string): string {
  const key = paymentTokensKey();
  return key ? encryptPaymentToken(key, owner, token) : token;
}

/** The reading alone, for a caller that decides what an unreadable token means (the billing run). */
export function tryReadPaymentToken(owner: TokenOwner, stored: string): TokenReading {
  return decryptPaymentToken(paymentTokensKey(), owner, stored);
}

export function logUnreadablePaymentToken(owner: TokenOwner, reason: UnreadableReason, context: string, log: ErrorLog = logger): void {
  log.error({ gymId: owner.gymId, memberId: owner.memberId, reason },
    `${context}: the stored payment token cannot be decrypted; nothing was charged`);
}

/** The token to charge. Logs and throws `PaymentTokenUnreadable` when it cannot be decrypted. */
export function readPaymentToken(owner: TokenOwner, stored: string, context: string, log?: ErrorLog): string {
  const read = tryReadPaymentToken(owner, stored);
  if (read.ok) return read.token;
  logUnreadablePaymentToken(owner, read.reason, context, log);
  throw new PaymentTokenUnreadable(read.reason);
}

/** Called once, when the API starts. */
export function warnWithoutPaymentTokensKey(log: { warn: (obj: object, msg: string) => void } = logger): void {
  if (paymentTokensKey()) return;
  const set = !!process.env[PAYMENT_TOKENS_KEY_ENV]?.trim();
  log.warn({ variable: PAYMENT_TOKENS_KEY_ENV },
    set
      ? 'The payment tokens key is not 32 bytes of base64: it is ignored and new payment tokens are stored in plain text'
      : 'No payment tokens key is configured: new payment tokens are stored in plain text');
}
