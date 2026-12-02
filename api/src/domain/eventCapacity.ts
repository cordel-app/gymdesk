/**
 * #3735 — the effective maximum capacity of an Activity occurrence (a Calendar
 * Event with an Activity Type), decided in one place.
 *
 * It is the lowest of the limits that apply to it:
 *   - the Activity's maximum: the occurrence's own `calendar_events.capacity`
 *     when it overrides it, else `activity_types.max_capacity` (the override
 *     rule every reader already applied as `COALESCE(ce.capacity, at.max_capacity)`);
 *   - the capacity of the selected Space (`spaces.capacity`), when one is selected;
 *   - the maximum of the Professional Service that delivers the occurrence
 *     (`calendar_events.professional_service_id` → `professional_services.max_capacity`),
 *     when it has one.
 *
 * An unset limit (no space, a service with no maximum) is unlimited and is left
 * out of the minimum, never read as zero. With no limit at all the answer is
 * `null`, exactly as the previous `COALESCE` answered it.
 */

export interface EventCapacityInputs {
  /** `calendar_events.capacity` — the occurrence's own override. */
  eventCapacity: number | null | undefined;
  /** `activity_types.max_capacity`. */
  activityCapacity: number | null | undefined;
  /** `spaces.capacity` of the occurrence's space, null when it has none. */
  spaceCapacity: number | null | undefined;
  /** `professional_services.max_capacity` of the delivering service, null when unlimited or none. */
  serviceCapacity: number | null | undefined;
}

const positive = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0;

export function effectiveEventCapacity(i: EventCapacityInputs): number | null {
  const activity = positive(i.eventCapacity) ? i.eventCapacity : positive(i.activityCapacity) ? i.activityCapacity : null;
  const limits = [activity, i.spaceCapacity, i.serviceCapacity].filter(positive);
  return limits.length === 0 ? null : Math.min(...limits);
}

/**
 * The SQL spelling of `effectiveEventCapacity()`, for a query that has the
 * occurrence as `ce` and its Activity Type as `at`. The space and the service
 * are correlated subqueries, so a caller adds no join. `LEAST()` answers NULL
 * when any argument is NULL, so each argument is a `COALESCE` of all three
 * limits led by a different one: an unset limit is skipped, never zero.
 */
export function effectiveEventCapacitySql(ce = 'ce', at = 'at'): string {
  const activity = `NULLIF(COALESCE(${ce}.capacity, ${at}.max_capacity), 0)`;
  const space = `(SELECT NULLIF(sp_cap.capacity, 0) FROM spaces sp_cap WHERE sp_cap.id = ${ce}.space_id)`;
  const service = `(SELECT NULLIF(ps_cap.max_capacity, 0) FROM professional_services ps_cap WHERE ps_cap.id = ${ce}.professional_service_id)`;
  return `LEAST(COALESCE(${activity}, ${space}, ${service}), COALESCE(${space}, ${activity}, ${service}), COALESCE(${service}, ${activity}, ${space}))`;
}
