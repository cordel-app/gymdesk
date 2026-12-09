import { SYSTEM_ACTOR } from './auditActor';

/**
 * #3605: who a payment row is attributed to on the Member card's Payments tab
 * (and Payments → Billing Events, which renders the same table). Pure: the
 * caller reads the stored plain-text actors (#1182) and the audit trail
 * (#3571); this decides only whether that actor was a person or a job.
 *
 * A job is a run or webhook — recorded as `System` (`SYSTEM_ACTOR`), as an
 * audit row whose `source` is `system`, or (a Payment Transaction) raised by
 * the nightly billing run. Anyone else is named as stored; nobody we can name
 * reads `null`, never an invented actor.
 */
export interface PaymentActor {
  actor: string | null;
  actor_is_job: boolean;
}

/** Payment Transaction sources that are a job's (the nightly run's) and no person's. */
export const AUTOMATED_TRANSACTION_SOURCES: readonly string[] = ['billing_run'];

function blank(v: string | null | undefined): boolean {
  return v == null || v.trim() === '';
}

const IMPERSONATING = /^(.+?) \(impersonating (.+)\)$/;

/**
 * #4193: how a stored actor is shown in the Actor column. The stored text keeps
 * the authenticated person first (`Oscar Segarra (impersonating Xavier Egea Vila)`,
 * `resolveMutationActor()`, #1182) and is never rewritten; the column names the
 * effective member first: `Xavier Egea Vila (Impersonated by Oscar Segarra)`.
 * Any other text — `Oscar (impersonating)` with no named target included — is
 * shown as stored.
 */
export function displayActorName(stored: string | null | undefined): string | null {
  if (blank(stored)) return null;
  const text = stored!.trim();
  const m = IMPERSONATING.exec(text);
  return m ? `${m[2]} (Impersonated by ${m[1]})` : text;
}

function personOrJob(by: string | null | undefined, system: boolean): PaymentActor {
  if (system || by === SYSTEM_ACTOR) return { actor: null, actor_is_job: true };
  return { actor: displayActorName(by), actor_is_job: false };
}

/** A Payment Transaction's actor: the job for an automated one, else who recorded it. */
export function paymentTransactionActor(tx: { source: string | null; created_by: string | null }): PaymentActor {
  return personOrJob(tx.created_by, tx.source != null && AUTOMATED_TRANSACTION_SOURCES.includes(tx.source));
}

/**
 * #4193: who started the Payment Transaction a job's action processed — the
 * person who recorded it, or `null` when a job raised it (the nightly run) or
 * nobody can be named. A webhook or read-back settling a member's payment is
 * the technical processor, never the payment's initiator.
 */
export function transactionInitiator(tx: { source: string | null; created_by: string | null } | null | undefined): string | null {
  if (!tx) return null;
  const a = paymentTransactionActor(tx);
  return a.actor_is_job ? null : (blank(tx.created_by) ? null : tx.created_by!.trim());
}

/** One recorded action on a Billing Event: when, by whom, and whether a job did it. */
export interface BillingEventAction {
  at: Date | string | null;
  by: string | null;
  /** True when the record itself says a job did it (an audit row with `source = 'system'`). */
  system?: boolean;
  /**
   * #4193: for a job's action on a Payment Transaction (a webhook settling its
   * outcome), the person who started that transaction (`transactionInitiator()`).
   * The action is then shown as theirs; a job's action with none stays the job's.
   */
  initiatedBy?: string | null;
}

/**
 * The actor of a Billing Event's latest action: the latest of the actions the
 * caller read (its audit trail's newest row, its own creation and modification,
 * its latest Payment Transaction). Ties keep the earlier entry, so the caller
 * lists the most authoritative record first.
 */
export function latestBillingEventActor(actions: BillingEventAction[]): PaymentActor {
  let best: BillingEventAction | null = null;
  let bestAt = -Infinity;
  for (const a of actions) {
    if (a.at == null) continue;
    const at = new Date(a.at).getTime();
    if (Number.isNaN(at)) continue;
    if (at > bestAt) { best = a; bestAt = at; }
  }
  if (!best) return { actor: null, actor_is_job: false };
  const job = best.system === true || best.by === SYSTEM_ACTOR;
  if (job && !blank(best.initiatedBy) && best.initiatedBy !== SYSTEM_ACTOR) return personOrJob(best.initiatedBy, false);
  return personOrJob(best.by, job);
}
