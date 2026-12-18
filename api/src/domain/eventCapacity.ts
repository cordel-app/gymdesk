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
 *
 * #4622 — an **Activity** occurrence that offers Professional Services (its own
 * list or its Activity's) is not limited by the Activity's (Public Event)
 * capacity, Public or Private alike: each offered service holds
 * `min(service max_capacity, Space capacity)` places (`effectiveServiceCapacity()`),
 * and the occurrence the largest of those (`offeredServicesCapacitySql()`). An
 * unset Space is no limit; a service with no maximum keeps the Activity's limit,
 * as before. An occurrence offering no service keeps the rule above.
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
  /**
   * #4622: the `max_capacity` of each Professional Service an **Activity**
   * occurrence offers (null for one with no maximum). When given and non-empty
   * the Activity's capacity is no limit: the answer is the largest service limit
   * (a service with no maximum counting as the Activity's), capped by the Space.
   */
  offeredServiceMaxes?: Array<number | null | undefined>;
}

const positive = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n > 0;

export function effectiveEventCapacity(i: EventCapacityInputs): number | null {
  if (i.offeredServiceMaxes && i.offeredServiceMaxes.length > 0) {
    const fallback = positive(i.eventCapacity) ? i.eventCapacity : positive(i.activityCapacity) ? i.activityCapacity : null;
    const each = i.offeredServiceMaxes.map((m) => (positive(m) ? m : fallback)).filter(positive);
    if (each.length > 0) {
      const offered = Math.max(...each);
      return positive(i.spaceCapacity) ? Math.min(i.spaceCapacity, offered) : offered;
    }
  }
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
  const activity = activityCapacitySql(ce, at);
  const space = `(SELECT NULLIF(sp_cap.capacity, 0) FROM spaces sp_cap WHERE sp_cap.id = ${ce}.space_id)`;
  const primary = `(SELECT NULLIF(ps_cap.max_capacity, 0) FROM professional_services ps_cap WHERE ps_cap.id = ${ce}.professional_service_id)`;
  const service = `(CASE WHEN ${ce}.activity_type_id IS NULL AND ${ce}.eligible_services_override = 1
                         THEN ${adHocServiceCapacitySql(ce)} ELSE ${primary} END)`;
  const offered = offeredServicesCapacitySql(ce, at);
  return `(CASE WHEN ${offered} IS NOT NULL
                THEN LEAST(COALESCE(${space}, ${offered}), ${offered})
                ELSE LEAST(COALESCE(${activity}, ${space}, ${service}), COALESCE(${space}, ${activity}, ${service}), COALESCE(${service}, ${activity}, ${space})) END)`;
}

/**
 * The Activity's own limit of an occurrence: its `calendar_events.capacity`
 * override, else `activity_types.max_capacity` (an ad-hoc event's own
 * capacity), NULL when unset. #4622: it is also the capacity of an offered
 * Professional Service that has no maximum of its own (`fallbackMax`).
 */
export function activityCapacitySql(ce = 'ce', at = 'at'): string {
  return `NULLIF(COALESCE(${ce}.capacity, ${at}.max_capacity), 0)`;
}

/**
 * #4622 — the service limit of an **Activity** occurrence that offers
 * Professional Services (its own list when `eligible_services_override` is set,
 * else its Activity's; soft-deleted services left out) — an Activity that
 * requires Professional Services, or a Private one whose occurrence lists its
 * own. A Public Event Activity (`public_event = 1`) books without a service
 * (`resolveActivityTypeEligibility()`), so it offers none and keeps its
 * capacity whatever list it holds. The answer is the largest effective
 * maximum among them, where a service with no maximum counts as the Activity's
 * own limit. NULL when the occurrence has no Activity or offers no service, so
 * the caller keeps the #3735 rule. The Activity's (Public Event) capacity is
 * then no limit of the event: each service is held to
 * `min(its max_capacity, the Space's capacity)` by `effectiveServiceCapacity()`,
 * and the event to the largest of those, because the services are mutually
 * exclusive on an occurrence (#4388).
 */
export function offeredServicesCapacitySql(ce = 'ce', at = 'at'): string {
  const activity = activityCapacitySql(ce, at);
  return `(CASE WHEN ${ce}.activity_type_id IS NULL OR ${at}.public_event <> 0 THEN NULL
                WHEN ${ce}.eligible_services_override = 1 THEN
                  (SELECT MAX(COALESCE(NULLIF(ps_of.max_capacity, 0), ${activity}))
                     FROM calendar_event_eligible_professional_services ceeps_of
                     JOIN professional_services ps_of ON ps_of.id = ceeps_of.professional_service_id AND ps_of.deleted_at IS NULL
                    WHERE ceeps_of.calendar_event_id = ${ce}.id)
                ELSE
                  (SELECT MAX(COALESCE(NULLIF(ps_oi.max_capacity, 0), ${activity}))
                     FROM activity_type_eligible_professional_services ateps_oi
                     JOIN professional_services ps_oi ON ps_oi.id = ateps_oi.professional_service_id AND ps_oi.deleted_at IS NULL
                    WHERE ateps_oi.activity_type_id = ${ce}.activity_type_id AND ateps_oi.gym_id = ${ce}.gym_id)
           END)`;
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
