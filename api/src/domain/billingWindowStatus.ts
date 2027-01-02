// #3444 — whether a Product Set's rolling window reached its target after a maintenance pass.
// Pure: `maintainBillingWindow()` hands it what the pass planned and what is persisted.
//
// The target is the set's, not each schedule's: `target` distinct future positive billing dates
// holding a Billing Event whose status is `scheduled`, across every schedule (#3445 stage 2, #4920).
//   - `at_target`: already held them before the pass (nothing created);
//   - `replenished`: holds them now, after the pass created some;
//   - `shortfall`: holds fewer, and the contract itself owes fewer future obligations within the
//     window's horizon (an ended or ending contract, a long free stretch) — legitimate;
//   - `incomplete`: holds fewer than the window planned — the pass did not leave what it should
//     have, which makes the run operationally incomplete.

import { confirmationReason } from './confirmationDiagnostic';

export type WindowTargetStatus = 'at_target' | 'replenished' | 'shortfall' | 'incomplete';

export function windowTargetStatus(input: {
  target: number;
  /** Planned dates that hold a `scheduled` Billing Event after the pass. */
  persistedDates: number;
  /** Distinct future positive scheduled dates the window planned. */
  plannedDates: number;
  /** Billing Events the pass created. */
  created: number;
}): WindowTargetStatus {
  const { target, persistedDates, plannedDates, created } = input;
  // Every planned date must hold its event (a prorated stub can make them more than the target); only
  // then does a short plan mean the contract owes fewer obligations rather than the pass leaving them out.
  if (persistedDates < plannedDates) return 'incomplete';
  if (persistedDates >= target) return created > 0 ? 'replenished' : 'at_target';
  return 'shortfall';
}

/**
 * #4920 — whether a set's failed pass is worth another one in the same run: the database was busy or
 * briefly unreachable (`confirmationReason()`), or a concurrent writer took the period first
 * (`UNIQUE (schedule_id, period_start)`), which the next pass finds already written. Anything else
 * would fail the same way again and is reported at once.
 */
export function isRecoverableWindowError(err: unknown): boolean {
  const reason = confirmationReason(err, null);
  if (reason === 'data_busy' || reason === 'data_unavailable') return true;
  return (err as { code?: unknown } | null)?.code === 'ER_DUP_ENTRY';
}
