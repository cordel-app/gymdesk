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

/** A Payment Transaction's actor: the job for an automated one, else who recorded it. */
export function paymentTransactionActor(tx: { source: string | null; created_by: string | null }): PaymentActor {
  if ((tx.source != null && AUTOMATED_TRANSACTION_SOURCES.includes(tx.source)) || tx.created_by === SYSTEM_ACTOR) {
    return { actor: null, actor_is_job: true };
  }
  return { actor: blank(tx.created_by) ? null : tx.created_by!.trim(), actor_is_job: false };
}

/** One recorded action on a Billing Event: when, by whom, and whether a job did it. */
export interface BillingEventAction {
  at: Date | string | null;
  by: string | null;
  /** True when the record itself says a job did it (an audit row with `source = 'system'`). */
  system?: boolean;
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
  if (best.system || best.by === SYSTEM_ACTOR) return { actor: null, actor_is_job: true };
  return { actor: blank(best.by) ? null : best.by!.trim(), actor_is_job: false };
}
