import { DateTime } from 'luxon';
import type { ProfessionalServiceGrantKind, ProfessionalServiceGrantRow } from './memberProfessionalServices';

/**
 * #3648 stage 1: what a **Pre-booked** session is, decided in one place.
 *
 * A staff-booked recurring slot whose Professional Service has no available unit
 * is still taken — it holds the place in the calendar — when the member holds a
 * source that grants that service again over time. Since #4098 such a booking is
 * stored as `status = 'pre_booked'` (it holds the place as `booked` does) with no
 * reservation; it becomes `booked` once a unit is reserved for it
 * (`api/src/api/prebookings.ts`). `prebooked_at` stays as history: when it was
 * pre-booked.
 */

/**
 * The wallet kinds that grant a service again later: a plan's Session Benefit
 * (renewed by `plan_allowance_renewals`, or by the next plan version) and a
 * recurring Product line (billed every period). A purchased package, a
 * Promotion grant and a staff correction are one-off: nothing more is coming,
 * so a booking past them is refused as before rather than pre-booked.
 */
export const RENEWING_GRANT_KINDS: readonly ProfessionalServiceGrantKind[] = ['plan_session', 'membership_service'];

/** Whether the member's wallet holds a renewing source of one of the required services. */
export function expectsRenewedCredit(
  grants: Pick<ProfessionalServiceGrantRow, 'kind' | 'professional_service_id'>[],
  requiredServiceIds: number[],
  chosenServiceId: number | null = null,
): boolean {
  const wanted = chosenServiceId != null && requiredServiceIds.includes(chosenServiceId)
    ? [chosenServiceId]
    : requiredServiceIds;
  return grants.some(
    (g) => RENEWING_GRANT_KINDS.includes(g.kind) && wanted.includes(Number(g.professional_service_id)),
  );
}

/**
 * #3648 stage 2: the renewing services the wallet holds, with their names — what
 * lets a member whose balance on a service is zero still be offered and pre-booked
 * on its recurring slots (the gate otherwise needs a balance above zero).
 */
export function renewingServices(
  grants: Pick<ProfessionalServiceGrantRow, 'kind' | 'professional_service_id' | 'professional_service_name'>[],
): { professional_service_id: number; name: string }[] {
  const out = new Map<number, string>();
  for (const g of grants) {
    if (RENEWING_GRANT_KINDS.includes(g.kind)) out.set(Number(g.professional_service_id), g.professional_service_name);
  }
  return [...out.entries()].map(([professional_service_id, name]) => ({ professional_service_id, name }));
}

/**
 * #3648 stage 2: is a Pre-booked session still owed its credit? Exactly while the
 * wallet holds a renewing source of the booking's service (or, when the booking
 * names none, of one the occurrence requires) — the same question that allowed the
 * pre-booking. A plan that ended, was cancelled past its paid-through date or was
 * paused after its billing failed terminally (#785) entitles nothing any more, so
 * its grant is gone; a plan whose charge is pending or still being retried is
 * still entitled, so the pre-booking keeps its place.
 */
export function prebookingStillDue(
  grants: Pick<ProfessionalServiceGrantRow, 'kind' | 'professional_service_id'>[],
  requiredServiceIds: number[],
  bookingServiceId: number | null,
): boolean {
  // An occurrence that requires no service any more needs no credit: the confirmation
  // pass books it, so it is never released here.
  if (requiredServiceIds.length === 0) return true;
  return expectsRenewedCredit(grants, requiredServiceIds, bookingServiceId);
}

/**
 * #4137: when a Pre-booked session is released. Never while its credit is still due
 * (`prebookingStillDue()`: a renewing source of the service is held — a temporary zero
 * balance before the next renewal keeps it). Otherwise it is released once it has
 * entered the booking horizon without a unit being available for it (the confirmation
 * pass runs first, so a row still Pre-booked there found none), or earlier when the
 * member holds no balance at all on the service any more. A pre-booking from a
 * one-off source outside the horizon, while balance remains, is kept: it is not
 * released merely because its source does not renew.
 */
export function prebookingReleasable(p: { stillDue: boolean; insideHorizon: boolean; remaining: number }): boolean {
  if (p.stillDue) return false;
  return p.insideHorizon || p.remaining <= 0;
}

/**
 * #4137: the manual staff Book of recurring slots starts only when the member has a
 * positive available balance on every Professional Service it books (any source: a
 * package counts as much as a plan). Answers the services that have none.
 */
export function servicesWithoutBalance(available: Map<number, { available: number }>, serviceIds: number[]): number[] {
  return [...new Set(serviceIds.map(Number))].filter((id) => (available.get(id)?.available ?? 0) <= 0);
}

export type BookingEntitlementState = 'booked' | 'pre_booked';

/**
 * A place-holding row's entitlement state, as every reader reports it (`null` for
 * any other status). Since #4098 it is the status itself.
 */
export function bookingEntitlementState(row: { status: string }): BookingEntitlementState | null {
  return row.status === 'booked' || row.status === 'pre_booked' ? row.status : null;
}

/**
 * #3648 stage 3: `bookingEntitlementState()` spelled in SQL over a
 * `calendar_event_bookings` alias, so every read that reports `entitlement_state`
 * (the staff bookings list, a Member's Bookings tab) asks the one rule.
 */
export function bookingEntitlementStateSql(alias: string): string {
  return `CASE WHEN ${alias}.status IN ('booked','pre_booked') THEN ${alias}.status ELSE NULL END`;
}

/**
 * #3895 stage 2: the rolling **booking horizon** of a recurring slot. A staff
 * recurring-slot booking (the manual Book and the nightly run) reserves a unit only
 * for an occurrence inside it; a later occurrence is kept Pre-booked, even while the
 * member has balance left — on the manual Book whatever the source of that balance
 * (#4137), on the nightly run when the member holds a renewing source of the
 * service — and `confirmPrebookings()` books it once its date enters the horizon. The
 * horizon is the gym-local day the run happens on and the six days after it.
 */
export const RECURRING_BOOKING_HORIZON_DAYS = 7;

/** The first gym-local date (`yyyy-MM-dd`) past the booking horizon. */
export function bookingHorizonEndDate(timezone: string, now: Date = new Date()): string {
  return DateTime.fromJSDate(now).setZone(timezone).startOf('day')
    .plus({ days: RECURRING_BOOKING_HORIZON_DAYS }).toFormat('yyyy-MM-dd');
}

/** Whether a gym-local date (`yyyy-MM-dd`) falls inside the horizon ending before `horizonEnd`. */
export function isWithinBookingHorizon(localDate: string, horizonEnd: string): boolean {
  return localDate < horizonEnd;
}

/** The gym-local date (`yyyy-MM-dd`) of a UTC instant. */
export function gymLocalDate(instant: Date, timezone: string): string {
  return DateTime.fromJSDate(instant).setZone(timezone).toFormat('yyyy-MM-dd');
}

function dateOnly(v: string | Date): string {
  return (v instanceof Date ? v.toISOString() : String(v)).slice(0, 10);
}

/**
 * #4138: whether a regular purchase is expected to replenish a service before a
 * session on `onDate` (gym-local `yyyy-MM-dd`). The renewing sources are the ones
 * booking pre-books on (`RENEWING_GRANT_KINDS`, held by the wallet — so a plan whose
 * charge is pending or being retried still counts, as it does for the release), kept
 * only while the source still grants on that date: a cancelling plan or recurring
 * line stops at its `ends_at`, and a plan that does not auto-renew (`ends_after_cycle`)
 * is not counted as a renewal to come (`renews_until` = today).
 */
export function replenishmentExpected(
  grants: Pick<ProfessionalServiceGrantRow, 'kind' | 'professional_service_id' | 'renews_until'>[],
  serviceId: number,
  onDate: string,
): boolean {
  return grants.some(
    (g) => RENEWING_GRANT_KINDS.includes(g.kind)
      && Number(g.professional_service_id) === serviceId
      && (g.renews_until == null || dateOnly(g.renews_until) >= onDate),
  );
}

/**
 * #4138: how many of a member's upcoming Pre-booked sessions of one service have
 * neither an available unit nor an expected renewal. `available` units go to the
 * earliest sessions first (the order `confirmPrebookings()` reserves in); a later
 * session counts only when no renewing source still grants on its date. `localDates`
 * are the sessions' gym-local dates, any order.
 */
export function unfundedPrebookingCount(
  localDates: string[],
  available: number,
  grants: Pick<ProfessionalServiceGrantRow, 'kind' | 'professional_service_id' | 'renews_until'>[],
  serviceId: number,
): number {
  let free = Math.max(0, Math.floor(available));
  let unfunded = 0;
  for (const date of [...localDates].sort()) {
    if (free > 0) { free -= 1; continue; }
    if (!replenishmentExpected(grants, serviceId, date)) unfunded += 1;
  }
  return unfunded;
}
