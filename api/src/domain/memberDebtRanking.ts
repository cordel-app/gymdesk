/**
 * #4453 — Payments → Dashboard's **member debt ranking**: the Members whose
 * Billing Events are persisted `failed` or `overdue`, ranked by what they owe.
 *
 * A Billing Event qualifies exactly when Home's problem list would list it
 * (`problemBillingEventStatus()`, #4208): an obligation (never a one-time
 * purchase or a card verification) whose own persisted status is `failed` (with an
 * amount, #4761) or `overdue`. A cancelled event is neither (its status is `cancelled`). The
 * amount owed is the event's own amount — nothing of it has been collected, since
 * a collected event is `paid`. Nothing is stored; this aggregates rows the route
 * read in one query. Pure.
 */
import { type ProblemBillingEventRow, problemBillingEventStatus } from './homeDashboard';

/** How many Members the ranking lists at most (the rest are only counted). */
export const MEMBER_DEBT_RANKING_LIMIT = 25;

export interface MemberDebtInputRow extends ProblemBillingEventRow {
  amount: number | string | null;
  member_name: string | null;
  member_phone: string | null;
  member_image_url: string | null;
}

export interface MemberDebtEntry {
  member_id: number;
  member_name: string | null;
  phone: string | null;
  /** The member's thumbnail (or their master image when no thumbnail exists). */
  image_url: string | null;
  /** Sum of the qualifying events' amounts, two decimals. */
  amount: number;
  /** How many `failed` or `overdue` Billing Events it adds up. */
  event_count: number;
}

const cents = (v: number | string | null) => Math.round(Number(v ?? 0) * 100);

/**
 * One entry per Member with at least one qualifying event, the amount summed in
 * cents (no float drift) and the events counted; highest amount first, then the
 * most events, then the name and id so the order is stable.
 */
export function rankMemberDebt(rows: MemberDebtInputRow[]): MemberDebtEntry[] {
  const byMember = new Map<number, MemberDebtEntry & { cents: number }>();
  for (const r of rows) {
    if (problemBillingEventStatus(r) === null) continue;
    const id = Number(r.member_id);
    const entry = byMember.get(id) ?? {
      member_id: id, member_name: r.member_name, phone: r.member_phone,
      image_url: r.member_image_url, amount: 0, event_count: 0, cents: 0,
    };
    entry.cents += cents(r.amount);
    entry.event_count += 1;
    byMember.set(id, entry);
  }
  return [...byMember.values()]
    .map(({ cents: c, ...e }) => ({ ...e, amount: c / 100 }))
    .sort((a, b) => b.amount - a.amount
      || b.event_count - a.event_count
      || (a.member_name ?? '').localeCompare(b.member_name ?? '')
      || a.member_id - b.member_id);
}
