import type { ProfessionalServiceGrantKind, ProfessionalServiceGrantRow } from './memberProfessionalServices';

/**
 * #3648 stage 1: what a **Pre-booked** session is, decided in one place.
 *
 * A staff-booked recurring slot whose Professional Service has no available unit
 * is still taken — it holds the place in the calendar — when the member holds a
 * source that grants that service again over time. Such a booking is stored as
 * an ordinary `booked` row with `prebooked_at` set and no reservation; it is
 * **Booked** once a unit is reserved for it (`api/src/api/prebookings.ts`).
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

export type BookingEntitlementState = 'booked' | 'pre_booked';

/** A booked row's entitlement state, as every reader reports it (`null` for any other status). */
export function bookingEntitlementState(row: { status: string; prebooked_at: unknown }): BookingEntitlementState | null {
  if (row.status !== 'booked') return null;
  return row.prebooked_at == null ? 'booked' : 'pre_booked';
}

/**
 * #3648 stage 3: `bookingEntitlementState()` spelled in SQL over a
 * `calendar_event_bookings` alias, so every read that reports `entitlement_state`
 * (the staff bookings list, a Member's Bookings tab) asks the one rule.
 */
export function bookingEntitlementStateSql(alias: string): string {
  return `CASE WHEN ${alias}.status <> 'booked' THEN NULL
              WHEN ${alias}.prebooked_at IS NULL THEN 'booked' ELSE 'pre_booked' END`;
}
