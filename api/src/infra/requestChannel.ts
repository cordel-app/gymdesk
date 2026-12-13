/**
 * #3278 — the application the current request came through, carried with the request's async
 * context so the one writer of `purchases` (`createPurchase()`) can stamp it without every route
 * passing it down. Set only by `tenantContext` (the authenticated tenant routes); a nightly run, a
 * webhook or a script runs outside it and reads `null`.
 *
 * #3288 — the same context carries the request's locale (`getRequestLocale()`, the allowlisted
 * `x-locale` / `Accept-Language`), the language a new Purchase's canonical name is written in.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type { PurchaseChannel } from '../domain/purchaseChannel';

/**
 * #3571: who the request acts as, for the Billing Event audit trail written inside a transaction
 * far from the route (`recordBillingEventAudit()`). `name` is the #1182 actor text, impersonation
 * included; `source` the audit log's own (`admin` | `employee` | `customer`).
 */
export interface RequestActor {
  userId: string | null; name: string | null; source: string;
  /** #4338: whether the request acts as a Gym Manager (role `admin`, a superadmin included). */
  isGymManager?: boolean;
}

interface RequestContext { channel: PurchaseChannel; locale: string | null; actor: RequestActor | null }

const storage = new AsyncLocalStorage<RequestContext>();

/** Runs `fn` (and everything it awaits) as a request of `channel`, in `locale` when known. */
export function runInRequestChannel<T>(
  channel: PurchaseChannel, fn: () => T, locale: string | null = null, actor: RequestActor | null = null,
): T {
  return storage.run({ channel, locale, actor }, fn);
}

/** The current request's channel, or null outside an authenticated tenant request. */
export function currentRequestChannel(): PurchaseChannel | null {
  return storage.getStore()?.channel ?? null;
}

/** #3288: the current request's locale, or null outside an authenticated tenant request. */
export function currentRequestLocale(): string | null {
  return storage.getStore()?.locale ?? null;
}

/** #3571: the current request's actor, or null outside an authenticated tenant request (a job, a webhook). */
export function currentRequestActor(): RequestActor | null {
  return storage.getStore()?.actor ?? null;
}

/**
 * #4338: whether the current request may change a Direct Adjustment (a Gym Manager, role `admin`).
 * Outside a tenant request (a job, a script, a test helper calling a writer directly) nothing is
 * being edited by a person, so the answer is `true`.
 */
export function currentRequestIsGymManager(): boolean {
  const actor = storage.getStore()?.actor;
  return actor == null ? true : actor.isGymManager === true;
}
