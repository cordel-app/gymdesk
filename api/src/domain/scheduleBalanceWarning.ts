import { planSlotBookings, type SlotIdentity, type WeeklySlotDay } from './personalTrainingSlots';
import { isWithinBookingHorizon } from './prebooking';

/**
 * #3895 stage 4 — the save-time balance warning of `+ Add Schedule Rule`.
 *
 * Before a rule is saved, each selected member's bookings inside the rolling
 * booking horizon (#3895 stage 2: only those take a unit now; later dates are
 * Pre-booked) are compared with the available balance of the service. Pure: the
 * route loads the projections and the balances, this decides the shortfall.
 *
 * The balance compared is `available` (remaining minus units already reserved by
 * future bookings, `serviceBalanceViews()`), so a rule saved earlier for the same
 * member — whose bookings reserved their units — is accounted for, and the dates
 * the member already holds are not counted again (`planSlotBookings()` passes
 * them over as `already_booked`).
 *
 * A Professional Services balance is the family's (#2670 stage 2), so members
 * sharing a wallet draw on one figure: it is drawn down member by member in the
 * order they were selected, and a member's shortfall is the part of their own
 * need the remainder does not cover.
 */

/** How many units `slots` would take now for one member: their bookable dates inside the horizon. */
export function horizonBookingCount(
  days: WeeklySlotDay[],
  slots: SlotIdentity[],
  horizonEnd: string,
): number {
  const events = new Set<number>();
  for (const plan of planSlotBookings(days, slots)) {
    for (const o of plan.book) {
      if (isWithinBookingHorizon(o.date, horizonEnd)) events.add(o.calendar_event_id);
    }
  }
  return events.size;
}

export interface MemberBalanceNeed {
  member_id: number;
  /** The wallet the member spends from (members of one family share it). */
  wallet_key: string;
  /** Units the rule would book now (`horizonBookingCount()`). */
  needed: number;
  /** The wallet's available units for the service. */
  available: number;
}

export interface BalanceShortfall {
  member_id: number;
  needed: number;
  /** What is left in the wallet for this member after the members before them. */
  available: number;
  shortfall: number;
}

/** The members whose need the wallet does not cover; empty when every one is covered. */
export function balanceShortfalls(needs: MemberBalanceNeed[]): BalanceShortfall[] {
  const remaining = new Map<string, number>();
  const out: BalanceShortfall[] = [];
  for (const n of needs) {
    const left = remaining.has(n.wallet_key) ? remaining.get(n.wallet_key)! : Math.max(0, n.available);
    const needed = Math.max(0, n.needed);
    remaining.set(n.wallet_key, Math.max(0, left - needed));
    if (needed > left) out.push({ member_id: n.member_id, needed, available: left, shortfall: needed - left });
  }
  return out;
}

/**
 * Whether the request confirmed the warning. Only an explicit `true` does — an
 * absent or other value asks again, never writes.
 */
export function balanceWarningAccepted(value: unknown): boolean {
  return value === true;
}
