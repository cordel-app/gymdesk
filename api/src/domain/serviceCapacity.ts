/**
 * #1984 stage 1 — the capacity of one Professional Service offered on an
 * occurrence, and what its occupancy means. Pure: the SQL half is
 * `api/src/api/service-capacity.ts`.
 *
 * The effective capacity is the Professional Service's own `max_capacity`
 * (#2499: the service is the single source of truth, nothing on an Activity or
 * an occurrence overrides it), capped by the event's own capacity, which stays
 * the ceiling; a service with no maximum takes the Activity's limit, capped by
 * the event. Since #4622 the event's capacity of an Activity occurrence offering
 * services ignores the Activity's capacity, so a service's places are
 * `min(max_capacity, Space capacity)`.
 * Occupancy is the `booked` rows that name the service: a booking counts once,
 * toward exactly one service, and never toward another's.
 */

export type ServiceOccupancyStatus = 'available' | 'incomplete' | 'full';

export interface ServiceCapacityInputs {
  serviceMax: number | null | undefined;
  /** The occurrence's effective capacity (`effectiveEventCapacitySql()`). */
  eventCapacity: number;
  /**
   * #4622: the Activity's own limit (`activityCapacitySql()`), the capacity of a
   * service with no maximum of its own. An occurrence offering services is no
   * longer capped by the Activity, so without it such a service would take
   * another service's larger limit.
   */
  fallbackMax?: number | null;
}

const positive = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0;

/**
 * The places one offered service holds on an occurrence. With #4622's event
 * capacity (Space, else the largest service limit, never the Activity's), a
 * service with a maximum gets `min(max_capacity, Space capacity)`; one without
 * keeps the Activity's limit, capped by the event as before.
 */
export function effectiveServiceCapacity({ serviceMax, eventCapacity, fallbackMax }: ServiceCapacityInputs): number {
  if (positive(serviceMax)) return Math.min(serviceMax, eventCapacity);
  if (positive(fallbackMax)) return Math.min(fallbackMax, eventCapacity);
  return eventCapacity;
}

/**
 * Available: nobody booked it. Incomplete: some places taken, not all. Full: all.
 * A one-place service is therefore never incomplete.
 */
export function serviceOccupancyStatus(occupied: number, capacity: number): ServiceOccupancyStatus {
  if (occupied >= capacity) return 'full';
  return occupied > 0 ? 'incomplete' : 'available';
}

export function isServiceFull(occupied: number, capacity: number): boolean {
  return occupied >= capacity;
}

/**
 * #4494 — an occurrence offering Professional Services is **Full** while any one
 * of its offered services is at its own capacity. The services are mutually
 * exclusive on an occurrence (#4388), so once the service holding places has none
 * left no other service can take a booking either. Occupancy is the
 * place-holding rows, `booked` and `pre_booked` alike (`loadServiceCapacityViews()`),
 * and a service blocked by another one is **not** itself full: it has room, it is
 * just not the service in use. An occurrence that offers no service is never full
 * by this rule (its own capacity decides).
 */
export function isAnyServiceFull(
  services: Iterable<{ capacity: number; occupied: number }> | null | undefined,
): boolean {
  for (const s of services ?? []) {
    if (Number(s.capacity) > 0 && isServiceFull(Number(s.occupied), Number(s.capacity))) return true;
  }
  return false;
}

export interface ServiceCapacityView {
  id: number;
  name: string;
  capacity: number;
  occupied: number;
  remaining: number;
  status: ServiceOccupancyStatus;
  /**
   * #4388: another service holds a place on the occurrence, so this one takes no
   * direct booking there (`remaining` 0, `status` full) whatever room it has.
   */
  blocked_by_other_service: boolean;
}

export function serviceCapacityView(
  service: { id: number; name: string },
  inputs: ServiceCapacityInputs,
  occupied: number,
  blockedByOtherService = false,
): ServiceCapacityView {
  const capacity = effectiveServiceCapacity(inputs);
  return {
    id: Number(service.id),
    name: service.name,
    capacity,
    occupied,
    remaining: blockedByOtherService ? 0 : Math.max(0, capacity - occupied),
    status: blockedByOtherService ? 'full' : serviceOccupancyStatus(occupied, capacity),
    blocked_by_other_service: blockedByOtherService,
  };
}

/**
 * #4388 — the Professional Services offered on one occurrence are mutually
 * exclusive: while any place-holding booking names a service, no booking under a
 * different service may hold a place there, whatever room that other service or
 * the event has left. `occupyingServiceIds` are the services the occurrence's
 * `booked`/`pre_booked` rows name (a booking that names no service occupies
 * none). A request that names no service is never blocked by this rule, and a
 * request for the occupying service is judged by capacity alone.
 */
export function isBlockedByOtherService(
  occupyingServiceIds: Iterable<number>,
  chosenServiceId: number | null | undefined,
): boolean {
  if (chosenServiceId == null) return false;
  for (const id of occupyingServiceIds) {
    if (Number(id) !== Number(chosenServiceId)) return true;
  }
  return false;
}

/**
 * #4877 — the Professional Service an occurrence's bookings already use: the first
 * booking fixes it and it stays while anyone holds a place under it, so staff
 * adding someone later are not asked again. `null` when no booking holds a place
 * (the service is released) or, on rows older than #4388, when several are in use.
 */
export function serviceInUse(occupyingServiceIds: Iterable<number>): number | null {
  const ids = new Set([...occupyingServiceIds].map(Number));
  return ids.size === 1 ? [...ids][0] : null;
}
