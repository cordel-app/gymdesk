/**
 * #4696 — what an Initial Payment does with an item that starts in the future.
 *
 * A plan or Product line whose first charge falls after today is not due: by default the Initial
 * Payment asks €0.00 for it and its obligation is generated on its own date like any other. Staff may
 * instead, per line:
 *  - **Pre-pay** it: its amount is collected now. When its scheduled Billing Event is generated the line
 *    records the prepayment (who paid it, when, how much) and charges only what was not prepaid;
 *  - **Waive** it: the obligation is given up, so its scheduled line is not generated.
 * The two are exclusive. Neither moves a start date or a billing date.
 *
 * This module decides the line's three states on the Initial Payment (`applyFutureStart()`), whether a
 * line may be pre-paid (`prepayRefusal()`) and how a collected prepayment settles the lines of a
 * scheduled event (`settleObligations()`). Pure; nothing is priced here.
 */
import { INITIAL_PAYMENT_WAIVE_REASON } from './initialPaymentWaiver';
import { roundCents, type BillingEventLineRow } from './billingEventLines';

/** Whether a first charge dated `date` is still to come. */
export const startsInFuture = (date: string, today: string): boolean => date > today;

const zeroed = (l: BillingEventLineRow) => ({ amount: 0, amount_excl_tax: l.amount_excl_tax != null ? 0 : null });

/**
 * One future line (its `future_date`, `covers_key` and full amount set) as the Initial Payment states
 * it. A line that will charge nothing on its date is only informative: no action applies to it.
 */
export function applyFutureStart(
  l: BillingEventLineRow, waived: ReadonlySet<string>, prepaid: ReadonlySet<string>,
): BillingEventLineRow {
  const full = roundCents(Number(l.amount));
  const key = l.line_key ?? null;
  const base = { ...l, future_amount: full, waived: false, prepaid: false, deferred: false, waivable: false, waive_refusal: null };
  if (!(full > 0) || key == null) return { ...base, ...zeroed(l), deferred: true };
  if (waived.has(key)) {
    return {
      ...base, ...zeroed(l), waived: true, price_before_waive: full,
      reasons: [...(l.reasons ?? []), INITIAL_PAYMENT_WAIVE_REASON],
      covers_as: 'waived', covers_date: l.future_date ?? null,
    };
  }
  if (prepaid.has(key)) return { ...base, prepaid: true, covers_as: 'prepaid', covers_date: l.future_date ?? null };
  return { ...base, ...zeroed(l), deferred: true, waivable: true };
}

/** The action a line offers beside Waive: pre-pay a deferred line that will charge something. */
export const linePrepayable = (l: Pick<BillingEventLineRow, 'deferred' | 'future_amount'>): boolean =>
  l.deferred === true && Number(l.future_amount) > 0;

export type PrepayRefusal = 'line_not_found' | 'not_future' | 'already_prepaid' | 'already_waived' | 'nothing_to_prepay';

/** Why `key` may not be pre-paid on `lines` (the charge as priced, before any choice), `null` when it may. */
export function prepayRefusal(
  lines: readonly BillingEventLineRow[], key: string, waived: ReadonlySet<string>, prepaid: ReadonlySet<string>,
): PrepayRefusal | null {
  const line = lines.find((l) => l.line_key === key);
  if (!line) return 'line_not_found';
  if (line.future_date == null) return 'not_future';
  if (waived.has(key)) return 'already_waived';
  if (prepaid.has(key)) return 'already_prepaid';
  return Number(line.amount) > 0 ? null : 'nothing_to_prepay';
}

/** A future obligation an initial payment that was collected settled. */
export interface SettledObligation {
  lineId: number;
  as: 'prepaid' | 'waived';
  date: string;
  key: string;
  name: string;
  amount: number;
  /** When the initial payment was collected. */
  settledAt: Date | string;
}

/**
 * The due `lines` (every one of a materialisation, whatever its date and schedule) once `settled` is
 * applied, in order: `null` for a waived line; a prepaid one keeps its place with its prepayment
 * recorded and charges the difference, if any (never less than 0). Each settlement is used once,
 * matched on the date and the line's identity, by name first: two plans of one member starting together
 * are told apart, while a renamed plan still finds its prepayment. A waiver is matched by name only: it
 * gave up one plan's charge, never that of another taking its place on the same date.
 */
export function settleObligations(
  lines: ReadonlyArray<{ date: string; key: string; line: BillingEventLineRow }>, settled: readonly SettledObligation[],
): Array<BillingEventLineRow | null> {
  const used = new Set<number>();
  const match = new Map<number, SettledObligation>();
  for (const byName of [true, false]) {
    lines.forEach((l, i) => {
      if (match.has(i)) return;
      const hit = settled.find((s) => !used.has(s.lineId) && s.date === l.date && s.key === l.key
        && (s.name === l.line.item_name || (!byName && s.as === 'prepaid')));
      if (hit) { match.set(i, hit); used.add(hit.lineId); }
    });
  }
  return lines.map(({ line }, i) => {
    const s = match.get(i);
    if (!s) return line;
    if (s.as === 'waived') return null;
    const full = roundCents(Number(line.amount));
    const left = Math.max(0, roundCents(full - s.amount));
    return {
      ...line, amount: left,
      amount_excl_tax: line.amount_excl_tax != null && full > 0
        ? roundCents(Number(line.amount_excl_tax) * (left / full)) : line.amount_excl_tax,
      prepaid_by_line_id: s.lineId, prepaid_at: s.settledAt, prepaid_amount: roundCents(full - left),
    };
  });
}
