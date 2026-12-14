import { effectiveEventCapacitySql } from '../domain/eventCapacity';
import { localizeCatalogueNames } from './catalogue-names';
import { Router } from 'express';
import { DateTime } from 'luxon';
import { db, Tx } from '../infra/db';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { recordAudit } from '../infra/audit';
import { resolveRequestActor } from '../domain/auditActor';
import { type MemberProfessionalService, loadMemberProfessionalServiceGrants, loadPlanSessionAllowanceLines, resolveMemberProfessionalServices } from '../domain/memberProfessionalServices';
import { bookingHorizonEndDate, expectsRenewedCredit, isWithinBookingHorizon, renewingServices, servicesWithoutBalance } from '../domain/prebooking';
import { loadServiceBalanceViews } from './service-reservation';
import { defaultRuleMemberIds, type RegularServiceSource } from '../domain/scheduleEntries';
import { weeklyAllowanceByService } from '../domain/weeklySlotAllowance';
import { resolveActivityTypeEligibility } from './activity-eligibility';
import { bookMemberOnSession } from './bookings';
import { ownerFamilyMemberIds } from './owner-family';
import { PLACE_HOLDING_STATUSES_SQL } from '../domain/bookingStatus';
import {
  BookingResult,
  SlotIdentity,
  SlotOccurrenceRow,
  SlotRunReport,
  WeeklySlotDay,
  parseSlotIdentities,
  RECURRING_SLOT_WINDOW_MONTHS,
  planSlotBookings,
  chronologicalOccurrences,
  projectWeeklySlots,
  familyScheduleDays,
  withDateBookedMembers,
  type SlotDateBookedMember,
  slotIdentityKey,
  occurrenceServiceKey,
} from '../domain/personalTrainingSlots';

/**
 * #647 stages 2–3: the Member's recurring Personal Training slots.
 *
 *   GET  /members/:memberId/personal-training-slots             the Mon–Sun grid
 *   PUT  /members/:memberId/personal-training-slots/selections  replace the stored weekly pattern
 *   POST /members/:memberId/personal-training-slots/book        book the window for it
 *
 * The grid answers "which recurring Personal Training slots could this Member
 * take?" over a rolling 2-month window. The eligibility rule is the ticket's:
 * an occurrence counts once per service of its effective eligible-service list
 * (#3895 stage 1: the occurrence's own list or its Activity's, else the service
 * delivering it) that is one of the Professional Services the Member
 * holds sessions for — the list `GET /members/:memberId/professional-services`
 * serves, reused here rather than recomputed. On top of that, the Activity
 * Type must be one the Member's plan may book (#481), which is asked through
 * `isActivityTypeEligibleForMember()` so this projection and
 * `bookMemberOnSession` cannot drift apart.
 *
 * Stage 3 adds the two writes. A *selection* is a weekly pattern
 * (`member_recurring_slots`, migration 169), not a list of dates — per the
 * issue thread's Q3 answer — and Book resolves it against the very same
 * projection the grid is drawn from, then puts every free date through
 * `bookMemberOnSession`. Nothing here re-implements a booking rule: capacity,
 * waitlist mode, #481 eligibility and package-credit debiting all happen
 * inside that call, under its `FOR UPDATE` lock, one occurrence at a time.
 *
 * The grouping and the per-date reasons live in
 * `domain/personalTrainingSlots.ts`; this file loads rows, stores selections
 * and drives the booking path.
 *
 * #3090 stage 4: the GET also reports, per Professional Service, the sessions per
 * week the member's own plans include (`included_per_week`,
 * `domain/weeklySlotAllowance.ts`). It is information for a warning; no write
 * route reads it.
 */
export const memberPersonalTrainingSlotsRouter = Router({ mergeParams: true });

// #4392: a Professional Service is named in the viewer's profile language (#4386's rule); only the
// service's own name fields, so an Activity, a Center or a Member sharing its name is untouched.
memberPersonalTrainingSlotsRouter.use(localizeCatalogueNames({
  kinds: ['service'], fields: ['name', 'professional_service_name'], alsoStatuses: [409],
}));


/** One stored row of `member_recurring_slots`, as the selection reads return it. */
export interface StoredSelection extends SlotIdentity {
  id: number;
}

/**
 * #3895 stage 1: the Professional Services an occurrence is offered under — its
 * effective eligible-service list, the rule `loadRequiredServices()` applies to a
 * booking (#980 stage 3): the occurrence's own rows when
 * `eligible_services_override = 1`, else its Activity Type's. An occurrence whose
 * effective list is empty (an open activity) is offered under the service that
 * delivers it (`calendar_events.professional_service_id`), the pre-#3895 key, so
 * such slots keep their identity. A soft-deleted service is not offered.
 *
 * One row per (occurrence, service), as a derived table over `ce`.
 */
const OCCURRENCE_SERVICES_SQL = `(
  SELECT ce1.id AS event_id, ateps.professional_service_id AS service_id
    FROM calendar_events ce1
    JOIN activity_type_eligible_professional_services ateps
      ON ateps.activity_type_id = ce1.activity_type_id AND ateps.gym_id = ce1.gym_id
   WHERE ce1.gym_id = ? AND ce1.eligible_services_override = 0
  UNION
  SELECT ceeps.calendar_event_id AS event_id, ceeps.professional_service_id AS service_id
    FROM calendar_event_eligible_professional_services ceeps
    JOIN calendar_events ce2 ON ce2.id = ceeps.calendar_event_id AND ce2.gym_id = ceeps.gym_id
   WHERE ceeps.gym_id = ? AND ce2.eligible_services_override = 1
  UNION
  SELECT ce3.id AS event_id, ce3.professional_service_id AS service_id
    FROM calendar_events ce3
   WHERE ce3.gym_id = ? AND ce3.professional_service_id IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM activity_type_eligible_professional_services a4
         JOIN professional_services p4 ON p4.id = a4.professional_service_id AND p4.deleted_at IS NULL
        WHERE ce3.eligible_services_override = 0
          AND a4.activity_type_id = ce3.activity_type_id AND a4.gym_id = ce3.gym_id)
     AND NOT EXISTS (
       SELECT 1 FROM calendar_event_eligible_professional_services c4
         JOIN professional_services p5 ON p5.id = c4.professional_service_id AND p5.deleted_at IS NULL
        WHERE ce3.eligible_services_override = 1
          AND c4.calendar_event_id = ce3.id AND c4.gym_id = ce3.gym_id)
)`;

/**
 * Candidate occurrences: every future `calendar_events` row in the window, once
 * per effective Professional Service (`OCCURRENCE_SERVICES_SQL`) the Member holds.
 *
 * #3895 stage 1: an occurrence is matched through its effective eligible-service
 * list, never through `calendar_events.professional_service_id` alone — an
 * Activity-generated occurrence carries NULL there while inheriting its Activity's
 * list, and was dropped before the eligibility check could read it. A multi-service
 * occurrence yields one row per matching service, each with that service's own
 * places (`service_capacity`, `service_booked_count`, `domain/serviceCapacity.ts`'s
 * rule: the service's maximum capped by the event's capacity).
 *
 * The INNER JOIN to `activity_types` is also the "this is a bookable session,
 * not a plain calendar entry" filter (`activity_type_id IS NOT NULL`), the
 * same partition `calendar-events.ts` relies on — `bookMemberOnSession` joins
 * `activity_types` too, so an occurrence without one could never be booked.
 *
 * Cancelled and completed occurrences are loaded on purpose: the projection
 * reports them as unavailable dates of an otherwise real slot, which is what
 * makes "7 of 9 dates" possible instead of a silently shorter list.
 *
 * Centers are read but not filtered on: the same activity at the same local
 * time in two centers is two slots the Member picks between (the center is
 * part of the projection's slot key), and which centers a Member may attend is
 * a booking-path question this read does not pre-empt.
 */
async function loadCandidateOccurrences(
  gymId: string,
  memberId: number,
  serviceIds: number[],
  fromUtc: string,
  toUtc: string,
): Promise<SlotOccurrenceRow[]> {
  if (serviceIds.length === 0) return [];
  const marks = serviceIds.map(() => '?').join(',');
  const eventCapacity = effectiveEventCapacitySql();
  const { rows } = await db.query<SlotOccurrenceRow>(
    `SELECT ce.id                        AS calendar_event_id,
            ce.starts_at,
            ce.ends_at,
            ce.status,
            ce.activity_type_id,
            at.name                      AS activity_type_name,
            ps.id                        AS professional_service_id,
            ps.name                      AS professional_service_name,
            ce.center_id,
            c.name                       AS center_name,
            ${eventCapacity} AS effective_capacity,
            (SELECT COUNT(*) FROM calendar_event_bookings ceb
              WHERE ceb.calendar_event_id = ce.id AND ceb.status IN ('booked','pre_booked')) AS booked_count,
            ps.max_capacity              AS service_max_capacity,
            (SELECT COUNT(*) FROM calendar_event_bookings cebs
              WHERE cebs.calendar_event_id = ce.id AND cebs.status IN ('booked','pre_booked')
                AND cebs.professional_service_id = ps.id) AS service_booked_count,
            (SELECT COUNT(*) FROM calendar_event_bookings cebo
              WHERE cebo.calendar_event_id = ce.id AND cebo.status IN ('booked','pre_booked')
                AND cebo.professional_service_id IS NOT NULL
                AND cebo.professional_service_id <> ps.id) AS other_service_booked_count,
            EXISTS (SELECT 1 FROM calendar_event_bookings ceb2
                     WHERE ceb2.calendar_event_id = ce.id AND ceb2.member_id = ?
                       AND ceb2.status IN ('booked','pre_booked','waitlisted')) AS member_booked,
            EXISTS (SELECT 1 FROM calendar_event_bookings ceb3
                     WHERE ceb3.calendar_event_id = ce.id AND ceb3.member_id = ?
                       AND ceb3.status = 'pre_booked') AS member_prebooked,
            -- #3761: a cancellation by a person (the Member, or staff removing them)
            -- keeps the recurring job off this date; a Pre-booked session the system
            -- released (#3648) does not, since nobody chose to give the date up.
            EXISTS (SELECT 1 FROM calendar_event_bookings ceb4
                     WHERE ceb4.calendar_event_id = ce.id AND ceb4.member_id = ?
                       AND ceb4.status = 'cancelled' AND ceb4.prebooking_released_at IS NULL) AS member_cancelled
     FROM calendar_events ce
     JOIN activity_types at ON at.id = ce.activity_type_id
     JOIN ${OCCURRENCE_SERVICES_SQL} es ON es.event_id = ce.id
     JOIN professional_services ps ON ps.id = es.service_id AND ps.deleted_at IS NULL
     LEFT JOIN centers c ON c.id = ce.center_id
     WHERE ce.gym_id = ?
       AND ce.deleted_at IS NULL
       AND ps.id IN (${marks})
       AND ce.starts_at >= ? AND ce.starts_at < ?
     ORDER BY ce.starts_at ASC, ps.id ASC`,
    [memberId, memberId, memberId, gymId, gymId, gymId, gymId, ...serviceIds, fromUtc, toUtc],
  );
  return rows;
}

/**
 * The Member's stored weekly patterns.
 *
 * `start_time`/`end_time` come back from MySQL as `HH:MM:SS` strings (mysql2
 * does not map TIME onto a JS type), so they are trimmed to the `HH:MM` the
 * projection groups on — otherwise no selection would ever match a slot.
 */
export async function loadSelections(gymId: string, memberId: number): Promise<StoredSelection[]> {
  // `iso_weekday` is named for its base (1=Mon … 7=Sun, luxon's numbering)
  // because the rest of the schema counts weekdays 0=Sun … 6=Sat — see
  // migration 169. The API speaks ISO throughout, so it is aliased back to the
  // `weekday` the grid and the request bodies use.
  const { rows } = await db.query<StoredSelection & { start_time: string; end_time: string }>(
    `SELECT id, iso_weekday AS weekday, start_time, end_time, activity_type_id,
            professional_service_id, center_id
       FROM member_recurring_slots
      WHERE gym_id = ? AND member_id = ?
      ORDER BY iso_weekday ASC, start_time ASC, id ASC`,
    [gymId, memberId],
  );
  return rows.map((r) => ({
    ...r,
    weekday: Number(r.weekday),
    start_time: String(r.start_time).slice(0, 5),
    end_time: String(r.end_time).slice(0, 5),
    center_id: r.center_id == null ? null : Number(r.center_id),
  }));
}

/**
 * #4093: the slot identities any member of `memberId`'s family holds in their
 * stored weekly pattern, keyed as `slotIdentityKey()` keys them.
 */
async function loadFamilySlotKeys(gymId: string, memberId: number): Promise<Set<string>> {
  const familyIds = await ownerFamilyMemberIds(db, gymId, memberId);
  const marks = familyIds.map(() => '?').join(',');
  const { rows } = await db.query<{ weekday: number; start_time: string; end_time: string; activity_type_id: number; professional_service_id: number; center_id: number | null }>(
    `SELECT iso_weekday AS weekday, start_time, end_time, activity_type_id,
            professional_service_id, center_id
       FROM member_recurring_slots
      WHERE gym_id = ? AND member_id IN (${marks})`,
    [gymId, ...familyIds],
  );
  return new Set(rows.map((r) => slotIdentityKey({
    weekday: Number(r.weekday),
    start_time: String(r.start_time).slice(0, 5),
    end_time: String(r.end_time).slice(0, 5),
    activity_type_id: Number(r.activity_type_id),
    professional_service_id: Number(r.professional_service_id),
    center_id: r.center_id == null ? null : Number(r.center_id),
  })));
}

/**
 * #4209: per occurrence of the family schedule, the family members who hold a
 * place on it (Booked or Pre-booked), ordered by name.
 */
async function loadFamilyBookingsByEvent(
  gymId: string,
  memberId: number,
  days: WeeklySlotDay[],
): Promise<Map<number, SlotDateBookedMember[]>> {
  const eventIds = [...new Set(days.flatMap((d) => d.slots.flatMap((s) => s.dates
    .map((x) => x.calendar_event_id)
    .filter((id): id is number => id != null))))];
  const byEvent = new Map<number, SlotDateBookedMember[]>();
  if (eventIds.length === 0) return byEvent;
  const familyIds = await ownerFamilyMemberIds(db, gymId, memberId);
  const { rows } = await db.query<{ calendar_event_id: number; member_id: number; name: string | null }>(
    `SELECT ceb.calendar_event_id, m.id AS member_id, m.name
       FROM calendar_event_bookings ceb
       JOIN members m ON m.id = ceb.member_id AND m.gym_id = ceb.gym_id AND m.deleted_at IS NULL
      WHERE ceb.gym_id = ?
        AND ceb.status IN ${PLACE_HOLDING_STATUSES_SQL}
        AND ceb.member_id IN (${familyIds.map(() => '?').join(',')})
        AND ceb.calendar_event_id IN (${eventIds.map(() => '?').join(',')})
      ORDER BY m.name ASC, m.id ASC`,
    [gymId, ...familyIds, ...eventIds],
  );
  for (const r of rows) {
    const eventId = Number(r.calendar_event_id);
    const name = String(r.name ?? '').trim();
    const list = byEvent.get(eventId) ?? [];
    if (!list.some((m) => m.member_id === Number(r.member_id))) {
      list.push({ member_id: Number(r.member_id), name });
    }
    byEvent.set(eventId, list);
  }
  return byEvent;
}

/**
 * Everything the grid needs, in the gym's timezone. Shared by all three routes
 * and by stage 4's nightly job.
 */
async function loadGymTimezone(gymId: string): Promise<string> {
  const { rows } = await db.query<{ timezone: string }>('SELECT timezone FROM gyms WHERE id = ?', [gymId]);
  return rows[0]?.timezone ?? 'Europe/Madrid';
}

export async function loadProjection(gymId: string, memberId: number, selections: SlotIdentity[]) {
  // The grid is drawn in gym-local time — the same conversion
  // `materializeScheduleRule` used to write the occurrences.
  const timezone = await loadGymTimezone(gymId);

  const from = DateTime.utc().setZone(timezone);
  const to = from.plus({ months: RECURRING_SLOT_WINDOW_MONTHS });

  const balances = await resolveMemberProfessionalServices(gymId, memberId);
  // #3648 stage 2: a service the member holds a renewing source of (a plan Session
  // Benefit, a recurring Product line) is offered even at a zero balance, because a
  // slot booked on it is Pre-booked until the renewed unit arrives. It is listed
  // with the balance it really has (0).
  const grants = await loadMemberProfessionalServiceGrants(gymId, memberId);
  const services = [
    ...balances,
    ...renewingServices(grants)
      .filter((r) => !balances.some((b) => b.professional_service_id === r.professional_service_id))
      .map((r) => ({ professional_service_id: r.professional_service_id, name: r.name, sessions: 0, sources: [] as MemberProfessionalService['sources'] })),
  ];
  const occurrences = await loadCandidateOccurrences(
    gymId,
    memberId,
    services.map((s) => s.professional_service_id),
    from.toUTC().toFormat('yyyy-MM-dd HH:mm:ss'),
    to.toUTC().toFormat('yyyy-MM-dd HH:mm:ss'),
  );

  // One eligibility question per occurrence (#980 stage 3: an occurrence may
  // carry Eligible Professional Services of its own), over the balances
  // loaded once above — the same rule `bookMemberOnSession` applies, asked
  // through the same function rather than re-implemented.
  //
  // #3895 stage 1: the question is per (occurrence, service) row — a row is offered
  // only when booking it under that service would pass the gate: the service is one
  // the gate matches the member's balance against, or (nothing matched) the member
  // holds a renewing source of it (#3648's Pre-booked exception). An occurrence the
  // gate requires nothing for is offered under the service delivering it.
  const decisions = new Map<number, Promise<{ eligible: boolean; required: number[]; matched: number[] }>>();
  const decide = (o: SlotOccurrenceRow) => {
    let d = decisions.get(o.calendar_event_id);
    if (!d) {
      d = resolveActivityTypeEligibility(db, gymId, memberId, o.activity_type_id, {
        calendarEventId: o.calendar_event_id,
        memberServices: balances,
      }).then((r) => ({
        eligible: r.eligible,
        required: r.required.map((x) => Number(x.id)),
        matched: r.matched.map((m) => Number(m.professional_service_id)),
      }));
      decisions.set(o.calendar_event_id, d);
    }
    return d;
  };
  const eligibility = await Promise.all(
    occurrences.map(async (o) => {
      const decision = await decide(o);
      const serviceId = Number(o.professional_service_id);
      if (decision.required.length === 0) return decision.eligible;
      if (decision.eligible) return decision.matched.includes(serviceId);
      // #3648 stage 2: the gate's own Pre-booked exception, asked of the same grants.
      return decision.required.includes(serviceId) && expectsRenewedCredit(grants, [serviceId]);
    }),
  );
  const eligibleRows = new Set(occurrences.filter((_, i) => eligibility[i]).map(occurrenceServiceKey));

  const days: WeeklySlotDay[] = projectWeeklySlots({
    timezone,
    from,
    to,
    occurrences,
    eligibleRows,
    selectedKeys: new Set(selections.map(slotIdentityKey)),
  });

  return {
    timezone,
    window: { from: from.toFormat('yyyy-MM-dd'), to: to.toFormat('yyyy-MM-dd'), months: RECURRING_SLOT_WINDOW_MONTHS },
    services,
    days,
  };
}

/**
 * A stored selection as the API reports it: its identity, plus whether the
 * grid still offers it.
 *
 * `matched: false` is the §5 case — the Member no longer holds the
 * Professional Service, or their plan stopped being eligible for the Activity
 * Type. The row is kept (the entitlement may come back, and deleting it would
 * silently lose the Member's choice) but nothing new is booked for it.
 */
function describeSelections(selections: StoredSelection[], days: WeeklySlotDay[]) {
  const offered = new Set<string>();
  for (const day of days) for (const slot of day.slots) offered.add(slotIdentityKey(slot));
  return selections.map((s) => ({ ...s, matched: offered.has(slotIdentityKey(s)) }));
}

/**
 * #3090 stage 11: the members `+ Add Schedule Rule` ticks by default per
 * Professional Service. The regular sources are the wallet's renewing grants
 * (plan Session Benefit lines and recurring Product lines, the Pre-booking rule's
 * kinds): a plan line is grouped by its assignment's anchor and is for the member
 * holding it; a Product line is for the member it was bought for, else its owner.
 * `defaultRuleMemberIds()` picks the first source; nothing is stored.
 */
async function loadDefaultRuleMembers(gymId: string, memberId: number): Promise<Map<number, number[]>> {
  const grants = await loadMemberProfessionalServiceGrants(gymId, memberId);
  const planLines = grants.filter((g) => g.kind === 'plan_session');
  const productLines = grants.filter((g) => g.kind === 'membership_service');
  const sources: RegularServiceSource[] = [];
  if (planLines.length > 0) {
    const ids = [...new Set(planLines.map((g) => Number(g.reference_id)))];
    const { rows } = await db.query<{ id: number; anchor: number | null }>(
      `SELECT umss.id, pa.anchor_plan_snapshot_id AS anchor
         FROM plan_session_snapshots umss
         JOIN plan_snapshots pa ON pa.id = umss.plan_snapshot_id AND pa.gym_id = umss.gym_id
        WHERE umss.gym_id = ? AND umss.id IN (${ids.map(() => '?').join(', ')})`,
      [gymId, ...ids],
    );
    const anchorOf = new Map(rows.map((r) => [Number(r.id), Number(r.anchor ?? r.id)]));
    for (const g of planLines) {
      if (g.holder_member_id == null) continue;
      sources.push({
        professional_service_id: Number(g.professional_service_id),
        kind: 'plan',
        source_id: anchorOf.get(Number(g.reference_id)) ?? Number(g.reference_id),
        member_id: Number(g.holder_member_id),
      });
    }
  }
  if (productLines.length > 0) {
    const ids = [...new Set(productLines.map((g) => Number(g.reference_id)))];
    const { rows } = await db.query<{ source_id: number; assigned_member_id: number | null }>(
      `SELECT source_id, assigned_member_id FROM product_periodical_snapshots
        WHERE gym_id = ? AND source_id IN (${ids.map(() => '?').join(', ')})`,
      [gymId, ...ids],
    );
    const assignee = new Map(rows.map((r) => [Number(r.source_id), r.assigned_member_id]));
    for (const g of productLines) {
      const member = assignee.get(Number(g.reference_id)) ?? g.holder_member_id;
      if (member == null) continue;
      sources.push({
        professional_service_id: Number(g.professional_service_id),
        kind: 'product',
        source_id: Number(g.reference_id),
        member_id: Number(member),
      });
    }
  }
  return defaultRuleMemberIds(sources);
}

/** #3895 stage 3: `booking_type` and `min_participants` of the given services. */
async function loadParticipantRequirements(gymId: string, serviceIds: number[]) {
  const out = new Map<number, { booking_type: string | null; min_participants: number | null }>();
  if (serviceIds.length === 0) return out;
  const { rows } = await db.query<{ id: number; booking_type: string | null; min_participants: number | null }>(
    `SELECT id, booking_type, min_participants FROM professional_services
      WHERE (gym_id IS NULL OR gym_id = ?) AND id IN (${serviceIds.map(() => '?').join(',')})`,
    [gymId, ...serviceIds],
  );
  for (const r of rows) {
    out.set(Number(r.id), { booking_type: r.booking_type, min_participants: r.min_participants == null ? null : Number(r.min_participants) });
  }
  return out;
}

/** 404s a member that is not this gym's, or is soft-deleted. */
async function findMember(gymId: string, memberId: number): Promise<boolean> {
  const { rows } = await db.query(
    'SELECT id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [memberId, gymId],
  );
  return rows.length > 0;
}

function parseMemberId(req: { params: unknown }): number | null {
  const memberId = parseInt((req.params as { memberId: string }).memberId, 10);
  return Number.isInteger(memberId) && memberId > 0 ? memberId : null;
}

memberPersonalTrainingSlotsRouter.get('/', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = parseMemberId(req);
  if (memberId === null) return res.status(400).json({ error: 'memberId must be a positive integer' });

  try {
    if (!(await findMember(gymId, memberId))) return res.status(404).json({ error: 'Member not found' });

    const selections = await loadSelections(gymId, memberId);
    const { timezone, window, services, days } = await loadProjection(gymId, memberId, selections);
    // #3090 stage 4: what the member's own plans include per week, per service. The
    // grid warns when the selected weekly slots exceed it; nothing is refused.
    const includedPerWeek = weeklyAllowanceByService(await loadPlanSessionAllowanceLines(gymId, memberId));
    const defaultMembers = await loadDefaultRuleMembers(gymId, memberId);
    // #3895 stage 3: each service's participant requirement, which the rule
    // picker's Search button mirrors (`participantRequirementMet()`).
    const requirement = await loadParticipantRequirements(gymId, services.map((s) => s.professional_service_id));

    res.json({
      timezone,
      window,
      // Echoed so the view can say which services made a slot eligible, and
      // explain an empty grid ("this Member holds no session services").
      professional_services: services.map((s) => ({
        professional_service_id: s.professional_service_id,
        name: s.name,
        sessions: s.sessions,
        // `null`: no renewing plan allowance for this service, so nothing to compare against.
        included_per_week: includedPerWeek.get(s.professional_service_id) ?? null,
        // #3090 stage 11: who `+ Add Schedule Rule` ticks by default (the first plan providing it).
        default_member_ids: defaultMembers.get(s.professional_service_id) ?? [],
        booking_type: requirement.get(s.professional_service_id)?.booking_type ?? null,
        min_participants: requirement.get(s.professional_service_id)?.min_participants ?? null,
      })),
      selections: describeSelections(selections, days),
      // What the member could take: the availability `+ Add Schedule Rule` offers.
      days,
      // #4093: what the family holds — the Professional Services Schedule grid.
      // #4209: each date names the family members holding a place on it.
      schedule_days: await (async () => {
        const scheduleDays = familyScheduleDays(days, await loadFamilySlotKeys(gymId, memberId));
        return withDateBookedMembers(scheduleDays, await loadFamilyBookingsByEvent(gymId, memberId, scheduleDays));
      })(),
    });
  } catch (err) { next(err); }
});

/**
 * Replace the Member's stored weekly pattern (§2).
 *
 * A full replace, not a patch: the grid hands back every box that is ticked,
 * which makes select and deselect the same request and leaves no room for a
 * half-applied change. Rows that survive the replace keep their `id` and
 * `created_at`, so re-sending an unchanged selection is a no-op rather than a
 * churn of delete/insert.
 *
 * Every submitted identity must be a slot the grid currently offers — a
 * selection the projection would not produce could never be booked, and
 * storing it would be an invitation to invent occurrences. Deselecting never
 * touches `calendar_event_bookings`: §5 keeps existing bookings under the
 * normal cancellation rules.
 */
memberPersonalTrainingSlotsRouter.put('/selections', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = parseMemberId(req);
  if (memberId === null) return res.status(400).json({ error: 'memberId must be a positive integer' });

  const parsed = parseSlotIdentities((req.body ?? {}).slots);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });

  try {
    if (!(await findMember(gymId, memberId))) return res.status(404).json({ error: 'Member not found' });

    const current = await loadSelections(gymId, memberId);
    const { days } = await loadProjection(gymId, memberId, current);

    const offered = new Map<string, true>();
    for (const day of days) for (const slot of day.slots) offered.set(slotIdentityKey(slot), true);
    const unknown = parsed.slots.find((s) => !offered.has(slotIdentityKey(s)));
    if (unknown) {
      return res.status(400).json({
        error: 'This slot is not available for the member in the current window',
        code: 'slot_not_available',
        slot: unknown,
      });
    }

    await replaceSelections(gymId, memberId, parsed.slots, current, resolveRequestActor(getTenantContext(req)));

    const stored = await loadSelections(gymId, memberId);
    recordAudit(req, {
      action: 'update_recurring_slots',
      entityType: 'member',
      entityId: memberId,
      previous: { slots: current.map(slotIdentityKey) },
      next: { slots: stored.map(slotIdentityKey) },
    });
    res.json({ selections: describeSelections(stored, days) });
  } catch (err) { next(err); }
});

/**
 * Store the submitted set and remove the rest, in one transaction.
 *
 * Keeping the unchanged rows (rather than deleting everything and re-inserting)
 * is what makes `created_at` mean "since when has the Member had this slot",
 * which stage 4's job and any future audit of the pattern will want.
 */
export async function replaceSelections(
  gymId: string,
  memberId: number,
  wanted: SlotIdentity[],
  current: StoredSelection[],
  actor: string | null,
): Promise<void> {
  const wantedKeys = new Set(wanted.map(slotIdentityKey));
  const currentKeys = new Set(current.map(slotIdentityKey));
  const toDelete = current.filter((s) => !wantedKeys.has(slotIdentityKey(s))).map((s) => s.id);
  const toInsert = wanted.filter((s) => !currentKeys.has(slotIdentityKey(s)));
  if (toDelete.length === 0 && toInsert.length === 0) return;

  try {
    await db.transaction(async (tx: Tx) => {
      if (toDelete.length > 0) {
        await tx.query(
          `DELETE FROM member_recurring_slots
            WHERE gym_id = ? AND member_id = ? AND id IN (${toDelete.map(() => '?').join(',')})`,
          [gymId, memberId, ...toDelete],
        );
      }
      for (const s of toInsert) {
        await tx.query(
          `INSERT INTO member_recurring_slots
             (gym_id, member_id, iso_weekday, start_time, end_time, activity_type_id,
              professional_service_id, center_id, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            gymId, memberId, s.weekday, `${s.start_time}:00`, `${s.end_time}:00`,
            s.activity_type_id, s.professional_service_id, s.center_id, actor,
          ],
        );
      }
    });
  } catch (err) {
    // `mrs_selection_unique` firing means a concurrent request stored the very
    // row this one wanted, so the caller's intent already holds. The caller
    // re-reads the stored set either way, so it still reports the truth rather
    // than a 500. Anything else is a real failure.
    const e = err as { code?: string; errno?: number };
    if (e.code !== 'ER_DUP_ENTRY' && e.errno !== 1062) throw err;
  }
}

/** What one pass over a Member's selections did. */
export interface SlotBookingRun {
  created: number;
  /** #3648 stage 1: of `created`, the dates kept as Pre-booked (no unit available yet). */
  prebooked: number;
  skipped: number;
  failed: number;
  slots: SlotRunReport[];
}

/**
 * Book every free date of the Member's stored selections.
 *
 * The whole of §3's action, and — unchanged — the whole of §4's nightly pass:
 * `POST .../book` calls it for one Member on demand, and
 * `api/recurring-bookings.ts` calls it for every Member with a stored pattern.
 * Keeping one implementation is what makes "the scheduled task respects all
 * existing calendar availability, capacity and booking rules" true by
 * construction rather than by a second reading of the same rules.
 *
 * Each occurrence goes through `bookMemberOnSession` in its own transaction,
 * so one rejected date cannot roll back the others and the report can say
 * exactly which ones landed.
 */
export async function bookSelectedSlots(
  gymId: string,
  memberId: number,
  selections: SlotIdentity[],
  days: WeeklySlotDay[],
  actor: string | null = null,
  /**
   * #4137: a staff action (Book, Book for the family, a schedule rule) rather than
   * the nightly run — past the horizon an occurrence is Pre-booked whatever the
   * source of the member's balance.
   */
  manual = false,
): Promise<SlotBookingRun> {
  const plans = planSlotBookings(days, selections);
  const slots: SlotRunReport[] = [];
  let created = 0;
  let prebooked = 0;
  let skipped = 0;
  let failed = 0;

  // #3090 stage 9: every occurrence of the run in date order, so the balance
  // is spent on the earliest classes whichever slot they belong to.
  const results: BookingResult[][] = plans.map((plan) => plan.skip.map((s) => ({
    date: s.date,
    calendar_event_id: s.calendar_event_id,
    outcome: 'skipped' as const,
    reason: s.reason,
  })));
  for (const plan of plans) skipped += plan.skip.length;

  // #3895 stage 2: only the dates inside the rolling booking horizon take a unit
  // now; a later one is kept Pre-booked until it enters the horizon.
  const horizonEnd = bookingHorizonEndDate(await loadGymTimezone(gymId));

  for (const { plan, occurrence } of chronologicalOccurrences(plans)) {
    // #3895 stage 1: booked under the slot's own service, so the booking counts
    // toward that service's places and is spent from it.
    const result = await bookOccurrence(gymId, memberId, occurrence, actor, Number(plans[plan].selection.professional_service_id),
      !isWithinBookingHorizon(occurrence.date, horizonEnd), manual);
    if (result.outcome === 'booked') { created += 1; if (result.prebooked) prebooked += 1; }
    else if (result.outcome === 'skipped') skipped += 1;
    else failed += 1;
    results[plan].push(result);
  }

  plans.forEach((plan, i) => {
    results[i].sort((a, b) => a.date.localeCompare(b.date));
    slots.push({ selection: plan.selection, slot: plan.slot, results: results[i] });
  });

  return { created, prebooked, skipped, failed, slots };
}

/**
 * #4137: the manual Book starts only while the member has a positive available
 * balance on every Professional Service it books, whatever its source
 * (`servicesWithoutBalance()`). Answers the 409 body naming the services without
 * one, or `null`. Nothing is written before it is asked.
 */
export async function noBalanceRefusal(gymId: string, memberId: number, slots: SlotIdentity[]) {
  if (slots.length === 0) return null;
  const missing = servicesWithoutBalance(
    await loadServiceBalanceViews(gymId, memberId),
    slots.map((s) => Number(s.professional_service_id)),
  );
  if (missing.length === 0) return null;
  const { rows } = await db.query<{ id: number; name: string }>(
    `SELECT id, name FROM professional_services WHERE id IN (${missing.map(() => '?').join(',')})`, missing);
  const names = new Map(rows.map((r) => [Number(r.id), r.name]));
  return {
    error: 'The member has no available balance for the selected Professional Service',
    code: 'no_available_balance',
    member_id: memberId,
    professional_services: missing.map((id) => ({ id, name: names.get(id) ?? null })),
  };
}

/** A run's per-slot report, flattened the way both endpoints return it. */
export function describeSlotRun(slots: SlotRunReport[]) {
  return slots.map(({ selection, slot, results }) => ({
    ...selection,
    matched: slot !== null,
    professional_service_name: slot?.professional_service_name ?? null,
    activity_type_name: slot?.activity_type_name ?? null,
    results,
  }));
}

/**
 * Book the window for the Member's selected slots (§3).
 *
 * `slots` in the body is optional: sending it replaces the stored pattern
 * first (the grid's "tick boxes, press Book" flow is one request), omitting it
 * books whatever is already stored (the same entry point stage 4's nightly job
 * will use).
 *
 * Each occurrence goes through `bookMemberOnSession` in its own transaction,
 * so one rejected date cannot roll back the others and the report can say
 * exactly which ones landed — §3's "clearly handle/report any occurrences that
 * could not be booked". That call re-reads the occurrence `FOR UPDATE` and
 * re-runs every access hook, which is the revalidation §3 asks for: the plan
 * built from the projection is only a shortlist.
 *
 * A date that has filled up since the projection is *not* silently
 * waitlisted. `bookMemberOnSession` falls back to the waitlist when a session
 * is full and its waitlist is open, but §3 says not to create a booking for a
 * slot that has become unavailable — so a waitlisted result is rolled back
 * (by throwing out of the transaction) and reported as `full`. Staff can still
 * waitlist the Member deliberately through `POST /bookings`.
 */
memberPersonalTrainingSlotsRouter.post('/book', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = parseMemberId(req);
  if (memberId === null) return res.status(400).json({ error: 'memberId must be a positive integer' });

  const body = (req.body ?? {}) as { slots?: unknown };
  const parsed = body.slots === undefined ? null : parseSlotIdentities(body.slots);
  if (parsed && 'error' in parsed) return res.status(400).json({ error: parsed.error });

  try {
    if (!(await findMember(gymId, memberId))) return res.status(404).json({ error: 'Member not found' });

    let selections = await loadSelections(gymId, memberId);
    let projection = await loadProjection(gymId, memberId, selections);
    const offered = new Set<string>();
    for (const day of projection.days) for (const slot of day.slots) offered.add(slotIdentityKey(slot));

    if (parsed) {
      const unknown = parsed.slots.find((s) => !offered.has(slotIdentityKey(s)));
      if (unknown) {
        return res.status(400).json({
          error: 'This slot is not available for the member in the current window',
          code: 'slot_not_available',
          slot: unknown,
        });
      }
    }
    // #4137: judged on the slots this Book would book (a stored slot the member is no
    // longer offered books nothing), before the pattern is stored.
    const refusal = await noBalanceRefusal(gymId, memberId,
      (parsed ? parsed.slots : selections).filter((s) => offered.has(slotIdentityKey(s))));
    if (refusal) return res.status(409).json(refusal);

    if (parsed) {
      await replaceSelections(gymId, memberId, parsed.slots, selections, resolveRequestActor(getTenantContext(req)));
      selections = await loadSelections(gymId, memberId);
      // Re-project so `selected` and the plan reflect the set just stored.
      projection = await loadProjection(gymId, memberId, selections);
    }

    const { created, prebooked, skipped, failed, slots: slotReports } =
      await bookSelectedSlots(gymId, memberId, selections, projection.days, resolveRequestActor(getTenantContext(req)), true);

    recordAudit(req, {
      action: 'book_recurring_slots',
      entityType: 'member',
      entityId: String(memberId),
      next: { created, prebooked, skipped, failed, window: projection.window },
    });

    res.json({
      window: projection.window,
      created,
      prebooked,
      skipped,
      failed,
      selections: describeSelections(selections, projection.days),
      slots: describeSlotRun(slotReports),
    });
  } catch (err) { next(err); }
});

/**
 * #3090 stage 2: book the same slots for several members of one family.
 *
 *   POST /members/:memberId/personal-training-slots/book-family
 *   body: { member_ids: number[], slots: SlotIdentity[] }
 *
 * `:memberId` names whose family it is; every id in `member_ids` must belong to
 * that family (`ownerFamilyMemberIds()`, the one read plan assignment uses).
 * Nothing new is decided here: each member is projected through
 * `loadProjection()` (their own balances and eligibility), the slots are added
 * to their stored weekly pattern, and every free date goes through
 * `bookSelectedSlots()` → `bookMemberOnSession()`. A member for whom a slot is
 * not offered is reported (`slot_not_available`) and nothing is booked for
 * them; the others are unaffected, since each date is its own transaction.
 */
memberPersonalTrainingSlotsRouter.post('/book-family', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const memberId = parseMemberId(req);
  if (memberId === null) return res.status(400).json({ error: 'memberId must be a positive integer' });

  const body = (req.body ?? {}) as { member_ids?: unknown; slots?: unknown };
  const rawIds = body.member_ids;
  if (!Array.isArray(rawIds) || rawIds.length === 0 || rawIds.length > 20
      || !rawIds.every((v) => Number.isInteger(v) && (v as number) > 0)) {
    return res.status(400).json({ error: 'member_ids must be a non-empty list of member ids' });
  }
  const memberIds = Array.from(new Set(rawIds as number[]));
  const parsed = parseSlotIdentities(body.slots);
  if ('error' in parsed) return res.status(400).json({ error: parsed.error });
  if (parsed.slots.length === 0) return res.status(400).json({ error: 'slots must not be empty' });

  try {
    if (!(await findMember(gymId, memberId))) return res.status(404).json({ error: 'Member not found' });

    const family = new Set(await ownerFamilyMemberIds(db, gymId, memberId));
    const outsider = memberIds.find((id) => !family.has(id));
    if (outsider !== undefined) {
      return res.status(400).json({
        error: 'Member is not part of this family',
        code: 'member_not_in_family',
        member_id: outsider,
      });
    }

    for (const id of memberIds) {
      const refusal = await noBalanceRefusal(gymId, id, parsed.slots);
      if (refusal) return res.status(409).json(refusal);
    }

    const actor = resolveRequestActor(getTenantContext(req));
    const members: Array<Record<string, unknown>> = [];
    let created = 0;
    let skipped = 0;
    let failed = 0;

    for (const id of memberIds) {
      const current = await loadSelections(gymId, id);
      const projection = await loadProjection(gymId, id, current);
      const offered = new Set<string>();
      for (const day of projection.days) for (const slot of day.slots) offered.add(slotIdentityKey(slot));
      const unavailable = parsed.slots.filter((s) => !offered.has(slotIdentityKey(s)));
      if (unavailable.length > 0) {
        members.push({
          member_id: id, created: 0, skipped: 0, failed: 0,
          error: 'slot_not_available', unavailable_slots: unavailable, slots: [],
        });
        continue;
      }

      const currentKeys = new Set(current.map(slotIdentityKey));
      const wanted = [...current, ...parsed.slots.filter((s) => !currentKeys.has(slotIdentityKey(s)))];
      await replaceSelections(gymId, id, wanted, current, actor);
      const run = await bookSelectedSlots(gymId, id, parsed.slots, projection.days, actor, true);
      created += run.created;
      skipped += run.skipped;
      failed += run.failed;
      members.push({
        member_id: id, created: run.created, skipped: run.skipped, failed: run.failed,
        slots: describeSlotRun(run.slots),
      });
    }

    recordAudit(req, {
      action: 'book_family_recurring_slots',
      entityType: 'member',
      entityId: String(memberId),
      next: { member_ids: memberIds, created, skipped, failed },
    });

    res.json({ created, skipped, failed, members });
  } catch (err) { next(err); }
});

/**
 * Put one occurrence through the booking path, translating its outcome into a
 * report line. Never throws: a failure on one date must not abort the rest.
 */
async function bookOccurrence(
  gymId: string,
  memberId: number,
  occurrence: { date: string; calendar_event_id: number },
  actor: string | null,
  professionalServiceId?: number,
  prebookAhead = false,
  prebookAnySource = false,
): Promise<BookingResult> {
  try {
    const booking = await db.transaction(async (tx) => {
      const result = await bookMemberOnSession(
        gymId, memberId, occurrence.calendar_event_id, false, false, tx, false, actor,
        professionalServiceId, true, true, prebookAhead, prebookAnySource,
      );
      if (result.status !== 'booked' && result.status !== 'pre_booked') {
        // Rolls the waitlist row back — see the route comment above.
        throw Object.assign(new Error('Session filled up before it could be booked'), {
          code: 'full', rolledBack: true,
        });
      }
      return result;
    });
    return {
      date: occurrence.date,
      calendar_event_id: occurrence.calendar_event_id,
      outcome: 'booked',
      booking_id: booking.id,
      ...(booking.prebooked ? { prebooked: true } : {}),
    };
  } catch (err) {
    const e = err as { code?: string; errno?: number; message?: string; status?: number };
    // The unique index (migration 132) is the last line of defence against
    // §3's "do not create duplicate bookings": the projection already skips
    // dates the Member holds, so this only fires on a concurrent double-click.
    if (e.code === 'ER_DUP_ENTRY' || e.errno === 1062) {
      return {
        date: occurrence.date,
        calendar_event_id: occurrence.calendar_event_id,
        outcome: 'skipped',
        reason: 'already_booked',
      };
    }
    // A capacity or waitlist rejection is the slot going unavailable between
    // the projection and the INSERT — reported, not an error.
    if (e.code === 'full' || e.code === 'session_full_waitlist_not_open' || e.code === 'service_full') {
      return {
        date: occurrence.date,
        calendar_event_id: occurrence.calendar_event_id,
        outcome: 'skipped',
        reason: 'full',
      };
    }
    // The occurrence was cancelled (400) or deleted (404) between the
    // projection and the booking — the same "silently ignore it" family as a
    // festivity, so it is a skip with the status the grid would now show.
    if (e.status === 400 || e.status === 404) {
      return {
        date: occurrence.date,
        calendar_event_id: occurrence.calendar_event_id,
        outcome: 'skipped',
        reason: e.status === 404 ? 'no_occurrence' : 'not_scheduled',
      };
    }
    return {
      date: occurrence.date,
      calendar_event_id: occurrence.calendar_event_id,
      outcome: 'failed',
      reason: e.code ?? e.message ?? 'booking_failed',
    };
  }
}
