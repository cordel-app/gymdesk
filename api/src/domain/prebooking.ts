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

export type BookingEntitlementState = 'booked' | 'pre_booked';

/** A booked row's entitlement state, as every reader reports it (`null` for any other status). */
export function bookingEntitlementState(row: { status: string; prebooked_at: unknown }): BookingEntitlementState | null {
  if (row.status !== 'booked') return null;
  return row.prebooked_at == null ? 'booked' : 'pre_booked';
}
