import type { JobReportRow, JobRunOptions } from '../domain/jobDiagnostics';
import { MAX_AUTOMATIC_RETRIES } from '../domain/billingRetryPolicy';
import { skipMessage } from '../domain/billingRunDecision';
import type { JobReport } from '../infra/job-run-log';
import {
  executeDueScheduledEvents, simulateDueScheduledEvents,
  type DueEvent, type ExecutedEventOutcome, type ExecutionSummary,
} from './scheduled-event-execution';

/**
 * #3808 stage 9: the billing run's Debug and Sandbox runs, started only from Cordel → Jobs.
 *
 * One report row per due Billing Event of the gym scope (the scope is applied in the
 * selection): Gym, Member (the event's beneficiary), Entity (the Billing Event), Related
 * entity (its Product Set), Amount in euros, and for a charge the provider's raw status and
 * message.
 *
 * - Debug is the real charging pass (`executeDueScheduledEvents()`), narrowed to the gym:
 *   locks, the charge guard, the attempt rows, the provider call, the pause after the last
 *   last automatic retry and the receipt number, exactly as the scheduled run.
 * - Sandbox (`simulateDueScheduledEvents()`) asks the same decision of the same rows and
 *   writes nothing and calls nothing: a charge is reported as *Would charge*.
 *
 * Status mapping: a payment taken, a waiver and an Overdue mark are Processed; a provider
 * rejection, an unknown outcome and an Automated payer with no stored card are Failed; an
 * event the run leaves as it was is Skipped, with the reason.
 */

export interface BillingRunDiagnosticResult {
  processed: number;
  succeeded: number;
  failed: number;
  waived: number;
  overdue: number;
  skipped: number;
  paused: number;
  receipts_issued: number;
  /** Sandbox only: due events the real run would charge to a stored card. */
  would_charge: number;
}

function euros(n: number): string {
  return `${n.toFixed(2)} €`;
}

function baseRow(event: DueEvent): Omit<JobReportRow, 'process_status' | 'amount' | 'provider_status' | 'provider_message' | 'internal_message'> {
  return {
    gym_id: event.gym_id,
    gym_name: event.gym_name,
    member_id: event.member_id,
    member_name: event.member_name,
    entity_name: event.name ?? `Billing Event #${event.id}`,
    entity_id: event.id,
    related_entity_name: `Product Set #${event.product_set_id}`,
    related_entity_id: event.product_set_id,
  };
}

/** ` (retry 2/6)`; empty on the initial attempt (#4906). */
function retryLabel(retry: number): string {
  return retry > 0 ? ` (retry ${retry}/${MAX_AUTOMATIC_RETRIES})` : '';
}

/** The report row of one event the Debug run executed. */
export function debugReportRow(event: DueEvent, amount: number, outcome: ExecutedEventOutcome): JobReportRow {
  const base = { ...baseRow(event), amount, provider_status: null, provider_message: null };
  switch (outcome.kind) {
    case 'skip':
      return { ...base, process_status: 'skipped', internal_message: skipMessage(outcome.decision) };
    case 'overdue':
      return { ...base, process_status: 'processed',
        internal_message: 'Marked Overdue: the Billing Event is not on Automated payment, nothing attempted' };
    case 'waived':
      return { ...base, process_status: 'processed', internal_message: 'Waived: zero amount, no provider call' };
    case 'no_token':
      return { ...base, process_status: 'failed',
        internal_message: 'Marked Failed: the payer has no stored card, nothing attempted' };
    case 'no_method':
      return { ...base, process_status: 'failed',
        internal_message: 'Marked Failed: the Billing Event has no payment method, nothing attempted' };
    case 'token_unreadable':
      return { ...base, process_status: 'failed',
        internal_message: 'Not charged: the stored card cannot be decrypted; the Billing Event is unchanged' };
    case 'succeeded':
      return { ...base, process_status: 'processed', provider_status: outcome.providerStatus,
        provider_message: outcome.providerMessage, internal_message: `Charged ${euros(amount)} to the stored card${retryLabel(outcome.retry)}` };
    case 'failed':
      return { ...base, process_status: 'failed', provider_status: outcome.providerStatus,
        provider_message: outcome.providerMessage,
        internal_message: `The provider rejected the charge of ${euros(amount)}${retryLabel(outcome.retry)}${outcome.paused ? '; no automatic retries are left and the plan was paused' : ''}` };
    case 'unknown':
    default:
      return { ...base, process_status: 'failed',
        provider_status: outcome.kind === 'unknown' ? outcome.providerStatus : null,
        provider_message: outcome.kind === 'unknown' ? outcome.providerMessage : null,
        internal_message: 'Unknown outcome: the attempt stays pending until the provider settles it' };
  }
}

export async function diagnoseBillingRun(
  today: string, options: JobRunOptions, report: JobReport,
): Promise<BillingRunDiagnosticResult> {
  const result: BillingRunDiagnosticResult = {
    processed: 0, succeeded: 0, failed: 0, waived: 0, overdue: 0, skipped: 0, paused: 0, receipts_issued: 0, would_charge: 0,
  };

  if (options.mode === 'sandbox') {
    const events = await simulateDueScheduledEvents({ today, gymId: options.gymId });
    for (const { event, amount, decision } of events) {
      result.processed += 1;
      const base = { ...baseRow(event), amount, provider_status: null, provider_message: null };
      switch (decision.kind) {
        case 'skip':
          result.skipped += 1;
          await report.add({ ...base, process_status: 'skipped', internal_message: skipMessage(decision) });
          break;
        case 'overdue':
          result.overdue += 1;
          await report.add({ ...base, process_status: 'processed',
            internal_message: 'Would mark Overdue: the Billing Event is not on Automated payment' });
          break;
        case 'waive':
          result.waived += 1;
          await report.add({ ...base, process_status: 'processed', internal_message: 'Would waive: zero amount' });
          break;
        case 'no_token':
          result.failed += 1;
          await report.add({ ...base, process_status: 'failed',
            internal_message: 'Would mark Failed: the payer has no stored card' });
          break;
        case 'no_method':
          result.failed += 1;
          await report.add({ ...base, process_status: 'failed',
            internal_message: 'Would mark Failed: the Billing Event has no payment method' });
          break;
        case 'token_unreadable':
          result.failed += 1;
          await report.add({ ...base, process_status: 'failed',
            internal_message: 'Would not charge: the stored card cannot be decrypted' });
          break;
        case 'charge':
          result.would_charge += 1;
          await report.add({ ...base, process_status: 'processed',
            internal_message: `Would charge ${euros(amount)} to the stored card${retryLabel(decision.retry)} (the provider is not called)` });
          break;
      }
    }
    return result;
  }

  const s: ExecutionSummary = await executeDueScheduledEvents({
    today,
    gymId: options.gymId,
    onEvent: (event, amount, outcome) => report.add(debugReportRow(event, amount, outcome)),
  });
  return {
    processed: s.processed, succeeded: s.succeeded, failed: s.failed, waived: s.waived,
    overdue: s.overdue, skipped: s.skipped, paused: s.paused, receipts_issued: s.receiptsIssued, would_charge: 0,
  };
}
