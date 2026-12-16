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
 *
 * #4496 — an ad-hoc Calendar Event (no Activity Type) takes the same minimum.
 * Its first limit is its own `calendar_events.capacity`; a missing Activity is
 * no limit, never zero. When it lists Professional Services of its own
 * (`eligible_services_override`), its service limit is the **largest** maximum
 * among them (`adHocServiceCapacitySql()`), not only the first service's: the
 * services are mutually exclusive on an occurrence (#4388), so the event has to
 * fit whichever one is in use, and each service is still held to its own maximum
 * by `effectiveServiceCapacity()`.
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
  const primary = `(SELECT NULLIF(ps_cap.max_capacity, 0) FROM professional_services ps_cap WHERE ps_cap.id = ${ce}.professional_service_id)`;
  const service = `(CASE WHEN ${ce}.activity_type_id IS NULL AND ${ce}.eligible_services_override = 1
                         THEN ${adHocServiceCapacitySql(ce)} ELSE ${primary} END)`;
  return `LEAST(COALESCE(${activity}, ${space}, ${service}), COALESCE(${space}, ${activity}, ${service}), COALESCE(${service}, ${activity}, ${space}))`;
}

/**
 * #4496 — the service limit of an ad-hoc event that lists its own Professional
 * Services: the largest positive `max_capacity` among the listed services that
 * are not soft-deleted, NULL when none has one. A caller passes the occurrence
 * alias; the query needs no join.
 */
export function adHocServiceCapacitySql(ce = 'ce'): string {
  return `(SELECT MAX(NULLIF(ps_ah.max_capacity, 0))
             FROM calendar_event_eligible_professional_services ceeps_ah
             JOIN professional_services ps_ah ON ps_ah.id = ceeps_ah.professional_service_id AND ps_ah.deleted_at IS NULL
            WHERE ceeps_ah.calendar_event_id = ${ce}.id)`;
}
