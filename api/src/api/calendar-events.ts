/**
 * #360 stage 3 / #503 stage 1: unified CalendarEvent routers.
 *
 * Both routers share the calendar_events table. The `kind` discriminator
 * added in migration 134 was removed in #503 stage 1 — every calendar_event
 * is now equally bookable (see bookings.ts's bookMemberOnSession, which no
 * longer gates on kind). The two routers keep their existing, separate
 * endpoint sets for now (merging the admin-facing session-management UI
 * with the plain-event CRUD UI is a bigger, unresolved UI design question
 * left for a later stage), but partition calendar_events using the
 * already-existing `activity_type_id` column instead of the dropped `kind`
 * column — matching the data model confirmed on the issue thread
 * (activity_types → 0..N calendar_events; a manually created calendar entry
 * has activity_type_id = NULL; an occurrence of an activity type does not):
 *   - classSessionsRouter  → activity_type_id IS NOT NULL  (was api/class-sessions.ts)
 *   - calendarEventsRouter → activity_type_id IS NULL      (original calendar-events.ts)
 * This preserves the existing, mutually-exclusive partition the admin
 * Calendar page's dual-fetch (#326) relies on to render each occurrence
 * exactly once, with no frontend change required.
 *
 * Bookings for sessions live in calendar_event_bookings (migration 132).
 */
import { resolveRequestEventTimes } from './event-times';
import { holdsPlace } from '../domain/bookingStatus';
// #4062: a Calendar Event's Name (`title`) and Description in every language, and
// the Activity name a row carries, in the request's language.
import {
  attachProductTranslations, clearedLocales, localizeActivityNames, parseProductTranslations, writeProductTranslations,
} from './product-translations';
import { currentRequestLocale } from '../infra/requestChannel';
import { BASE_LOCALE } from '../infra/locale';
import { effectiveEventCapacitySql } from '../domain/eventCapacity';
import { decideEventLocation, parseEventLocationTypeInput, type EventLocationType } from '../domain/eventLocation';
import { Router, type Request } from 'express';
import { db, type Tx } from '../infra/db';
import { getTenantContext, requireFeatureWrite, requireModuleWrite, requireRole } from '../infra/tenantContext';
import { requireFeatureEnabled } from '../infra/featureFlags';
import { resolveCenterId } from '../infra/centerContext';
import { refuseSessionTakeover, rosterScope } from '../infra/memberScope';
import { recordAudit } from '../infra/audit';
import { recordNotifications, sendBulkNotification } from '../infra/notifications';
import { parseCommunicationInput, communicationPayloadFields, STAFF_COMMUNICATIONS_FEATURE } from '../domain/staffCommunication';
import { loadCommunicationSender } from './communication-sender';
import { bookMemberOnSession } from './bookings';
import { loadServiceCapacityViews } from './service-capacity';
import { spendSessionForBooking } from './service-consumption';
import { cancelEventBookings } from './event-cancellation';
import { releaseEventReservations } from './service-reservation';
import { deleteTrialGuests } from './trial-guests';
import { resolveRequestActor } from '../domain/auditActor';
import { parseProfessionalServiceId, validateProfessionalServiceId } from '../domain/professionalServices';
import { isAssignableTrainer } from '../domain/trainerAssignment';
import { withEventExecutionStatus, type EventExecutionInput } from '../domain/eventExecutionStatus';
import { diffAuditedFields, SESSION_AUDITED_FIELDS } from '../domain/calendarEventChanges';
import { effectiveEventImageUrl } from '../domain/calendarEventImages';
import { eventAccessMode } from '../domain/eventAccessMode';
import { activityImageThumbnailUrl } from '../domain/activityImages';
import {
  ACTIVITY_STORAGE_NOT_INITIALIZED, activityImageBodyParser, activityImageUploadRateLimit, gymStorageFolderPrefix,
  isActivityImageRefusal, parseActivityImageRequest,
} from './activity-image-storage';
import { clearEventImage, storeEventImage } from './calendar-event-image-storage';
import { parseCalendarEventType, parseEventCapacity, parseEventServiceIds } from '../domain/calendarEventType';
import { parseEventIntensityInput } from '../domain/eventIntensity';
import { reservedEndSql, toBufferMinutes } from '../domain/activityBuffer';
import { parseWaitlistModeInput, waitlistModeClosesQueue, type WaitlistMode } from '../domain/waitlistMode';

// ─── Shared helpers ──────────────────────────────────────────────────────────

// #4498: `not_used` is stored by the cleanup job, so a list may filter on it too.
const SESSION_STATUSES = ['scheduled', 'not_used', 'cancelled', 'completed'] as const;
const EVENT_STATUSES   = ['draft', 'scheduled', 'completed', 'cancelled'] as const;

/**
 * Interval overlap: new event [newStart, newEnd) overlaps existing if newStart < end AND newEnd > start.
 *
 * #4152: both intervals are the *reserved* ones — an occurrence of an Activity
 * with a Buffer Time holds its resource until `ends_at` + buffer
 * (`reservedEndSql()`), and so does the event being written
 * (`newBufferMinutes`, its own Activity's buffer, 0 for a custom entry). A
 * buffer of 0 everywhere is the pre-#4152 check exactly.
 */
async function checkConflict(
  gymId: string,
  field: 'space_id' | 'trainer_membership_id',
  resourceId: number,
  startsAt: string | Date,
  endsAt: string | Date,
  excludeId?: number,
  newBufferMinutes: number = 0,
): Promise<boolean> {
  const { rows } = await db.query(
    `SELECT COUNT(*) AS cnt FROM calendar_events ce
     LEFT JOIN activity_types bat ON bat.id = ce.activity_type_id
     WHERE ce.gym_id = ? AND ce.${field} = ?
       AND ce.status != 'cancelled'
       AND ce.deleted_at IS NULL
       AND ce.id != COALESCE(?, 0)
       AND ce.starts_at < DATE_ADD(?, INTERVAL ? MINUTE) AND ${reservedEndSql('ce', 'bat')} > ?`,
    [gymId, resourceId, excludeId ?? null, endsAt, toBufferMinutes(newBufferMinutes), startsAt],
  );
  return rows[0].cnt > 0;
}

/**
 * #977: no admin-facing read of `calendar_events` leaves this router without
 * its `execution_status`, on either of the two routers below. Since #4498 it is
 * the stored status, reported by the domain module and written for ended events
 * only by the `calendar_event_cleanup` job — no read derives "has it ended with
 * nobody in it".
 */
/**
 * #980 stage 3 — the occurrence's **Eligible Professional Services**, as the
 * two lists the effective one is chosen from: its own rows
 * (`calendar_event_eligible_professional_services`, migration 232) and its
 * Activity Type's (migration 231). `eligible_services_override` says which
 * applies, the way a NULL `waitlist_mode` says "follow the Activity Type".
 * Read as JSON so one row carries both without a second round trip; the
 * ordering is applied in `withEligibleServices()` (JSON_ARRAYAGG promises none).
 */
const ELIGIBLE_SERVICES_JSON_SQL = `
         (SELECT JSON_ARRAYAGG(JSON_OBJECT('id', eps.id, 'name', eps.name))
            FROM calendar_event_eligible_professional_services ceeps
            JOIN professional_services eps ON eps.id = ceeps.professional_service_id AND eps.deleted_at IS NULL
           WHERE ceeps.calendar_event_id = ce.id) AS own_eligible_services_json,
         (SELECT JSON_ARRAYAGG(JSON_OBJECT('id', eps.id, 'name', eps.name))
            FROM activity_type_eligible_professional_services ateps
            JOIN professional_services eps ON eps.id = ateps.professional_service_id AND eps.deleted_at IS NULL
           WHERE ateps.activity_type_id = ce.activity_type_id) AS activity_eligible_services_json`;

interface EligibleService { id: number; name: string }

function parseServiceJson(value: unknown): EligibleService[] {
  const parsed = typeof value === 'string' ? JSON.parse(value) : value;
  const list: EligibleService[] = Array.isArray(parsed) ? parsed : [];
  return [...list].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Replaces the two JSON columns with what a reader needs: the **effective**
 * list (`eligible_professional_services`), whether it is the occurrence's own
 * (`eligible_services_override`), and the names alone for the audit diff
 * (`eligible_professional_service_names`, one of `SESSION_AUDITED_FIELDS`).
 */
function withEligibleServices<T extends Record<string, any>>(row: T): T {
  // Idempotent: `readSessionAndAudit()` shapes the row for the diff and the
  // route then shapes it again for the response — a second pass must not
  // read the two JSON columns it already removed as "no services".
  if (!('own_eligible_services_json' in row) && Array.isArray(row.eligible_professional_services)) return row;
  const own = parseServiceJson(row.own_eligible_services_json);
  const inherited = parseServiceJson(row.activity_eligible_services_json);
  const override = !!row.eligible_services_override;
  const effective = override ? own : inherited;
  const { own_eligible_services_json: _o, activity_eligible_services_json: _a, ...rest } = row;
  return {
    ...rest,
    // #4608: Public / Private / Requires Professional Services, by the one rule.
    access_mode: eventAccessMode({
      eventType: row.event_type ?? null,
      activityTypeId: row.activity_type_id ?? null,
      publicEvent: row.activity_public_event == null ? null : !!Number(row.activity_public_event),
      activityServiceCount: inherited.length,
      eligibleServicesOverride: override,
      effectiveServiceCount: effective.length,
    }),
    eligible_services_override: override,
    eligible_professional_services: effective,
    eligible_professional_service_names: effective.map((s) => s.name),
  } as unknown as T;
}

/** #1382: an event's own image, else its Activity's — resolved here once so no client re-decides it. */
function withEffectiveImage<T extends { image_url?: string | null; image_thumbnail_url?: string | null; activity_image_url?: string | null }>(row: T) {
  const effective = effectiveEventImageUrl(row.image_url, row.activity_image_url);
  // #1765: the thumbnail follows whichever master wins (a pre-#1765 event image has no stored thumbnail).
  const thumb = row.image_url
    ? (row.image_thumbnail_url ?? activityImageThumbnailUrl(row.image_url))
    : activityImageThumbnailUrl(row.activity_image_url);
  return { ...row, effective_image_url: effective, effective_image_thumbnail_url: thumb ?? null };
}

function shapeRow<T extends EventExecutionInput>(row: T) {
  return withEffectiveImage(withEligibleServices(withEventExecutionStatus([row])[0]) as any);
}

// #4608: a list row carries its effective image too, for the Calendar's thumbnail.
const shapeRows = <T extends EventExecutionInput>(rows: T[]) =>
  withEventExecutionStatus(rows).map((r) => withEffectiveImage(withEligibleServices(r) as any));

// ─── classSessionsRouter ─────────────────────────────────────────────────────

/**
 * SELECT fragment for sessions. Produces the same response shape as the old
 * class_sessions-backed query so stage-4 frontend migration starts from a
 * stable baseline.  Key aliases:
 *   ce.capacity → max_capacity_override   (old field name kept for compat)
 *
 * The JOIN to activity_types is INNER — it doubles as the "this is a session,
 * not a plain calendar entry" filter now that `kind` is gone, since every
 * session row has a non-null activity_type_id.
 */
const SESSION_SELECT = `
  SELECT ce.*,
         ce.capacity AS max_capacity_override,
         at.name AS class_type_name,
         at.color AS activity_type_color,
         at.image_url AS activity_image_url,
         at.public_event AS activity_public_event,
         at.max_capacity AS class_type_capacity,
         at.duration_minutes AS class_type_duration,
         at.is_shareable,
         ${effectiveEventCapacitySql()} AS effective_capacity,
         COALESCE(ce.waitlist_mode, at.waitlist_mode) AS effective_waitlist_mode,
         sp.name AS space_name,
         -- #4627: the Space's own maximum, shown beside its name in the Calendar.
         sp.capacity AS space_capacity,
         gm.name AS trainer_name,
         COALESCE(sp.max_concurrent_groups, 1) AS space_max_concurrent_groups,
         COALESCE(gm.max_concurrent_groups, 1) AS trainer_max_concurrent_groups,
         CASE
           WHEN ce.trainer_membership_id IS NOT NULL AND ce.space_id IS NOT NULL
           THEN LEAST(COALESCE(gm.max_concurrent_groups, 1), COALESCE(sp.max_concurrent_groups, 1))
           ELSE 1
         END AS effective_max_groups,
         CASE
           WHEN ce.trainer_membership_id IS NOT NULL AND ce.space_id IS NOT NULL
           THEN (
             SELECT COUNT(*) FROM calendar_events ce2
             WHERE ce2.gym_id = ce.gym_id
               AND ce2.trainer_membership_id = ce.trainer_membership_id
               AND ce2.space_id = ce.space_id
               AND ce2.starts_at = ce.starts_at
               AND ce2.ends_at = ce.ends_at
               AND ce2.activity_type_id IS NOT NULL
               AND ce2.status <> 'cancelled'
               AND ce2.deleted_at IS NULL
           )
           ELSE 1
         END AS concurrent_groups_count,
         etm.name AS effective_trainer_name,
         ps.name AS professional_service_name,
         -- #4608: the event's minimum is its delivering service's Minimum Participants (#2293).
         ps.min_participants AS min_participants,
         cen.name AS center_name,
         ${ELIGIBLE_SERVICES_JSON_SQL},
         (SELECT COUNT(*) FROM calendar_event_bookings ceb WHERE ceb.calendar_event_id = ce.id AND ceb.status IN ('booked','pre_booked')) AS booked_count,
         -- #977 section 9: the waitlist of *this* session, never the
         -- activity's -- the same aggregate GET /me/schedule already returns
         -- to a member.
         (SELECT COUNT(*) FROM calendar_event_bookings ceb WHERE ceb.calendar_event_id = ce.id AND ceb.status = 'waitlisted') AS waitlist_count,
         (SELECT COUNT(*) FROM calendar_event_bookings ceb WHERE ceb.calendar_event_id = ce.id AND ceb.status IN ('booked','pre_booked') AND ceb.attendance_status = 'present')  AS attendance_present,
         (SELECT COUNT(*) FROM calendar_event_bookings ceb WHERE ceb.calendar_event_id = ce.id AND ceb.status IN ('booked','pre_booked') AND ceb.attendance_status = 'absent')   AS attendance_absent,
         (SELECT COUNT(*) FROM calendar_event_bookings ceb WHERE ceb.calendar_event_id = ce.id AND ceb.status IN ('booked','pre_booked') AND ceb.attendance_status = 'pending')  AS attendance_pending
  FROM calendar_events ce
  JOIN activity_types at ON at.id = ce.activity_type_id
  LEFT JOIN spaces sp ON sp.id = ce.space_id
  LEFT JOIN gym_memberships gm  ON gm.id  = ce.trainer_membership_id
  LEFT JOIN gym_memberships etm ON etm.id = ce.effective_trainer_membership_id
  LEFT JOIN professional_services ps ON ps.id = ce.professional_service_id
  LEFT JOIN centers cen ON cen.id = ce.center_id
`;

/**
 * #979: the shared-slot rule for a session about to occupy
 * `(trainer, space, starts_at, ends_at)`, read under `FOR UPDATE` so two
 * concurrent writers cannot both pass it.
 *
 * It was inlined in `POST /` and `PUT /:id`; reactivating a cancelled session
 * re-occupies a slot the cancellation freed, so it needed the same rule a
 * third time and now lives in one place rather than being copied again. It
 * throws the `{ status, code }` errors both routes already answer with, so
 * every caller's 409 vocabulary is unchanged.
 *
 * `excludeId` is the row being written itself (a `PUT`, or the session being
 * reactivated); `null` on an INSERT, where `ce.id <> COALESCE(NULL, 0)` is the
 * no-op the create path has always had.
 */
async function assertSlotAvailable(tx: Tx, opts: {
  gymId: string;
  trainerId: number;
  spaceId: number;
  startsAt: Date | string;
  endsAt: Date | string;
  excludeId?: number | string | null;
  /** `activity_types.is_shareable` of the activity taking the slot. */
  newShareable: boolean;
}): Promise<void> {
  const { rows: existing } = await tx.query(
    `SELECT ce.id, at.is_shareable AS act_shareable, ce.allows_shared_booking,
            COALESCE(gm.max_concurrent_groups, 1) AS trainer_max,
            COALESCE(sp.max_concurrent_groups, 1) AS space_max
     FROM calendar_events ce
     JOIN activity_types at ON at.id = ce.activity_type_id
     JOIN gym_memberships gm ON gm.id = ce.trainer_membership_id
     JOIN spaces sp ON sp.id = ce.space_id
     WHERE ce.gym_id = ? AND ce.trainer_membership_id = ? AND ce.space_id = ?
       AND ce.starts_at = ? AND ce.ends_at = ?
       AND ce.status <> 'cancelled' AND ce.deleted_at IS NULL
       AND ce.id <> COALESCE(?, 0)
     FOR UPDATE`,
    [opts.gymId, opts.trainerId, opts.spaceId, opts.startsAt, opts.endsAt, opts.excludeId ?? null],
  );
  if (existing.length === 0) return;

  const effectiveMax = Math.min(Number(existing[0].trainer_max), Number(existing[0].space_max));
  if (existing.length >= effectiveMax) {
    throw Object.assign(new Error('Slot is fully occupied'), { status: 409, code: 'slot_fully_occupied' });
  }
  const nonShareable = existing.find((r: any) => !r.act_shareable);
  if (nonShareable) {
    throw Object.assign(new Error('An existing session at this slot is not eligible for shared training'), { status: 409, code: 'slot_not_shareable' });
  }
  if (!opts.newShareable) {
    throw Object.assign(new Error('This activity is not eligible for shared training'), { status: 409, code: 'activity_not_shareable' });
  }
  const sharingAuthorized = existing.some((r: any) => r.allows_shared_booking);
  if (!sharingAuthorized) {
    throw Object.assign(new Error('Sharing is not authorized for this slot'), {
      status: 409, code: 'sharing_not_authorized', host_session_id: existing[0].id,
    });
  }
}

/**
 * #980 stage 2 §5 — take every member off this occurrence's waiting list,
 * inside the caller's transaction, and answer who was removed.
 *
 * Called only when the write sets the occurrence's Waitlist to `disabled`
 * (`waitlistModeClosesQueue()`, the one place that distinction lives):
 * `closed` deliberately leaves the queue and its `waitlist_position` ordering
 * exactly as they are, which is the whole reason the column has three states
 * rather than the ticket's two.
 *
 * Removal is `status = 'cancelled'` — the existing vocabulary §5 asks for
 * (`chk_ceb_status` has `booked` · `waitlisted` · `cancelled` and nothing
 * else), written the same way `cancelBooking()` writes it, `waitlist_position`
 * included: the position is the record of the place the member held, and
 * nothing reads it on a cancelled row (`bookMemberOnSession()` takes
 * `MAX(waitlist_position) + 1` over `status = 'waitlisted'` alone). The
 * generated `active_booking_key` goes NULL with the status, so a member taken
 * off the queue can join it again if the gym reopens it.
 *
 * Two things it deliberately does **not** do. It never promotes anybody — a
 * freed place is not what happened here, so this is not `cancelBooking()`,
 * whose promotion step exists for a `booked` row — and it never touches a
 * `booked` row, which never had a place in the queue to lose (§4: the alert
 * "must not be interpreted as a new booking or cancellation"). Nor does it
 * refund a package credit: a waitlisted row holds none, since
 * `debitPackageIfClaimed()` runs on a booking and on a promotion.
 *
 * It runs under `FOR UPDATE` so a member joining the queue in the same moment
 * either lands before the removal and is removed with the rest, or waits for
 * it and is refused by the mode the write has just stored.
 */
async function emptyWaitlistQueue(
  tx: Tx, gymId: string, sessionId: string | number, actor: string | null,
): Promise<number[]> {
  const { rows } = await tx.query(
    `SELECT member_id FROM calendar_event_bookings
     WHERE calendar_event_id = ? AND gym_id = ? AND status = 'waitlisted'
     ORDER BY waitlist_position ASC, id ASC
     FOR UPDATE`,
    [sessionId, gymId],
  );
  if (rows.length === 0) return [];

  await tx.query(
    `UPDATE calendar_event_bookings
     SET status = 'cancelled', cancelled_at = UTC_TIMESTAMP(),
         modified_at = UTC_TIMESTAMP(), modified_by = ?
     WHERE calendar_event_id = ? AND gym_id = ? AND status = 'waitlisted'`,
    [actor, sessionId, gymId],
  );
  return rows.map((r: any) => Number(r.member_id));
}

/**
 * #980 stage 2 §4 — tell the members disabling the waiting list removed that
 * it is gone.
 *
 * `waitlist_closed`, never `event_cancelled`: the class is still running and
 * the member never had a booking, so the booking vocabulary would say
 * something false (§4 — the alert "must not be interpreted as a new booking or
 * cancellation"). A member holding a `booked` row is not in this list at all,
 * because the waiting list was never theirs.
 *
 * Fire-and-forget like every other member alert this router raises: the staff
 * save has already committed, and failing it because an advisory row could not
 * be written would undo a change the gym has been told succeeded.
 */
function alertWaitlistClosed(
  gymId: string, memberIds: number[], sessionId: number, session: { activity_name?: string; starts_at?: unknown },
): void {
  if (memberIds.length === 0) return;
  sendBulkNotification(gymId, memberIds, 'waitlist_closed', 'session', sessionId, {
    title: String(session.activity_name ?? ''),
    starts_at: session.starts_at as string | undefined,
  });
}

/** The removed members as the audit row's own consequence field, or nothing. */
function waitlistAuditExtra(removed: number[]): Record<string, unknown> | undefined {
  return removed.length > 0 ? { removed_waitlist_member_ids: removed } : undefined;
}

/**
 * #980 §11 — re-read the occurrence a `PUT` has just written and record what
 * changed about it, previous → new.
 *
 * Both of the `PUT /:id` branches (the one that re-occupies a shared slot
 * under a transaction, and the plain one) end here, so an edit is audited the
 * same way whichever path wrote it — the field set is the diff module's and
 * not this route's. An edit that changed nothing writes no row: the staff
 * screens send the whole form, so re-saving an unchanged trainer is an
 * ordinary thing to do and would otherwise fill the log a gym reads to find
 * out who moved a class.
 *
 * `before` is the pre-read taken ahead of the UPDATE, inside the same request.
 *
 * `extra` is for a *consequence* of the edit rather than a column of it —
 * stage 2's `removed_waitlist_member_ids`, the members disabling the waiting
 * list took off it (§5). It rides the row the changed field already wrote
 * rather than becoming an audit row of its own, because it is the same action:
 * a gym reading `Waitlist: open → disabled` is being told who that cost.
 */
/**
 * #980 stage 3: the occurrence's own list, written replace-all inside the
 * caller's transaction so the flag and the rows commit together. `undefined`
 * writes nothing; `null` ("follow the Activity Type again") clears the rows
 * beside the flag the UPDATE already reset.
 */
async function writeEligibleServices(
  tx: Tx, gymId: string, calendarEventId: string, ids: number[] | null | undefined,
): Promise<void> {
  if (ids === undefined) return;
  await tx.query(
    'DELETE FROM calendar_event_eligible_professional_services WHERE calendar_event_id = ? AND gym_id = ?',
    [calendarEventId, gymId],
  );
  if (ids === null || ids.length === 0) return;
  const values = ids.map(() => '(?, ?, ?)').join(', ');
  await tx.query(
    `INSERT INTO calendar_event_eligible_professional_services (gym_id, calendar_event_id, professional_service_id) VALUES ${values}`,
    ids.flatMap((id) => [gymId, calendarEventId, id]),
  );
}

/** #1984: the per-service capacity and occupancy of the occurrences, attached as `services`. */
async function attachServices<T extends { id?: unknown }>(gymId: string, rows: T[]): Promise<Array<T & { services: unknown[] }>> {
  const views = await loadServiceCapacityViews(db, gymId, rows.map((r) => Number(r.id)));
  return rows.map((r) => ({ ...r, services: views.get(Number(r.id)) ?? [] }));
}

/** The audit's view of the capacities: `Service=capacity` for each offered service, so an override reads as the change it is. */
async function serviceCapacitySummary(gymId: string, eventId: number | string): Promise<string> {
  const views = (await loadServiceCapacityViews(db, gymId, [Number(eventId)])).get(Number(eventId)) ?? [];
  return views.map((v) => `${v.name}=${v.capacity}`).join(', ');
}

async function readSessionAndAudit(
  req: Request, gymId: string, before: Record<string, unknown>,
  extra?: Record<string, unknown>,
): Promise<any> {
  const { rows } = await db.query(
    `${SESSION_SELECT} WHERE ce.id = ? AND ce.gym_id = ?`,
    [req.params.id, gymId],
  );
  const after = rows[0] ? withEligibleServices(rows[0]) : undefined;
  if (after) {
    (after as any).service_capacity_summary = await serviceCapacitySummary(gymId, req.params.id as string);
    (after as any).services = (await loadServiceCapacityViews(db, gymId, [Number(req.params.id)])).get(Number(req.params.id)) ?? [];
  }
  const changes = after ? diffAuditedFields(before, after, SESSION_AUDITED_FIELDS) : null;
  if (changes) {
    recordAudit(req, {
      action: 'update',
      entityType: 'class_session',
      entityId: req.params.id,
      previous: changes.previous,
      next: { ...changes.next, ...(extra ?? {}) },
    });
  }
  return after;
}

/**
 * #3742: decide a write's location (physical or Online) through the one rule,
 * and when the event ends up Online, write `space_id = NULL` and (stage 2)
 * `center_id = NULL` by putting them in the body — every write here treats
 * `'space_id' in req.body` / `'center_id' in req.body` as "set this column".
 * `current` is the stored row's value (`null` on create), `fallback` the
 * Activity's for an occurrence being created.
 */
function applyEventLocation(
  body: any, current: unknown, fallback: unknown, currentSpaceId: unknown, currentCenterId: unknown = null,
): { error: string } | { locationType: EventLocationType; changed: boolean; online: boolean } {
  const decision = decideEventLocation({
    submitted: body.location_type, current, fallback,
    spaceSubmitted: 'space_id' in body, spaceValue: body.space_id,
    centerSubmitted: 'center_id' in body, centerValue: body.center_id,
  });
  if ('error' in decision) return decision;
  if (decision.clearSpace && ('space_id' in body || currentSpaceId != null)) body.space_id = null;
  if (decision.clearCenter && ('center_id' in body || currentCenterId != null)) body.center_id = null;
  return { locationType: decision.locationType, changed: 'location_type' in body, online: decision.clearCenter };
}

/**
 * #3893 — the Calendar's location filter: `?location_type=online` lists only
 * Online events (`physical` only physical ones). Absent or empty filters
 * nothing; any other value is a 400, never ignored. It narrows independently
 * of `center_id` — the Admin sends one or the other.
 */
function parseLocationFilter(raw: unknown) {
  return parseEventLocationTypeInput(raw === '' ? undefined : raw);
}

export const classSessionsRouter = Router();

classSessionsRouter.get('/', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { from, to, status, center_id, activity_type_id, space_id, trainer_membership_id } = req.query as Record<string, string | undefined>;
  const location = parseLocationFilter(req.query.location_type);
  if (location.kind === 'error') return res.status(400).json({ error: location.error });
  const where: string[] = ["ce.gym_id = ?", 'ce.deleted_at IS NULL'];
  const params: any[] = [gymId];
  if (location.kind === 'value') { where.push('ce.location_type = ?'); params.push(location.value); }
  if (from)                 { where.push('ce.starts_at >= ?');              params.push(from); }
  if (to)                   { where.push('ce.starts_at <= ?');              params.push(to); }
  if (status && SESSION_STATUSES.includes(status as any)) { where.push('ce.status = ?'); params.push(status); }
  // #3742 stage 2: an Online occurrence belongs to no Center, so it is listed
  // under every Center filter (as a gym-wide manual event is, #478).
  if (center_id)            { where.push("(ce.center_id = ? OR (ce.center_id IS NULL AND ce.location_type = 'online'))"); params.push(center_id); }
  if (activity_type_id)     { where.push('ce.activity_type_id = ?');       params.push(activity_type_id); }
  if (space_id)             { where.push('ce.space_id = ?');               params.push(space_id); }
  if (trainer_membership_id){ where.push('ce.trainer_membership_id = ?'); params.push(trainer_membership_id); }
  const { rows } = await db.query(
    `${SESSION_SELECT} WHERE ${where.join(' AND ')} ORDER BY ce.starts_at ASC`,
    params,
  );
  // #4062: the occurrence's Activity name in the request's language.
  res.json(await localizeActivityNames(await attachServices(gymId, shapeRows(rows)), 'activity_type_id', 'class_type_name'));
});

classSessionsRouter.get('/:id', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { rows } = await db.query(
    `${SESSION_SELECT} WHERE ce.id = ? AND ce.gym_id = ? AND ce.deleted_at IS NULL`,
    [req.params.id, gymId],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Session not found' });
  res.json((await localizeActivityNames(await attachServices(gymId, [shapeRow(rows[0])]), 'activity_type_id', 'class_type_name'))[0]);
});

/**
 * #986: `currentTrainerId` is the trainer the occurrence already holds. A value
 * identical to it is not a new selection, so an edit that resends an unchanged
 * trainer cannot 400 because that person has since left the gym — the same rule
 * `PUT /activity-types/:id` applies to the Default Trainer.
 */
async function validateSessionRefs(
  gymId: string, body: any, centerId: number | null, currentTrainerId: number | null = null,
) {
  if (body.activity_type_id) {
    const { rows } = await db.query(
      "SELECT id, status FROM activity_types WHERE id = ? AND gym_id = ?",
      [body.activity_type_id, gymId],
    );
    if (rows.length === 0) return 'Activity type not found';
    if (rows[0].status !== 'active') return 'Activity type is inactive';
  }
  if (body.trainer_membership_id) {
    // #986: a trainer is an active staff member of this gym, whatever their
    // role — the same set `GET /trainers` offers the panel's lookup.
    const trainerId = Number(body.trainer_membership_id);
    if (trainerId !== currentTrainerId && !(await isAssignableTrainer(gymId, trainerId))) {
      return 'Trainer not found';
    }
  }
  if (body.space_id) {
    const { rows } = await db.query(
      "SELECT id, status, center_id FROM spaces WHERE id = ? AND gym_id = ? AND deleted_at IS NULL",
      [body.space_id, gymId],
    );
    if (rows.length === 0) return 'Space not found';
    if (rows[0].status !== 'active') return 'Space is inactive';
    if (rows[0].center_id !== centerId) return "Space does not belong to this session's center";
  }
  return null;
}

/**
 * #366: normalize + validate the optional `member_ids` field on session
 * creation — staff assigning Members directly (they become normal
 * calendar_event_bookings via the same force=true mechanism used for a
 * manual add, so capacity is never a hard block for staff).
 */
function normalizeMemberIds(body: any): number[] | string {
  if (!('member_ids' in body) || body.member_ids == null) return [];
  if (!Array.isArray(body.member_ids)) return 'member_ids must be an array of member ids';
  const ids: number[] = body.member_ids.map(Number);
  if (ids.some((id: number) => !Number.isInteger(id) || id <= 0)) return 'member_ids must contain positive integers';
  return [...new Set(ids)];
}

async function validateMemberIds(gymId: string, memberIds: number[]): Promise<string | null> {
  if (memberIds.length === 0) return null;
  const { rows } = await db.query(
    `SELECT id FROM members WHERE gym_id = ? AND deleted_at IS NULL AND id IN (${memberIds.map(() => '?').join(',')})`,
    [gymId, ...memberIds],
  );
  if (rows.length !== memberIds.length) return 'One or more member_ids were not found for this gym';
  return null;
}

classSessionsRouter.post('/', requireModuleWrite('CALENDAR'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { activity_type_id, trainer_membership_id, max_capacity_override,
          professional_service_id } = req.body;
  if (!activity_type_id || !req.body.starts_at || !req.body.ends_at) {
    return res.status(400).json({ error: 'activity_type_id, starts_at and ends_at are required' });
  }
  // #3951: an offset-less time is the gym's local time; a value with an offset is that instant.
  const times = await resolveRequestEventTimes(gymId, req.body);
  if (!times.ok) return res.status(400).json({ error: times.error, code: times.code, field: times.field });
  const starts_at = times.startsAt as Date;
  const ends_at = times.endsAt as Date;
  if (starts_at >= ends_at) {
    return res.status(400).json({ error: 'ends_at must be after starts_at' });
  }

  const cap = max_capacity_override != null && max_capacity_override !== '' ? parseInt(max_capacity_override, 10) : null;
  if (cap !== null && (isNaN(cap) || cap <= 0)) {
    return res.status(400).json({ error: 'max_capacity_override must be a positive integer' });
  }

  const memberIds = normalizeMemberIds(req.body);
  if (typeof memberIds === 'string') return res.status(400).json({ error: memberIds });

  const intensityInput = parseEventIntensityInput(req.body);
  if ('error' in intensityInput) return res.status(400).json({ error: intensityInput.error });

  // #3742: an occurrence is held where its Activity is unless the request says otherwise.
  const { rows: atLocation } = await db.query(
    'SELECT location_type FROM activity_types WHERE id = ? AND gym_id = ?',
    [activity_type_id, gymId],
  );
  const location = applyEventLocation(req.body, null, atLocation[0]?.location_type, null);
  if ('error' in location) return res.status(400).json({ error: location.error });

  try {
    // #3742 stage 2: an Online occurrence belongs to no Center.
    const resolvedCenterId = location.online ? null : await resolveCenterId(gymId, req, req.body.center_id);
    const err = await validateSessionRefs(gymId, req.body, resolvedCenterId);
    if (err) return res.status(err.includes('inactive') || err.includes('center') ? 400 : 404).json({ error: err });

    const memberErr = await validateMemberIds(gymId, memberIds);
    if (memberErr) return res.status(400).json({ error: memberErr });

    // Fetch activity type name for the title field (required on calendar_events).
    const { rows: atRows2 } = await db.query(
      'SELECT name, is_shareable, professional_service_id, intensity_level FROM activity_types WHERE id = ? AND gym_id = ?',
      [activity_type_id, gymId],
    );
    const activityTitle = atRows2[0]?.name ?? '';
    const newShareable = !!atRows2[0]?.is_shareable;

    // #647: an occurrence inherits the Activity Type's Professional Service,
    // and staff may override it on this one occurrence by sending the field.
    let serviceId: number | null;
    if ('professional_service_id' in req.body) {
      const parsedService = parseProfessionalServiceId(professional_service_id);
      if ('error' in parsedService) return res.status(400).json({ error: parsedService.error });
      const serviceErr = await validateProfessionalServiceId(gymId, parsedService.id);
      if (serviceErr) return res.status(400).json({ error: serviceErr });
      serviceId = parsedService.id;
    } else {
      serviceId = atRows2[0]?.professional_service_id ?? null;
    }
    // #3833: the occurrence starts with its Activity's intensity unless the
    // request names one of its own.
    const intensity = intensityInput.value !== undefined ? intensityInput.value : (atRows2[0]?.intensity_level ?? null);

    const trainerId  = trainer_membership_id ?? null;
    const spaceIdVal = req.body.space_id ?? null;
    const startsAtDate = starts_at;
    const endsAtDate   = ends_at;

    if (trainerId && spaceIdVal) {
      const row = await db.transaction(async (tx) => {
        await assertSlotAvailable(tx, {
          gymId, trainerId, spaceId: spaceIdVal,
          startsAt: startsAtDate, endsAt: endsAtDate, newShareable,
        });

        const { insertId } = await tx.query(
          `INSERT INTO calendar_events
           (gym_id, center_id, title, activity_type_id, trainer_membership_id, space_id, location_type,
            starts_at, ends_at, capacity, professional_service_id, intensity_level,
            created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [gymId, resolvedCenterId, activityTitle, activity_type_id, trainerId, spaceIdVal, location.locationType,
           startsAtDate, endsAtDate, cap, serviceId, intensity, actor],
        );
        for (const memberId of memberIds) {
          await bookMemberOnSession(gymId, memberId, insertId, true, false, tx, false, actor);
        }
        const { rows } = await tx.query(
          `${SESSION_SELECT} WHERE ce.id = ?`,
          [insertId],
        );
        return rows[0];
      });

      recordAudit(req, { action: 'create', entityType: 'class_session', entityId: row.id, next: row });
      return res.status(201).json(shapeRow(row));
    }

    const row = await db.transaction(async (tx) => {
      const { insertId } = await tx.query(
        `INSERT INTO calendar_events
         (gym_id, center_id, title, activity_type_id, trainer_membership_id, space_id, location_type,
          starts_at, ends_at, capacity, professional_service_id, intensity_level,
          created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [gymId, resolvedCenterId, activityTitle, activity_type_id, trainerId, spaceIdVal, location.locationType,
         startsAtDate, endsAtDate, cap, serviceId, intensity, actor],
      );
      for (const memberId of memberIds) {
        await bookMemberOnSession(gymId, memberId, insertId, true, false, tx, false, actor);
      }
      const { rows } = await tx.query(`${SESSION_SELECT} WHERE ce.id = ?`, [insertId]);
      return rows[0];
    });
    recordAudit(req, { action: 'create', entityType: 'class_session', entityId: row.id, next: row });
    res.status(201).json(shapeRow(row));
  } catch (e: any) {
    if (e.status) return res.status(e.status).json({ error: e.message, code: e.code, host_session_id: e.host_session_id });
    next(e);
  }
});

classSessionsRouter.put('/:id', requireModuleWrite('CALENDAR'), refuseSessionTakeover, async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { trainer_membership_id, max_capacity_override, activity_type_id, allows_shared_booking,
          professional_service_id, waitlist_mode, eligible_professional_service_ids } = req.body;
  // #3951: the same rule as on create; a field the request does not mention stays undefined.
  const times = await resolveRequestEventTimes(gymId, req.body);
  if (!times.ok) return res.status(400).json({ error: times.error, code: times.code, field: times.field });
  const starts_at = times.startsAt;
  const ends_at = times.endsAt;
  if (starts_at && ends_at && starts_at >= ends_at) {
    return res.status(400).json({ error: 'ends_at must be after starts_at' });
  }

  // #980 stage 3 §2 — the occurrence's own Eligible Professional Services.
  // Three answers, #896's for #896's reason: an absent key keeps what the
  // occurrence has (its own list, or its Activity Type's), an explicit `null`
  // is "follow the Activity Type again", and an array — an empty one included,
  // which under #973 `Q3 open` means any member may book this event — becomes
  // the occurrence's own list. Anything else is a 400, never a coercion.
  let eligibleIds: number[] | null | undefined;
  if ('eligible_professional_service_ids' in req.body) {
    if (eligible_professional_service_ids === null) {
      eligibleIds = null;
    } else if (!Array.isArray(eligible_professional_service_ids)) {
      return res.status(400).json({ error: 'eligible_professional_service_ids must be an array or null' });
    } else {
      eligibleIds = [];
      for (const value of eligible_professional_service_ids as unknown[]) {
        const parsed = parseProfessionalServiceId(value);
        if ('error' in parsed || parsed.id === null) {
          return res.status(400).json({ error: 'eligible_professional_service_ids must be positive integers' });
        }
        if (!eligibleIds.includes(parsed.id)) eligibleIds.push(parsed.id);
      }
    }
  }

  // #3833: the occurrence's own intensity; the Activity is never written here.
  const intensityInput = parseEventIntensityInput(req.body);
  if ('error' in intensityInput) return res.status(400).json({ error: intensityInput.error });
  const intensity = intensityInput.value;

  // #980 stage 2 §3 — the occurrence's own Waitlist setting, judged in the one
  // place that owns the vocabulary. Only a field the request sent changes it:
  // an absent key keeps what the occurrence is stored with, which for an event
  // written before this ticket is NULL and therefore still its Activity Type's
  // setting.
  let waitlistMode: WaitlistMode | null | undefined;
  if ('waitlist_mode' in req.body) {
    const parsedWaitlist = parseWaitlistModeInput(waitlist_mode);
    if ('error' in parsedWaitlist) return res.status(400).json({ error: parsedWaitlist.error });
    waitlistMode = parsedWaitlist.mode;
  }

  // #647: only an explicitly sent field changes the occurrence's Professional
  // Service. It is deliberately not re-inherited when `activity_type_id`
  // changes — an occurrence may legitimately have been retargeted by hand, and
  // silently overwriting that on an unrelated edit would lose the override.
  let serviceId: number | null | undefined;
  if ('professional_service_id' in req.body) {
    const parsedService = parseProfessionalServiceId(professional_service_id);
    if ('error' in parsedService) return res.status(400).json({ error: parsedService.error });
    const serviceErr = await validateProfessionalServiceId(gymId, parsedService.id);
    if (serviceErr) return res.status(400).json({ error: serviceErr });
    serviceId = parsedService.id;
  }

  try {
    // The `cur_*` aliases are the slot comparison's; the plain columns beside
    // them are #980 §11's — the row as it stands, which the audit diff below
    // compares against the row as it ends up.
    const { rows: existingRows } = await db.query(
      `SELECT ce.center_id, ce.trainer_membership_id AS cur_trainer, ce.space_id AS cur_space,
              ce.starts_at AS cur_starts, ce.ends_at AS cur_ends, ce.activity_type_id AS cur_activity,
              ce.activity_type_id, ce.trainer_membership_id, ce.space_id, ce.starts_at, ce.ends_at,
              ce.capacity, ce.intensity_level, ce.allows_shared_booking, ce.professional_service_id, ce.waitlist_mode, ce.location_type,
              ce.eligible_services_override, ${ELIGIBLE_SERVICES_JSON_SQL},
              at.name AS activity_name
       FROM calendar_events ce
       JOIN activity_types at ON at.id = ce.activity_type_id
       WHERE ce.id = ? AND ce.gym_id = ? AND ce.activity_type_id IS NOT NULL AND ce.deleted_at IS NULL`,
      [req.params.id, gymId],
    );
    if (existingRows.length === 0) return res.status(404).json({ error: 'Session not found' });
    const cur = withEligibleServices(existingRows[0]);
    (cur as any).service_capacity_summary = await serviceCapacitySummary(gymId, String(req.params.id));

    // #986's rule, one relation over: a service the occurrence is already
    // subject to (its own, or inherited) is not a *selection*, so re-sending
    // it unchanged never 400s because the gym has since switched it off. A
    // newly chosen one must be assignable — the same rule the Activity Type's
    // list and the single `professional_service_id` validate against.
    if (Array.isArray(eligibleIds)) {
      const stored = new Set(cur.eligible_professional_services.map((svc: EligibleService) => Number(svc.id)));
      for (const id of eligibleIds) {
        if (stored.has(id)) continue;
        const serviceErr = await validateProfessionalServiceId(gymId, id);
        if (serviceErr) return res.status(400).json({ error: serviceErr });
      }
    }

    // #3742: moving an occurrence Online clears its Space and (stage 2) its
    // Center in the same write.
    const location = applyEventLocation(req.body, cur.location_type, null, cur.cur_space, cur.center_id);
    if ('error' in location) return res.status(400).json({ error: location.error });
    const locationValue = location.changed ? location.locationType : null;

    // #3742 stage 2: a physical occurrence is held at a Center. One named in
    // the body moves it there; one coming back from Online with none takes the
    // write default (`x-center-id`, else the gym's sole active center).
    let centerId: number | null = cur.center_id ?? null;
    if (location.online) {
      centerId = null;
    } else if (('center_id' in req.body && req.body.center_id != null && req.body.center_id !== '') || cur.center_id == null) {
      try {
        centerId = await resolveCenterId(gymId, req, req.body.center_id);
      } catch (e: any) {
        return res.status(e.status ?? 400).json({ error: e.message });
      }
    }
    if (!location.online) req.body.center_id = centerId;
    const centerChanged = centerId !== (cur.center_id ?? null);

    const err = await validateSessionRefs(gymId, req.body, centerId, cur.cur_trainer ?? null);
    if (err) return res.status(err.includes('inactive') || err.includes('center') ? 400 : 404).json({ error: err });

    const effTrainer  = 'trainer_membership_id' in req.body ? (trainer_membership_id ?? null) : cur.cur_trainer;
    const effSpace    = 'space_id'               in req.body ? (req.body.space_id ?? null)      : cur.cur_space;
    const effStarts   = starts_at ?? cur.cur_starts;
    const effEnds     = ends_at   ?? cur.cur_ends;
    const effActivity = 'activity_type_id' in req.body ? activity_type_id : cur.cur_activity;

    const slotChanged = effTrainer !== cur.cur_trainer || effSpace !== cur.cur_space ||
      String(effStarts) !== String(cur.cur_starts) || String(effEnds) !== String(cur.cur_ends) ||
      effActivity !== cur.cur_activity;

    if (slotChanged && effTrainer && effSpace) {
      const { rows: atRows } = await db.query(
        'SELECT is_shareable FROM activity_types WHERE id = ? AND gym_id = ?',
        [effActivity, gymId],
      );
      const newShareable = !!atRows[0]?.is_shareable;

      const removed = await db.transaction(async (tx) => {
        await assertSlotAvailable(tx, {
          gymId, trainerId: effTrainer, spaceId: effSpace,
          startsAt: effStarts, endsAt: effEnds, excludeId: String(req.params.id), newShareable,
        });

        await tx.query(
          `UPDATE calendar_events SET
            activity_type_id      = COALESCE(?, activity_type_id),
            trainer_membership_id = IF(?, ?, trainer_membership_id),
            space_id              = IF(?, ?, space_id),
            location_type         = COALESCE(?, location_type),
            center_id             = IF(?, ?, center_id),
            starts_at             = COALESCE(?, starts_at),
            ends_at               = COALESCE(?, ends_at),
            capacity              = IF(?, ?, capacity),
            intensity_level       = IF(?, ?, intensity_level),
            professional_service_id = IF(?, ?, professional_service_id),
            waitlist_mode         = IF(?, ?, waitlist_mode),
            eligible_services_override = IF(?, ?, eligible_services_override),
            modified_at = UTC_TIMESTAMP(),
            modified_by = ?
           WHERE id = ? AND gym_id = ? AND activity_type_id IS NOT NULL`,
          [
            activity_type_id ?? null,
            'trainer_membership_id' in req.body ? 1 : 0, trainer_membership_id ?? null,
            'space_id'              in req.body ? 1 : 0, req.body.space_id ?? null,
            locationValue,
            centerChanged ? 1 : 0, centerId,
            starts_at ?? null,
            ends_at   ?? null,
            'max_capacity_override' in req.body ? 1 : 0,
            max_capacity_override != null && max_capacity_override !== '' ? parseInt(max_capacity_override, 10) : null,
            intensity !== undefined ? 1 : 0, intensity ?? null,
            serviceId !== undefined ? 1 : 0, serviceId ?? null,
            waitlistMode !== undefined ? 1 : 0, waitlistMode ?? null,
            eligibleIds !== undefined ? 1 : 0, Array.isArray(eligibleIds) ? 1 : 0,
            actor,
            req.params.id, gymId,
          ],
        );
        await writeEligibleServices(tx, gymId, String(req.params.id), eligibleIds);

        return waitlistModeClosesQueue(waitlistMode)
          ? emptyWaitlistQueue(tx, gymId, String(req.params.id), actor)
          : [];
      });

      alertWaitlistClosed(gymId, removed, Number(req.params.id), cur);
      return res.json(shapeRow(await readSessionAndAudit(req, gymId, cur, waitlistAuditExtra(removed))));
    }

    // §9 — the write and the waiting list it empties are one transaction, so a
    // failure leaves the occurrence and its queue exactly as they were rather
    // than removing members from a waitlist that is still open.
    const result = await db.transaction(async (tx) => {
      const { rowCount } = await tx.query(
        `UPDATE calendar_events SET
          activity_type_id       = COALESCE(?, activity_type_id),
          trainer_membership_id  = IF(?, ?, trainer_membership_id),
          space_id               = IF(?, ?, space_id),
          location_type          = COALESCE(?, location_type),
          center_id              = IF(?, ?, center_id),
          starts_at              = COALESCE(?, starts_at),
          ends_at                = COALESCE(?, ends_at),
          capacity               = IF(?, ?, capacity),
          intensity_level        = IF(?, ?, intensity_level),
          allows_shared_booking  = IF(?, ?, allows_shared_booking),
          professional_service_id = IF(?, ?, professional_service_id),
          waitlist_mode          = IF(?, ?, waitlist_mode),
          eligible_services_override = IF(?, ?, eligible_services_override),
          modified_at = UTC_TIMESTAMP(),
          modified_by = ?
         WHERE id = ? AND gym_id = ? AND activity_type_id IS NOT NULL`,
        [
          activity_type_id ?? null,
          'trainer_membership_id' in req.body ? 1 : 0, trainer_membership_id ?? null,
          'space_id'              in req.body ? 1 : 0, req.body.space_id ?? null,
          locationValue,
          centerChanged ? 1 : 0, centerId,
          starts_at ?? null,
          ends_at   ?? null,
          'max_capacity_override' in req.body ? 1 : 0,
          max_capacity_override != null && max_capacity_override !== '' ? parseInt(max_capacity_override, 10) : null,
          intensity !== undefined ? 1 : 0, intensity ?? null,
          'allows_shared_booking' in req.body ? 1 : 0, allows_shared_booking ? 1 : 0,
          serviceId !== undefined ? 1 : 0, serviceId ?? null,
          waitlistMode !== undefined ? 1 : 0, waitlistMode ?? null,
          eligibleIds !== undefined ? 1 : 0, Array.isArray(eligibleIds) ? 1 : 0,
          actor,
          req.params.id, gymId,
        ],
      );
      if (rowCount === 0) return { rowCount, removed: [] as number[] };
      await writeEligibleServices(tx, gymId, String(req.params.id), eligibleIds);
      const removed = waitlistModeClosesQueue(waitlistMode)
        ? await emptyWaitlistQueue(tx, gymId, String(req.params.id), actor)
        : [];
      return { rowCount, removed };
    });
    if (result.rowCount === 0) return res.status(404).json({ error: 'Session not found' });
    alertWaitlistClosed(gymId, result.removed, Number(req.params.id), cur);
    res.json(shapeRow(await readSessionAndAudit(req, gymId, cur, waitlistAuditExtra(result.removed))));
  } catch (e: any) {
    if (e.status) return res.status(e.status).json({ error: e.message, code: e.code, host_session_id: e.host_session_id });
    next(e);
  }
});

classSessionsRouter.put('/:id/sharing-authorized', requireModuleWrite('CALENDAR'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { authorized } = req.body;
  if (typeof authorized !== 'boolean') return res.status(400).json({ error: 'authorized (boolean) is required' });

  try {
    const { rows: sessionRows } = await db.query(
      `SELECT ce.id, ce.trainer_membership_id, ce.space_id, ce.starts_at, ce.ends_at
       FROM calendar_events ce WHERE ce.id = ? AND ce.gym_id = ? AND ce.activity_type_id IS NOT NULL AND ce.deleted_at IS NULL`,
      [req.params.id, gymId],
    );
    if (sessionRows.length === 0) return res.status(404).json({ error: 'Session not found' });
    const session = sessionRows[0];

    if (!authorized && session.trainer_membership_id && session.space_id) {
      const { rows: concurrent } = await db.query(
        `SELECT COUNT(*) AS cnt FROM calendar_events ce
         WHERE ce.gym_id = ? AND ce.trainer_membership_id = ? AND ce.space_id = ?
           AND ce.starts_at = ? AND ce.ends_at = ?
           AND ce.activity_type_id IS NOT NULL
           AND ce.status <> 'cancelled' AND ce.deleted_at IS NULL AND ce.id <> ?`,
        [gymId, session.trainer_membership_id, session.space_id, session.starts_at, session.ends_at, req.params.id],
      );
      if (Number(concurrent[0].cnt) > 0) {
        return res.status(409).json({
          error: 'Cannot disable sharing while concurrent sessions exist for this slot. Resolve the concurrent sessions first.',
          code: 'concurrent_sessions_exist',
        });
      }
    }

    await db.query(
      `UPDATE calendar_events SET allows_shared_booking = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
       WHERE id = ? AND gym_id = ? AND activity_type_id IS NOT NULL`,
      [authorized ? 1 : 0, actor, req.params.id, gymId],
    );

    recordAudit(req, { action: 'update', entityType: 'class_session', entityId: req.params.id, next: { allows_shared_booking: authorized } });
    const { rows } = await db.query(
      `${SESSION_SELECT} WHERE ce.id = ? AND ce.gym_id = ?`,
      [req.params.id, gymId],
    );
    res.json(shapeRow(rows[0]));
  } catch (e) { next(e); }
});

/**
 * #1391: send a communication to the members booked on an occurrence.
 *
 * Gated three times, all server-side: the `calendar.staff_communications`
 * feature flag (off → 403), the feature's own write level (Admin, Trainers,
 * Front Desk and Nutritionist; nobody else), and the tenant scope of the
 * query. Recipients are derived here from `booked` bookings — the client sends
 * no member ids — and a waitlisted member is owed nothing, as for every other
 * event alert. The rows are written awaited (`recordNotifications`), so a 200
 * means they exist; the push copy is the writer's own courtesy.
 */
classSessionsRouter.post(
  '/:id/communications',
  requireFeatureEnabled(STAFF_COMMUNICATIONS_FEATURE),
  requireFeatureWrite(STAFF_COMMUNICATIONS_FEATURE, 'CALENDAR'),
  async (req, res, next) => {
    try {
      const ctx = getTenantContext(req);
      const { gymId } = ctx;
      const parsed = parseCommunicationInput(req.body);
      if (!parsed.ok) return res.status(400).json({ error: parsed.error });

      const { rows: sessionRows } = await db.query(
        `SELECT id, status, starts_at FROM calendar_events
         WHERE id = ? AND gym_id = ? AND activity_type_id IS NOT NULL AND deleted_at IS NULL`,
        [req.params.id, gymId],
      );
      if (sessionRows.length === 0) return res.status(404).json({ error: 'Session not found' });
      const session = sessionRows[0];
      if (session.status === 'cancelled') {
        return res.status(409).json({ error: 'Cannot send a communication for a cancelled event' });
      }

      const { rows: bookedRows } = await db.query(
        `SELECT DISTINCT ceb.member_id FROM calendar_event_bookings ceb
           JOIN calendar_events ce ON ce.id = ceb.calendar_event_id
         WHERE ceb.calendar_event_id = ? AND ceb.gym_id = ? AND ceb.status IN ('booked','pre_booked')
           AND ceb.member_id IS NOT NULL -- #4877: a Trial Guest has no account to alert
           AND ${rosterScope(ctx)('ceb.member_id', 'ce')}`,
        [req.params.id, gymId],
      );
      const memberIds: number[] = bookedRows.map((r: any) => r.member_id);
      const eventId = Number(req.params.id);
      // #3803: who wrote it, so the Members App can show the sender.
      const sender = await loadCommunicationSender(ctx);

      const recipients = await recordNotifications(gymId, memberIds.map((memberId) => ({
        memberId,
        type: 'staff_message' as const,
        entityType: 'session' as const,
        entityId: eventId,
        payload: { ...communicationPayloadFields(parsed), ...sender, starts_at: session.starts_at },
      })));

      recordAudit(req, {
        action: 'send_communication',
        entityType: 'class_session',
        entityId: req.params.id,
        next: { title: parsed.title, recipients },
      });
      res.json({ recipients });
    } catch (e) { next(e); }
  },
);

classSessionsRouter.post('/:id/cancel', requireModuleWrite('CALENDAR'), async (req, res) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const reason = String(req.body?.cancellation_reason ?? '').trim();

  const { rows: sessionRows } = await db.query(
    `SELECT ce.id, ce.status, ce.starts_at, at.name AS title,
            (ce.ends_at <= UTC_TIMESTAMP()) AS has_ended
     FROM calendar_events ce
     JOIN activity_types at ON at.id = ce.activity_type_id
     WHERE ce.id = ? AND ce.gym_id = ? AND ce.status <> 'cancelled' AND ce.deleted_at IS NULL`,
    [req.params.id, gymId],
  );
  if (sessionRows.length === 0) return res.status(404).json({ error: 'Session not found or already cancelled' });

  const session = sessionRows[0];
  // #1666: an event that has already ended (by its end time, so one in progress
  // is not past) is only re-statused: no reason is needed and nobody is told.
  const pastEvent = Number(session.has_ended) === 1;
  if (!pastEvent && !reason) return res.status(400).json({ error: 'cancellation_reason is required' });
  const storedReason = reason || null;
  const eventId = Number(req.params.id);
  // #4601: the status, the bookings and the balances move together — one
  // transaction, so a failure leaves the event and everyone on it as they were.
  // The `status <> 'cancelled'` guard makes a retry or a concurrent cancel a
  // 404 that touches nothing, so no session is ever returned twice.
  const cancelled = await db.transaction(async (tx) => {
    const { rowCount } = await tx.query(
      `UPDATE calendar_events SET status = 'cancelled', cancellation_reason = ?,
              modified_at = UTC_TIMESTAMP(), modified_by = ?
       WHERE id = ? AND gym_id = ? AND activity_type_id IS NOT NULL
         AND status <> 'cancelled' AND deleted_at IS NULL`,
      [storedReason, actor, eventId, gymId],
    );
    if (rowCount === 0) return null;
    // #1666: an ended event is only re-statused — its bookings and attendance
    // are the record of a class that ran, so nothing on them is undone; only a
    // unit still `reserved` is released (#2605).
    if (pastEvent) {
      const releasedReservations = await releaseEventReservations(tx, gymId, eventId);
      return { placeMemberIds: [], cancelledMemberIds: [], returnedSessions: 0, releasedReservations };
    }
    // #4601: every booked, Pre-booked and waitlisted row is cancelled, the
    // sessions they spent are returned and the reservations released (#2605).
    return cancelEventBookings(tx, gymId, eventId, actor);
  });
  if (!cancelled) return res.status(404).json({ error: 'Session not found or already cancelled' });

  if (!pastEvent) {
    sendBulkNotification(gymId, cancelled.placeMemberIds, 'event_cancelled', 'session', eventId, {
      title: session.title,
      starts_at: session.starts_at,
      reason,
    });
  }

  // #977 §14: the audit row names the transition, not just its destination —
  // `previous`/`next` are what make `Scheduled → Cancelled` readable in the
  // Audit Log, and the actor and timestamp are `recordAudit`'s own.
  recordAudit(req, {
    action: 'cancel',
    entityType: 'class_session',
    entityId: req.params.id,
    previous: { status: session.status },
    next: {
      status: 'cancelled',
      cancellation_reason: storedReason,
      cancelled_member_ids: cancelled.cancelledMemberIds,
      returned_sessions: cancelled.returnedSessions,
    },
  });
  res.status(204).send();
});

/**
 * #979 — undo a cancellation: `Cancelled → Scheduled`, on the same row.
 *
 * The counterpart of `POST /:id/cancel` above, and deliberately the only way
 * back: `Completed` is reserved for an event that actually took place (§3), so
 * this writes `scheduled` and nothing else invents a fifth state.
 *
 * **Nothing is restored, and that is the point** (#4601, which replaced
 * #979's "nothing was removed"). Cancelling a session cancels its booked,
 * Pre-booked and waitlisted rows and gives their Professional Service balances
 * back, so the reactivated session comes back empty: members book again, and
 * reactivation inserts nothing at all — no booking, no waitlist entry, no
 * second event (§11). The booking read below exists to *report* whatever is
 * still live on the row — an ended event's cancellation keeps its bookings
 * and attendance (#1666), and so did every cancellation before #4601 — for
 * the member alert and the audit row, never to rebuild anything.
 *
 * Two things it does guard. The row is flipped under `status = 'cancelled'` in
 * the WHERE, so two concurrent reactivations settle to one (the loser gets the
 * same 409 as a session that was never cancelled). And the cancellation freed
 * the trainer/space slot — `assertSlotAvailable()`'s query, and every conflict
 * check in this router, skips `cancelled` rows — so another session may have
 * taken it in the meantime; re-occupying it goes through the same rule a
 * create or a reschedule does rather than silently double-booking a trainer.
 *
 * A past cancelled event is reactivatable on purpose: "cancelled by mistake"
 * is most often noticed after the class should have run, and refusing would
 * leave no way to put yesterday's session back and mark its attendance. It
 * reads `scheduled` until the next cleanup run decides it (`completed` or
 * `not_used`) exactly as any other ended event — #4498's job, not this route's.
 */
classSessionsRouter.post('/:id/reactivate', requireModuleWrite('CALENDAR'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  try {
    const { rows: sessionRows } = await db.query(
      `SELECT ce.id, ce.status, ce.cancellation_reason, ce.starts_at, ce.ends_at,
              ce.trainer_membership_id, ce.space_id, at.name AS title, at.is_shareable
       FROM calendar_events ce
       JOIN activity_types at ON at.id = ce.activity_type_id
       WHERE ce.id = ? AND ce.gym_id = ? AND ce.deleted_at IS NULL`,
      [req.params.id, gymId],
    );
    if (sessionRows.length === 0) return res.status(404).json({ error: 'Session not found' });
    const session = sessionRows[0];
    if (session.status !== 'cancelled') {
      return res.status(400).json({
        error: 'Only a cancelled event can be reactivated',
        code: 'not_cancelled',
        status_was: session.status,
      });
    }

    const bookings = await db.transaction(async (tx) => {
      if (session.trainer_membership_id && session.space_id) {
        await assertSlotAvailable(tx, {
          gymId,
          trainerId: session.trainer_membership_id,
          spaceId: session.space_id,
          startsAt: session.starts_at,
          endsAt: session.ends_at,
          excludeId: session.id,
          newShareable: !!session.is_shareable,
        });
      }

      const { rowCount } = await tx.query(
        `UPDATE calendar_events
         SET status = 'scheduled', cancellation_reason = NULL,
             modified_at = UTC_TIMESTAMP(), modified_by = ?
         WHERE id = ? AND gym_id = ? AND activity_type_id IS NOT NULL AND status = 'cancelled'`,
        [actor, session.id, gymId],
      );
      // Lost a race with another reactivation (or a status write in between):
      // the row is no longer cancelled, so there is nothing to undo.
      if (rowCount === 0) {
        throw Object.assign(new Error('Only a cancelled event can be reactivated'), {
          status: 409, code: 'not_cancelled',
        });
      }

      const { rows } = await tx.query(
        `SELECT member_id, status FROM calendar_event_bookings
         WHERE calendar_event_id = ? AND gym_id = ? AND member_id IS NOT NULL
           AND status IN ('booked','pre_booked','waitlisted')`,
        [session.id, gymId],
      );
      return rows;
    });

    const bookedMemberIds    = bookings.filter((b: any) => holdsPlace(b.status)).map((b: any) => b.member_id);
    const waitlistMemberIds  = bookings.filter((b: any) => b.status === 'waitlisted').map((b: any) => b.member_id);

    // §6 — the members whose *booking* the cancellation affected, which is the
    // same set `event_cancelled` was sent to above. A waitlisted member was
    // never told the class was cancelled and has no booking to have restored,
    // so telling them one was would be wrong; their place in the queue is
    // still theirs either way (§5). Since #4601 cancelling an event that has
    // not ended takes every booking with it, so this set is empty for one.
    sendBulkNotification(gymId, bookedMemberIds, 'event_reactivated', 'session', Number(req.params.id), {
      title: session.title,
      starts_at: session.starts_at,
    });

    // §9 — the transition, both ways round, plus who still holds a place. The
    // actor, the timestamp and the event id are `recordAudit`'s own, and the
    // cancellation reason is preserved here because the column it was in is
    // cleared: the audit log is the only record of why the event was cancelled
    // in the first place.
    recordAudit(req, {
      action: 'reactivate',
      entityType: 'class_session',
      entityId: req.params.id,
      previous: { status: 'cancelled', cancellation_reason: session.cancellation_reason ?? null },
      next: {
        status: 'scheduled',
        cancellation_reason: null,
        restored_member_ids: bookedMemberIds,
        restored_waitlist_member_ids: waitlistMemberIds,
      },
    });

    const { rows } = await db.query(
      `${SESSION_SELECT} WHERE ce.id = ? AND ce.gym_id = ?`,
      [req.params.id, gymId],
    );
    res.json(shapeRow(rows[0]));
  } catch (e: any) {
    if (e.status) return res.status(e.status).json({ error: e.message, code: e.code, host_session_id: e.host_session_id });
    next(e);
  }
});

// ─── Event image (#1382) ─────────────────────────────────────────────────────
// `POST`/`DELETE /:id/image` are the only writers of `calendar_events.image_url`.
// The override is the event's alone: the Activity's image and every other
// event's object are never written or deleted (`calendar-event-image-storage.ts`).

const EVENT_IMAGE_ROLES = ['admin', 'front_desk', 'trainer_performance'] as const;

async function loadEventForImage(req: Request, res: any, requirePrefix: boolean, manual = false) {
  const { gymId } = getTenantContext(req);
  // A session (`classSessionsRouter`) always has an Activity; a standalone event
  // (`calendarEventsRouter`, #1765) never does -- the two routers are each other's 404.
  const { rows } = await db.query(
    `SELECT ce.id, ce.image_url, ce.image_thumbnail_url,
            COALESCE(NULLIF(TRIM(ce.title), ''), at.name, 'event') AS name
       FROM calendar_events ce LEFT JOIN activity_types at ON at.id = ce.activity_type_id
      WHERE ce.id = ? AND ce.gym_id = ? AND ce.deleted_at IS NULL
        AND ce.activity_type_id IS ${manual ? '' : 'NOT '}NULL`,
    [req.params.id, gymId],
  );
  const row = rows[0];
  if (!row) { res.status(404).json({ error: manual ? 'Calendar event not found' : 'Session not found' }); return null; }
  const folderPrefix = await gymStorageFolderPrefix(gymId);
  if (!folderPrefix && requirePrefix) {
    res.status(ACTIVITY_STORAGE_NOT_INITIALIZED.status).json(ACTIVITY_STORAGE_NOT_INITIALIZED.body);
    return null;
  }
  return {
    gymId, folderPrefix,
    event: { id: row.id, name: row.name, image_url: row.image_url, image_thumbnail_url: row.image_thumbnail_url },
  };
}

async function readSessionRow(gymId: string, id: number | string) {
  const { rows } = await db.query(`${SESSION_SELECT} WHERE ce.id = ? AND ce.gym_id = ?`, [id, gymId]);
  return shapeRow(rows[0]);
}

classSessionsRouter.post('/:id/image', requireRole(...EVENT_IMAGE_ROLES), activityImageUploadRateLimit, activityImageBodyParser, async (req, res, next) => {
  try {
    const parsed = await parseActivityImageRequest(req);
    if (isActivityImageRefusal(parsed)) return res.status(parsed.status).json(parsed.body);
    const context = await loadEventForImage(req, res, true);
    if (!context) return;
    const { gymId, event } = context;
    const stored = await storeEventImage({
      gymId, folderPrefix: context.folderPrefix as string, event, images: parsed,
      modifiedBy: resolveRequestActor(getTenantContext(req)),
    });
    if (isActivityImageRefusal(stored)) return res.status(stored.status).json(stored.body);
    recordAudit(req, {
      action: 'update', entityType: 'class_session', entityId: event.id,
      previous: { image_url: event.image_url }, next: { image_url: stored },
    });
    res.json(await readSessionRow(gymId, event.id));
  } catch (err) { next(err); }
});

classSessionsRouter.delete('/:id/image', requireRole(...EVENT_IMAGE_ROLES), async (req, res, next) => {
  try {
    const context = await loadEventForImage(req, res, false);
    if (!context) return;
    const { gymId, folderPrefix, event } = context;
    await clearEventImage({ gymId, folderPrefix, event, modifiedBy: resolveRequestActor(getTenantContext(req)) });
    recordAudit(req, {
      action: 'update', entityType: 'class_session', entityId: event.id,
      previous: { image_url: event.image_url }, next: { image_url: null },
    });
    res.json(await readSessionRow(gymId, event.id));
  } catch (err) { next(err); }
});

classSessionsRouter.post('/:id/bulk-present',
  requireRole('admin', 'front_desk', 'trainer_performance'),
  async (req, res) => {
    const ctx = getTenantContext(req);
    const { gymId, gymMembershipId } = ctx;
    const { rows: session } = await db.query(
      "SELECT id FROM calendar_events WHERE id = ? AND gym_id = ? AND activity_type_id IS NOT NULL AND deleted_at IS NULL",
      [req.params.id, gymId],
    );
    if (session.length === 0) return res.status(404).json({ error: 'Session not found' });

    // #1189 stage 3: attendance is what spends a session, so each booking
    // marked present here spends one (idempotent per booking).
    const actor = resolveRequestActor(ctx);
    const rowCount = await db.transaction(async (tx) => {
      const { rows: pending } = await tx.query(
        `SELECT ceb.id FROM calendar_event_bookings ceb
           JOIN calendar_events ce ON ce.id = ceb.calendar_event_id
          WHERE ceb.calendar_event_id = ? AND ceb.gym_id = ? AND ceb.status IN ('booked','pre_booked')
            AND ceb.attendance_status = 'pending' AND ${rosterScope(ctx)('ceb.member_id', 'ce')} FOR UPDATE OF ceb`,
        [req.params.id, gymId],
      );
      if (pending.length === 0) return 0;
      const { rowCount: updated } = await tx.query(
        `UPDATE calendar_event_bookings
         SET attendance_status = 'present',
             attendance_recorded_at = UTC_TIMESTAMP(),
             attendance_recorded_by_membership_id = ?,
             modified_at = UTC_TIMESTAMP(),
             modified_by = ?
         WHERE id IN (${pending.map(() => '?').join(',')}) AND gym_id = ?`,
        [gymMembershipId, actor, ...pending.map((b: any) => b.id), gymId],
      );
      for (const b of pending) await spendSessionForBooking(tx, gymId, Number(b.id), 'attendance', actor);
      return updated;
    });
    res.json({ updated: rowCount });
  },
);

classSessionsRouter.post('/:id/walk-in',
  requireRole('admin', 'front_desk', 'trainer_performance'),
  async (req, res, next) => {
    const ctx = getTenantContext(req);
    const { gymId, gymMembershipId } = ctx;
    const { member_id } = req.body;
    if (!member_id) return res.status(400).json({ error: 'member_id is required' });

    try {
      const { rows: memberRows } = await db.query(
        'SELECT id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
        [member_id, gymId],
      );
      if (memberRows.length === 0) return res.status(404).json({ error: 'Member not found' });

      const bookingId = await db.transaction(async (tx) => {
        const { rows: existing } = await tx.query(
          "SELECT id FROM calendar_event_bookings WHERE calendar_event_id = ? AND member_id = ? AND status <> 'cancelled' FOR UPDATE",
          [req.params.id, member_id],
        );
        if (existing.length > 0) {
          throw Object.assign(new Error('Member already has an active booking for this session — use the attendance endpoint instead'), { status: 409 });
        }

        const booking = await bookMemberOnSession(gymId, member_id, Number(req.params.id), true, false, tx, false, resolveRequestActor(ctx));
        await tx.query(
          `UPDATE calendar_event_bookings
           SET attendance_status = 'present',
               attendance_recorded_at = UTC_TIMESTAMP(),
               attendance_recorded_by_membership_id = ?,
               modified_at = UTC_TIMESTAMP(),
               modified_by = ?
           WHERE id = ?`,
          [gymMembershipId, resolveRequestActor(ctx), booking.id],
        );
        // #1189 stage 3: a walk-in is attendance, so it spends a session.
        await spendSessionForBooking(tx, gymId, booking.id, 'attendance', resolveRequestActor(ctx));
        return booking.id;
      });

      const { rows } = await db.query(
        `${SESSION_SELECT} WHERE ce.id = ? AND ce.gym_id = ?`,
        [req.params.id, gymId],
      );
      res.status(201).json({ booking_id: bookingId, session: rows[0] });
    } catch (err: any) {
      if (err.status) return res.status(err.status).json({ error: err.message });
      next(err);
    }
  },
);

classSessionsRouter.put('/:id/effective-trainer', requireModuleWrite('CALENDAR'), refuseSessionTakeover, async (req, res) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { trainer_membership_id } = req.body;

  // #986: whoever is covering the session is an active staff member of this
  // gym, read through the one rule the picker reads.
  if (trainer_membership_id != null) {
    if (!(await isAssignableTrainer(gymId, Number(trainer_membership_id)))) {
      return res.status(404).json({ error: 'Trainer not found' });
    }
  }

  const { rows: prev } = await db.query(
    "SELECT effective_trainer_membership_id FROM calendar_events WHERE id = ? AND gym_id = ? AND activity_type_id IS NOT NULL AND deleted_at IS NULL",
    [req.params.id, gymId],
  );
  if (prev.length === 0) return res.status(404).json({ error: 'Session not found' });

  await db.query(
    `UPDATE calendar_events
     SET effective_trainer_membership_id = ?,
         effective_trainer_confirmed_at  = IF(? IS NOT NULL, UTC_TIMESTAMP(), effective_trainer_confirmed_at),
         modified_at = UTC_TIMESTAMP(),
         modified_by = ?
     WHERE id = ? AND gym_id = ? AND activity_type_id IS NOT NULL`,
    [trainer_membership_id ?? null, trainer_membership_id ?? null, actor, req.params.id, gymId],
  );

  recordAudit(req, {
    action: 'update',
    entityType: 'class_session',
    entityId: req.params.id,
    previous: { effective_trainer_membership_id: prev[0].effective_trainer_membership_id },
    next: { effective_trainer_membership_id: trainer_membership_id ?? null },
  });

  const { rows } = await db.query(
    `${SESSION_SELECT} WHERE ce.id = ? AND ce.gym_id = ?`,
    [req.params.id, gymId],
  );
  res.json(shapeRow(rows[0]));
});

classSessionsRouter.post('/:id/complete', requireModuleWrite('CALENDAR'), async (req, res) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);

  const { rows: sessionRows } = await db.query(
    "SELECT id, status, trainer_membership_id, effective_trainer_membership_id, professional_service_id FROM calendar_events WHERE id = ? AND gym_id = ? AND activity_type_id IS NOT NULL AND deleted_at IS NULL",
    [req.params.id, gymId],
  );
  if (sessionRows.length === 0) return res.status(404).json({ error: 'Session not found' });
  const session = sessionRows[0];

  if (session.status === 'completed') return res.status(400).json({ error: 'Session is already completed' });
  if (session.status === 'cancelled') return res.status(400).json({ error: 'Cancelled sessions cannot be completed' });

  // #2293: an activity delivered by a Professional Service with a Minimum
  // Participants does not take place below it, so it cannot be confirmed as held.
  // Staff cancel it instead. No minimum (NULL) keeps today's behaviour.
  if (session.professional_service_id != null) {
    const { rows: minRows } = await db.query(
      `SELECT ps.min_participants,
              (SELECT COUNT(*) FROM calendar_event_bookings ceb WHERE ceb.calendar_event_id = ? AND ceb.status IN ('booked','pre_booked')) AS booked_count
         FROM professional_services ps WHERE ps.id = ?`,
      [session.id, session.professional_service_id],
    );
    const min = minRows[0]?.min_participants;
    const booked = Number(minRows[0]?.booked_count ?? 0);
    if (min != null && booked < min) {
      return res.status(409).json({
        error: 'Minimum participants not reached',
        code: 'minimum_participants_not_met',
        min_participants: min,
        booked_count: booked,
      });
    }
  }

  // #1382: unconfirmed attendance never blocks completion — the panel warns once
  // and lets staff decide. The attendance rows are left exactly as they are
  // (nobody is converted to present or absent). A missing trainer still blocks.
  const missingTrainer = session.trainer_membership_id == null && session.effective_trainer_membership_id == null;

  if (missingTrainer) {
    return res.status(400).json({
      error: 'Cannot complete session',
      missing_trainer: missingTrainer,
    });
  }

  await db.query(
    "UPDATE calendar_events SET status = 'completed', modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ? AND activity_type_id IS NOT NULL AND status NOT IN ('completed', 'cancelled')",
    [actor, req.params.id, gymId],
  );

  // #977 §11/§14: who confirmed the session and when are the audit row's
  // (plus `modified_by` above) — there is no second
  // `completed_by` column, and `previous` is what makes the transition
  // readable rather than only its destination.
  recordAudit(req, {
    action: 'complete',
    entityType: 'class_session',
    entityId: req.params.id,
    previous: { status: session.status },
    next: { status: 'completed' },
  });
  const { rows } = await db.query(
    `${SESSION_SELECT} WHERE ce.id = ? AND ce.gym_id = ?`,
    [req.params.id, gymId],
  );
  res.json(shapeRow(rows[0]));
});

// ─── calendarEventsRouter ─────────────────────────────────────────────────────

const EVENT_SELECT = `
  SELECT
    ce.*,
    at.name   AS activity_type_name,
    at.color  AS activity_type_color,
    at.image_url AS activity_image_url,
    at.public_event AS activity_public_event,
    ps.name   AS professional_service_name,
    -- #4608: the event's minimum is its delivering service's Minimum Participants (#2293).
    ps.min_participants AS min_participants,
    ${ELIGIBLE_SERVICES_JSON_SQL},
    sp.name   AS space_name,
    c.name    AS center_name,
    gm.name   AS trainer_name,
    -- #4576: what the shared participants section of the event panel reads, by
    -- the one capacity rule (#3735) and the same Waitlist fallback a session has.
    ${effectiveEventCapacitySql()} AS effective_capacity,
    COALESCE(ce.waitlist_mode, at.waitlist_mode) AS effective_waitlist_mode,
    -- #977: a manual calendar entry is as bookable as a session (#503 stage 1
    -- dropped the kind discriminator), so it has the same two booking
    -- aggregates -- what the Full badge and section 9's waitlist line read.
    (SELECT COUNT(*) FROM calendar_event_bookings ceb WHERE ceb.calendar_event_id = ce.id AND ceb.status IN ('booked','pre_booked'))     AS booked_count,
    (SELECT COUNT(*) FROM calendar_event_bookings ceb WHERE ceb.calendar_event_id = ce.id AND ceb.status = 'waitlisted') AS waitlist_count
  FROM calendar_events ce
  LEFT JOIN activity_types  at   ON at.id   = ce.activity_type_id
  LEFT JOIN professional_services ps ON ps.id = ce.professional_service_id
  LEFT JOIN spaces           sp  ON sp.id   = ce.space_id
  LEFT JOIN centers          c   ON c.id    = ce.center_id
  LEFT JOIN gym_memberships gm   ON gm.id   = ce.trainer_membership_id
`;

/**
 * #4062: a calendar entry as every `/calendar-events` read and write answers it —
 * `translations`, `display_title` and `display_description` in the request's
 * language, and its Activity's name (`activity_type_name`) localized.
 */
async function shapeEventResponse(rows: any[]): Promise<any[]> {
  const locale = currentRequestLocale() ?? BASE_LOCALE;
  const shaped = await attachProductTranslations('calendar_event', shapeRows(rows), locale);
  return localizeActivityNames(shaped, 'activity_type_id', 'activity_type_name', locale);
}

type EventTranslations = Record<string, { name: string; description: string | null }>;

/**
 * #2559: the event-type fields of a manual event's body, judged once for POST
 * and PUT. `undefined` means the request did not mention the type (legacy
 * clients keep the old behaviour); otherwise the columns it implies — a
 * Professional Services Based event carries its service list and no capacity,
 * Public and Private carry a capacity and no list.
 */
async function parseEventTypeFields(gymId: string, body: any):
  Promise<{ error: string } | { fields?: { type: string | null; capacity: number | null; serviceIds: number[]; primaryServiceId: number | null } }> {
  if (!('event_type' in body)) return {};
  const t = parseCalendarEventType(body.event_type);
  if ('error' in t) return t;
  const cap = parseEventCapacity(body.capacity);
  if ('error' in cap) return cap;
  const svc = parseEventServiceIds(body.eligible_professional_service_ids);
  if ('error' in svc) return svc;
  if (t.type === 'professional_services') {
    for (const id of svc.ids) {
      const err = await validateProfessionalServiceId(gymId, id);
      if (err) return { error: err };
    }
    return { fields: { type: t.type, capacity: null, serviceIds: svc.ids, primaryServiceId: svc.ids[0] ?? null } };
  }
  return { fields: { type: t.type, capacity: t.type ? cap.capacity : null, serviceIds: [], primaryServiceId: null } };
}

/**
 * #4544: a standalone event's Space and Trainer are judged by the rules an
 * Activity occurrence's are (`validateSessionRefs()`): the Space exists in this
 * gym and is active, and the Trainer is an assignable one (#986). A gym-wide
 * entry may hold no Center, so the Center rule is the Admin form's own: a Space
 * that belongs to a Center is refused beside a different Center (a Space with
 * no Center goes anywhere). Only a value the write changes is judged — a Space
 * or Trainer the event already holds never 400s an unrelated edit after it has
 * since been deactivated.
 */
async function validateStandaloneRefs(
  gymId: string,
  next: { spaceId: unknown; trainerId: unknown; centerId: unknown },
  current: { spaceId: unknown; trainerId: unknown; centerId: unknown } | null,
): Promise<string | null> {
  const same = (a: unknown, b: unknown) => (a == null ? null : Number(a)) === (b == null ? null : Number(b));
  if (next.trainerId != null && !(current && same(next.trainerId, current.trainerId))) {
    if (!(await isAssignableTrainer(gymId, Number(next.trainerId)))) return 'Trainer not found';
  }
  if (next.spaceId != null) {
    const { rows } = await db.query<{ status: string; center_id: number | null }>(
      'SELECT status, center_id FROM spaces WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [next.spaceId, gymId],
    );
    if (rows.length === 0) return 'Space not found';
    const spaceChanged = !(current && same(next.spaceId, current.spaceId));
    if (spaceChanged && rows[0].status !== 'active') return 'Space is inactive';
    const centerChanged = !(current && same(next.centerId, current.centerId));
    if ((spaceChanged || centerChanged) && next.centerId != null && rows[0].center_id != null
        && Number(rows[0].center_id) !== Number(next.centerId)) {
      return "Space does not belong to this event's center";
    }
  }
  return null;
}

/** Validates that a center_id (when provided) belongs to the current gym and isn't soft-deleted. */
async function isValidCenterId(gymId: string, centerId: number): Promise<boolean> {
  const { rows } = await db.query(
    'SELECT 1 FROM centers WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [centerId, gymId],
  );
  return rows.length > 0;
}

export const calendarEventsRouter = Router();

calendarEventsRouter.get('/', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { from, to, center_id, space_id, activity_type_id, trainer_membership_id } = req.query;
  const location = parseLocationFilter(req.query.location_type);
  if (location.kind === 'error') return res.status(400).json({ error: location.error });

  const params: any[] = [gymId];
  let sql = `${EVENT_SELECT} WHERE ce.gym_id = ? AND ce.activity_type_id IS NULL AND ce.deleted_at IS NULL`;
  if (location.kind === 'value') { sql += ' AND ce.location_type = ?'; params.push(location.value); }

  if (from)                 { sql += ' AND ce.ends_at >= ?';              params.push(from); }
  if (to)                   { sql += ' AND ce.starts_at <= ?';            params.push(to); }
  // #930 — what the Calendar's own Center filter narrows by. It is a query
  // param, like every other filter on this route: `x-center-id` has never
  // filtered a read here, it only defaults the center of a write
  // (`resolveCenterId`), so a read that wants one center has to say so.
  // A manual event's `center_id` is nullable — a gym-wide event belongs to no
  // single center — and such a row stays visible under every center, mirroring
  // #478's rule for a member's schedule. A class session's center is mandatory,
  // so `GET /class-sessions` filters strictly: the asymmetry is the column's,
  // not the filter's.
  if (center_id)            { sql += ' AND (ce.center_id = ? OR ce.center_id IS NULL)'; params.push(center_id); }
  if (space_id)             { sql += ' AND ce.space_id = ?';              params.push(space_id); }
  if (activity_type_id)     { sql += ' AND ce.activity_type_id = ?';      params.push(activity_type_id); }
  if (trainer_membership_id){ sql += ' AND ce.trainer_membership_id = ?'; params.push(trainer_membership_id); }

  sql += ' ORDER BY ce.starts_at ASC';
  const { rows } = await db.query(sql, params);
  res.json(await shapeEventResponse(rows));
});

calendarEventsRouter.get('/:id', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { rows } = await db.query(
    `${EVENT_SELECT} WHERE ce.id = ? AND ce.gym_id = ? AND ce.activity_type_id IS NULL AND ce.deleted_at IS NULL`,
    [req.params.id, gymId],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Calendar event not found' });
  res.json((await shapeEventResponse(rows))[0]);
});

calendarEventsRouter.post('/', requireModuleWrite('CALENDAR'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const {
    title, activity_type_id, center_id, trainer_membership_id, color,
    all_day, description, status, professional_service_id,
  } = req.body;

  if (!title?.trim())  return res.status(400).json({ error: 'title is required' });
  // #4062: the other languages of the Name and Description; a language left blank is not stored.
  let translations: EventTranslations = {};
  if (req.body.translations !== undefined) {
    const p = parseProductTranslations(req.body.translations);
    if ('error' in p) return res.status(400).json({ error: p.error });
    translations = p.value;
  }
  if (!req.body.starts_at) return res.status(400).json({ error: 'starts_at is required' });
  if (!req.body.ends_at)   return res.status(400).json({ error: 'ends_at is required' });
  // #3951: an offset-less time is the gym's local time; an all-day event stays a date.
  const times = await resolveRequestEventTimes(gymId, req.body, { allDay: !!all_day });
  if (!times.ok) return res.status(400).json({ error: times.error, code: times.code, field: times.field });
  const starts_at = times.startsAt as Date;
  const ends_at = times.endsAt as Date;
  if (ends_at <= starts_at) {
    return res.status(400).json({ error: 'ends_at must be after starts_at' });
  }
  if (status && !EVENT_STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${EVENT_STATUSES.join(', ')}` });
  }
  if (center_id && !(await isValidCenterId(gymId, center_id))) {
    return res.status(400).json({ error: 'center_id not found for this gym' });
  }

  // #3742: a calendar entry is physical unless the request says Online, and an
  // Online one holds no Space and (stage 2) no Center.
  const location = applyEventLocation(req.body, null, null, null);
  if ('error' in location) return res.status(400).json({ error: location.error });
  const spaceId = req.body.space_id ?? null;

  // #647: a manually created calendar entry sets its Professional Service
  // directly — there is no Activity Type here to inherit one from.
  const parsedService = parseProfessionalServiceId(professional_service_id);
  if ('error' in parsedService) return res.status(400).json({ error: parsedService.error });
  const serviceErr = await validateProfessionalServiceId(gymId, parsedService.id);
  if (serviceErr) return res.status(400).json({ error: serviceErr });

  const typed = await parseEventTypeFields(gymId, req.body);
  if ('error' in typed) return res.status(400).json({ error: typed.error });
  const tf = typed.fields;

  // #4544: a standalone event configures its own intensity and Waitlist; an
  // entry naming an Activity copies the Activity's intensity unless one is sent.
  const intensityInput = parseEventIntensityInput(req.body);
  if ('error' in intensityInput) return res.status(400).json({ error: intensityInput.error });
  let waitlistMode: WaitlistMode | null = null;
  if ('waitlist_mode' in req.body) {
    const parsedWaitlist = parseWaitlistModeInput(req.body.waitlist_mode);
    if ('error' in parsedWaitlist) return res.status(400).json({ error: parsedWaitlist.error });
    waitlistMode = parsedWaitlist.mode;
  }
  const refsErr = await validateStandaloneRefs(
    gymId, { spaceId: spaceId, trainerId: trainer_membership_id ?? null, centerId: req.body.center_id ?? null }, null,
  );
  if (refsErr) return res.status(400).json({ error: refsErr });

  // #4152: an entry naming an Activity reserves that Activity's Buffer Time after it.
  let newBuffer = 0;
  if (activity_type_id && (spaceId || trainer_membership_id)) {
    const { rows: bufRows } = await db.query(
      'SELECT buffer_minutes FROM activity_types WHERE id = ? AND gym_id = ?', [activity_type_id, gymId],
    );
    newBuffer = toBufferMinutes(bufRows[0]?.buffer_minutes);
  }
  if (spaceId) {
    const conflict = await checkConflict(gymId, 'space_id', spaceId, starts_at, ends_at, undefined, newBuffer);
    if (conflict) return res.status(409).json({ error: 'Space is already booked during this time.' });
  }
  if (trainer_membership_id) {
    const conflict = await checkConflict(gymId, 'trainer_membership_id', trainer_membership_id, starts_at, ends_at, undefined, newBuffer);
    if (conflict) return res.status(409).json({ error: 'Trainer is already assigned to another event during this time.' });
  }

  try {
    const insertId = await db.transaction(async (tx) => {
      const { insertId: newId } = await tx.query(
        `INSERT INTO calendar_events
         (gym_id, title, activity_type_id, space_id, location_type, center_id, trainer_membership_id, color,
          starts_at, ends_at, all_day, description, status, professional_service_id,
          event_type, capacity, eligible_services_override, waitlist_mode, intensity_level, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                 IF(?, ?, (SELECT at.intensity_level FROM activity_types at WHERE at.id = ? AND at.gym_id = ?)), ?)`,
        [gymId, title.trim(), activity_type_id ?? null, spaceId, location.locationType, req.body.center_id ?? null,
         trainer_membership_id ?? null, color ?? null,
         starts_at, ends_at, all_day ? 1 : 0,
         description ?? null, status ?? 'scheduled', tf ? tf.primaryServiceId : parsedService.id,
         tf ? tf.type : null, tf ? tf.capacity : null, tf?.type === 'professional_services' ? 1 : 0, waitlistMode,
         intensityInput.value !== undefined ? 1 : 0, intensityInput.value ?? null,
         activity_type_id ?? null, gymId, actor],
      );
      if (tf?.type === 'professional_services') await writeEligibleServices(tx, gymId, String(newId), tf.serviceIds);
      await writeProductTranslations('calendar_event', tx, newId, translations);
      return newId;
    });
    const { rows } = await db.query(`${EVENT_SELECT} WHERE ce.id = ?`, [insertId]);
    recordAudit(req, { action: 'create', entityType: 'calendar_event', entityId: String(insertId), entityName: title.trim(), next: rows[0] });
    res.status(201).json((await shapeEventResponse(rows))[0]);
  } catch (e: any) {
    next(e);
  }
});

calendarEventsRouter.put('/:id', requireModuleWrite('CALENDAR'), refuseSessionTakeover, async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { rows: existing } = await db.query(
    "SELECT * FROM calendar_events WHERE id = ? AND gym_id = ? AND activity_type_id IS NULL AND deleted_at IS NULL",
    [req.params.id, gymId],
  );
  if (existing.length === 0) return res.status(404).json({ error: 'Calendar event not found' });

  const {
    title, activity_type_id, center_id, trainer_membership_id, color,
    all_day, description, status, professional_service_id,
  } = req.body;

  // #4062: absent keeps the stored translations; a language given blank clears it.
  let translations: EventTranslations | null = null;
  let clearedTranslations: string[] = [];
  if (req.body.translations !== undefined) {
    const p = parseProductTranslations(req.body.translations);
    if ('error' in p) return res.status(400).json({ error: p.error });
    translations = p.value;
    clearedTranslations = clearedLocales(req.body.translations, p.value);
  }

  // #3951: the same rule as on create, for the all-day state the event ends up in.
  const times = await resolveRequestEventTimes(gymId, req.body, {
    allDay: all_day != null ? !!all_day : !!existing[0].all_day,
  });
  if (!times.ok) return res.status(400).json({ error: times.error, code: times.code, field: times.field });
  const starts_at = times.startsAt;
  const ends_at = times.endsAt;
  const newStartsAt = starts_at ?? existing[0].starts_at;
  const newEndsAt   = ends_at   ?? existing[0].ends_at;

  if (new Date(newEndsAt) <= new Date(newStartsAt)) {
    return res.status(400).json({ error: 'ends_at must be after starts_at' });
  }
  // #4498: `not_used` is the cleanup job's verdict, never a person's choice — an edit
  // may carry it back unchanged, but no edit sets it.
  if (status === 'not_used' && existing[0].status !== 'not_used') {
    return res.status(400).json({ error: `status must be one of: ${EVENT_STATUSES.join(', ')}` });
  }
  if (status && status !== 'not_used' && !EVENT_STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${EVENT_STATUSES.join(', ')}` });
  }
  if ('center_id' in req.body && center_id && !(await isValidCenterId(gymId, center_id))) {
    return res.status(400).json({ error: 'center_id not found for this gym' });
  }
  const location = applyEventLocation(
    req.body, existing[0].location_type, null, existing[0].space_id, existing[0].center_id,
  );
  if ('error' in location) return res.status(400).json({ error: location.error });

  let serviceId: number | null | undefined;
  if ('professional_service_id' in req.body) {
    const parsedService = parseProfessionalServiceId(professional_service_id);
    if ('error' in parsedService) return res.status(400).json({ error: parsedService.error });
    const serviceErr = await validateProfessionalServiceId(gymId, parsedService.id);
    if (serviceErr) return res.status(400).json({ error: serviceErr });
    serviceId = parsedService.id;
  }

  const typed = await parseEventTypeFields(gymId, req.body);
  if ('error' in typed) return res.status(400).json({ error: typed.error });
  const tf = typed.fields;
  if (tf) serviceId = tf.primaryServiceId;

  // #4544: absent keeps the event's intensity and Waitlist; `null` clears them.
  const intensityInput = parseEventIntensityInput(req.body);
  if ('error' in intensityInput) return res.status(400).json({ error: intensityInput.error });
  let waitlistMode: WaitlistMode | null | undefined;
  if ('waitlist_mode' in req.body) {
    const parsedWaitlist = parseWaitlistModeInput(req.body.waitlist_mode);
    if ('error' in parsedWaitlist) return res.status(400).json({ error: parsedWaitlist.error });
    waitlistMode = parsedWaitlist.mode;
  }

  const resolvedSpaceId   = 'space_id'              in req.body ? (req.body.space_id ?? null)     : existing[0].space_id;
  const resolvedTrainerId = 'trainer_membership_id' in req.body ? (trainer_membership_id ?? null) : existing[0].trainer_membership_id;
  const resolvedCenterId  = 'center_id'             in req.body ? (req.body.center_id ?? null)    : existing[0].center_id;
  const selfId = Number(req.params.id);

  const refsErr = await validateStandaloneRefs(
    gymId,
    { spaceId: resolvedSpaceId, trainerId: resolvedTrainerId, centerId: resolvedCenterId },
    { spaceId: existing[0].space_id, trainerId: existing[0].trainer_membership_id, centerId: existing[0].center_id },
  );
  if (refsErr) return res.status(400).json({ error: refsErr });

  if (resolvedSpaceId) {
    const conflict = await checkConflict(gymId, 'space_id', resolvedSpaceId, newStartsAt, newEndsAt, selfId);
    if (conflict) return res.status(409).json({ error: 'Space is already booked during this time.' });
  }
  if (resolvedTrainerId) {
    const conflict = await checkConflict(gymId, 'trainer_membership_id', resolvedTrainerId, newStartsAt, newEndsAt, selfId);
    if (conflict) return res.status(409).json({ error: 'Trainer is already assigned to another event during this time.' });
  }

  try {
    await db.query(
      `UPDATE calendar_events SET
        title                  = COALESCE(?, title),
        activity_type_id       = IF(?, ?, activity_type_id),
        space_id               = IF(?, ?, space_id),
        location_type          = COALESCE(?, location_type),
        center_id              = IF(?, ?, center_id),
        trainer_membership_id  = IF(?, ?, trainer_membership_id),
        color                  = IF(?, ?, color),
        starts_at              = COALESCE(?, starts_at),
        ends_at                = COALESCE(?, ends_at),
        all_day                = COALESCE(?, all_day),
        description            = IF(?, ?, description),
        status                 = COALESCE(?, status),
        professional_service_id = IF(?, ?, professional_service_id),
        event_type = IF(?, ?, event_type),
        capacity = IF(?, ?, capacity),
        eligible_services_override = IF(?, ?, eligible_services_override),
        intensity_level = IF(?, ?, intensity_level),
        waitlist_mode = IF(?, ?, waitlist_mode),
        modified_at = UTC_TIMESTAMP(),
        modified_by = ?
       WHERE id = ? AND gym_id = ? AND activity_type_id IS NULL AND deleted_at IS NULL`,
      [
        title?.trim() ?? null,
        'activity_type_id'      in req.body ? 1 : 0, activity_type_id ?? null,
        'space_id'              in req.body ? 1 : 0, req.body.space_id ?? null,
        location.changed ? location.locationType : null,
        'center_id'             in req.body ? 1 : 0, req.body.center_id ?? null,
        'trainer_membership_id' in req.body ? 1 : 0, trainer_membership_id ?? null,
        'color'                 in req.body ? 1 : 0, color ?? null,
        starts_at ?? null,
        ends_at   ?? null,
        all_day != null ? (all_day ? 1 : 0) : null,
        'description' in req.body ? 1 : 0, description ?? null,
        status ?? null,
        serviceId !== undefined ? 1 : 0, serviceId ?? null,
        tf ? 1 : 0, tf?.type ?? null,
        tf ? 1 : 0, tf?.capacity ?? null,
        tf ? 1 : 0, tf?.type === 'professional_services' ? 1 : 0,
        intensityInput.value !== undefined ? 1 : 0, intensityInput.value ?? null,
        waitlistMode !== undefined ? 1 : 0, waitlistMode ?? null,
        actor,
        req.params.id, gymId,
      ],
    );
    // #4544: disabling the Waitlist empties the queue and alerts whoever it
    // removed, as on an Activity occurrence (#980 stage 2); an ad-hoc event has
    // no Activity to inherit from, so a NULL mode is already `disabled`.
    const closesQueue = waitlistMode !== undefined && waitlistModeClosesQueue(waitlistMode ?? 'disabled')
      && !waitlistModeClosesQueue(existing[0].waitlist_mode ?? 'disabled');
    let removed: number[] = [];
    if (tf || translations || closesQueue) {
      await db.transaction(async (tx) => {
        if (tf) await writeEligibleServices(tx, gymId, String(req.params.id), tf.type === 'professional_services' ? tf.serviceIds : null);
        if (translations) {
          await writeProductTranslations('calendar_event', tx, Number(req.params.id), translations, clearedTranslations);
        }
        if (closesQueue) removed = await emptyWaitlistQueue(tx, gymId, String(req.params.id), actor);
      });
    }
    const { rows } = await db.query(`${EVENT_SELECT} WHERE ce.id = ?`, [req.params.id]);
    alertWaitlistClosed(gymId, removed, Number(req.params.id), { activity_name: rows[0].title, starts_at: rows[0].starts_at });
    recordAudit(req, {
      action: 'update', entityType: 'calendar_event', entityId: req.params.id, entityName: rows[0].title,
      next: { ...rows[0], ...(translations ? { translations } : {}), ...(waitlistAuditExtra(removed) ?? {}) },
    });
    res.json((await shapeEventResponse(rows))[0]);
  } catch (e: any) {
    next(e);
  }
});

// ─── Standalone event image (#1765) ──────────────────────────────────────────
// The same two writers as a session's (#1382), over the same storage module: the
// only difference is which events each router may name.
calendarEventsRouter.post('/:id/image', requireModuleWrite('CALENDAR'), activityImageUploadRateLimit, activityImageBodyParser, async (req, res, next) => {
  try {
    const parsed = await parseActivityImageRequest(req);
    if (isActivityImageRefusal(parsed)) return res.status(parsed.status).json(parsed.body);
    const context = await loadEventForImage(req, res, true, true);
    if (!context) return;
    const { gymId, event } = context;
    const stored = await storeEventImage({
      gymId, folderPrefix: context.folderPrefix as string, event, images: parsed,
      modifiedBy: resolveRequestActor(getTenantContext(req)),
    });
    if (isActivityImageRefusal(stored)) return res.status(stored.status).json(stored.body);
    recordAudit(req, {
      action: 'update', entityType: 'calendar_event', entityId: String(event.id),
      previous: { image_url: event.image_url }, next: { image_url: stored },
    });
    const { rows } = await db.query(`${EVENT_SELECT} WHERE ce.id = ? AND ce.gym_id = ?`, [event.id, gymId]);
    res.json((await shapeEventResponse(rows))[0]);
  } catch (err) { next(err); }
});

calendarEventsRouter.delete('/:id/image', requireModuleWrite('CALENDAR'), async (req, res, next) => {
  try {
    const context = await loadEventForImage(req, res, false, true);
    if (!context) return;
    const { gymId, folderPrefix, event } = context;
    await clearEventImage({ gymId, folderPrefix, event, modifiedBy: resolveRequestActor(getTenantContext(req)) });
    recordAudit(req, {
      action: 'update', entityType: 'calendar_event', entityId: String(event.id),
      previous: { image_url: event.image_url }, next: { image_url: null },
    });
    const { rows } = await db.query(`${EVENT_SELECT} WHERE ce.id = ? AND ce.gym_id = ?`, [event.id, gymId]);
    res.json((await shapeEventResponse(rows))[0]);
  } catch (err) { next(err); }
});

calendarEventsRouter.delete('/:id', requireModuleWrite('CALENDAR'), async (req, res) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { rows: existing } = await db.query(
    "SELECT title FROM calendar_events WHERE id = ? AND gym_id = ? AND activity_type_id IS NULL AND deleted_at IS NULL",
    [req.params.id, gymId],
  );
  if (existing.length === 0) return res.status(404).json({ error: 'Calendar event not found' });

  await db.query(
    `UPDATE calendar_events SET deleted_at = UTC_TIMESTAMP(), deleted_by = ?,
            modified_at = UTC_TIMESTAMP(), modified_by = ?
     WHERE id = ? AND gym_id = ? AND activity_type_id IS NULL`,
    [actor, actor, req.params.id, gymId],
  );
  await deleteTrialGuests(db, gymId, [Number(req.params.id)]);
  recordAudit(req, { action: 'delete', entityType: 'calendar_event', entityId: req.params.id, entityName: existing[0].title });
  res.status(204).send();
});
