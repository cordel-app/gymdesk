/**
 * #1984 stage 1 — the capacity of one Professional Service offered on an
 * occurrence, and what its occupancy means. Pure: the SQL half is
 * `api/src/api/service-capacity.ts`.
 *
 * The effective capacity is the Professional Service's own `max_capacity`
 * (#2499: the service is the single source of truth, nothing on an Activity or
 * an occurrence overrides it), capped by the event's own capacity, which stays
 * the ceiling; a service with no maximum takes the event's capacity.
 * Occupancy is the `booked` rows that name the service: a booking counts once,
 * toward exactly one service, and never toward another's.
 */

export type ServiceOccupancyStatus = 'available' | 'incomplete' | 'full';

export interface ServiceCapacityInputs {
  serviceMax: number | null | undefined;
  eventCapacity: number;
}

const positive = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0;

export function effectiveServiceCapacity({ serviceMax, eventCapacity }: ServiceCapacityInputs): number {
  if (positive(serviceMax)) return Math.min(serviceMax, eventCapacity);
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
