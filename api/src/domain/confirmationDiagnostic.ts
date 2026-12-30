/**
 * #4865 — what staff are told about a cart confirmation that failed: the step that failed, the kind
 * of failure when it can be told for certain, and the request id its log line carries. Pure.
 *
 * Only codes from the two lists below leave the API, never a text taken from the error: a driver or
 * provider message can name a table, an account or a token. The admin app words each code
 * (`members.confirm_stage_*`, `members.confirm_reason_*`).
 */
import { ProviderHttpError } from './providerCallError';

export const CONFIRMATION_STAGES = [
  'activate_cart_purchases', 'activate_product_set', 'activation_transaction', 'allocate_plan_lines',
  'cancel_obsolete_billing_events', 'charge_stored_card', 'commit_assignment', 'commit_pending_cancellations',
  'commit_pending_immediate_cancellations', 'commit_pending_reactivations', 'commit_waived_initial_payment',
  'confirm_cart', 'confirm_promotion_snapshots', 'create_provider_payment', 'generate_billing_events',
  'grant_plan_merchandise', 'link_cancelling_plans', 'move_cart_purchases', 'move_plan_assignments',
  'move_to_active', 'name_cart', 'price_initial_payment', 'project_plan_assignments', 'record_cash_payment',
  'record_provider_answer', 'replace_future_billing_events', 'settle_payment', 'submit_assignment_for_payment',
  'submit_for_payment', 'supersede_previous_promotions', 'sync_plan_snapshots', 'write_cart_checkout',
  'write_initial_billing_event', 'write_payment_request',
] as const;
export type ConfirmationStage = (typeof CONFIRMATION_STAGES)[number];

export const CONFIRMATION_REASONS = ['data_busy', 'data_unavailable', 'data_not_saved', 'provider_refused', 'provider_unreachable'] as const;
export type ConfirmationReason = (typeof CONFIRMATION_REASONS)[number];

export interface ConfirmationDiagnostic {
  stage: ConfirmationStage | null;
  /** `null` when the cause is not one of the known kinds: nothing is guessed. */
  reason: ConfirmationReason | null;
  request_id: string | null;
}

const BUSY = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);
const UNAVAILABLE = new Set([
  'PROTOCOL_CONNECTION_LOST', 'ER_CON_COUNT_ERROR', 'ER_SERVER_SHUTDOWN', 'ER_QUERY_INTERRUPTED',
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND',
]);
const PROVIDER_STAGES: ReadonlySet<string> = new Set<ConfirmationStage>(['charge_stored_card', 'create_provider_payment']);
const MAX_CAUSES = 5;

export function confirmationReason(err: unknown, stage: ConfirmationStage | null): ConfirmationReason | null {
  let current: any = err;
  for (let depth = 0; current !== null && typeof current === 'object' && depth <= MAX_CAUSES; depth += 1) {
    if (current instanceof ProviderHttpError) return 'provider_refused';
    const code = typeof current.code === 'string' ? current.code : '';
    // mysql2 marks a lost connection `fatal`; a query error carries the server's `sqlState`.
    if (code.startsWith('ER_') || code.startsWith('PROTOCOL_') || current.fatal === true || typeof current.sqlState === 'string') {
      if (BUSY.has(code)) return 'data_busy';
      return UNAVAILABLE.has(code) ? 'data_unavailable' : 'data_not_saved';
    }
    // `fetch` rejects with "fetch failed", or with the signal's own error on a timeout.
    if (stage && PROVIDER_STAGES.has(stage)
      && (current.name === 'TimeoutError' || current.name === 'AbortError' || (current instanceof TypeError && current.message === 'fetch failed'))) {
      return 'provider_unreachable';
    }
    current = current.cause;
  }
  return null;
}
