/**
 * #4712 — which plans and recurring Product lines a Billing Event charges for, so the Members App's
 * *View last payment* opens the payment of that very plan or Product and never another one.
 *
 * A Billing Event line names no plan snapshot (#3122's attribution was reverted), so it is matched by:
 *  - its `line_key` when that names a recurring line (an Initial Payment's `ref:`, `initialPaymentLineKeys()`),
 *    which is exact. The number in `fee:` / `item:` is the engine's id for the cart's plan, not the plan's
 *    assignment, so it is never read as one;
 *  - otherwise what the event's own Product Set carried: its only billed plan, the one whose name the fee
 *    line has, or the recurring line of that Product on that schedule.
 * A line that could be of two of them is of neither: a missing payment is said, a wrong one never shown.
 * Pure; `api/me-last-payments.ts` reads the rows.
 */
export interface ChargedLine {
  kind: string;
  source: string | null;
  productId: number | null;
  itemName: string;
  lineKey: string | null;
  scheduleId: number | null;
  amount: number;
}

/** A plan the event's Product Set carried and billed. */
export interface CarriedPlan { assignmentId: number; names: readonly string[] }

/** A recurring Product line the event's Product Set carried. */
export interface CarriedLine {
  lineRef: number; productId: number; scheduleId: number | null; startsOn: string | null; endsOn: string | null;
}

export interface ChargedEvent {
  id: number;
  /** The day it is (or was) executed on, `YYYY-MM-DD`. */
  date: string;
  lines: readonly ChargedLine[];
  plans: readonly CarriedPlan[];
  recurring: readonly CarriedLine[];
}

const LINE_REF_RE = /^ref:(\d+)/;

/** The assignments and line refs `event` charges for. A line of €0 charges for nothing. */
export function chargedItemsOf(event: ChargedEvent): { assignments: Set<number>; lineRefs: Set<number> } {
  const assignments = new Set<number>();
  const lineRefs = new Set<number>();
  const unkeyed = new Map<number, ChargedLine[]>();
  for (const l of event.lines) {
    if (!(l.amount > 0)) continue;
    const ref = LINE_REF_RE.exec(l.lineKey ?? '');
    if (ref) { lineRefs.add(Number(ref[1])); continue; }
    // A one-time purchase is no plan's and no recurring line's.
    if (l.lineKey?.startsWith('purchase:')) continue;
    if (l.kind === 'membership_fee' || l.source === 'plan') {
      const candidates = event.plans.length > 1 && l.kind === 'membership_fee'
        ? event.plans.filter((p) => p.names.includes(l.itemName)) : event.plans;
      if (candidates.length === 1) assignments.add(candidates[0].assignmentId);
    } else if (l.kind === 'product' && l.productId != null) {
      unkeyed.set(l.productId, [...(unkeyed.get(l.productId) ?? []), l]);
    }
  }
  for (const [productId, lines] of unkeyed) {
    const candidates = event.recurring.filter((r) => r.productId === productId
      && (r.startsOn == null || r.startsOn <= event.date) && (r.endsOn == null || r.endsOn >= event.date)
      && lines.some((l) => l.scheduleId == null || r.scheduleId == null || l.scheduleId === r.scheduleId));
    // Fewer lines than candidates: some of them were not charged, and nothing says which.
    if (candidates.length <= lines.length) for (const c of candidates) lineRefs.add(c.lineRef);
  }
  return { assignments, lineRefs };
}
