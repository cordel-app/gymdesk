import { effectiveEventCapacitySql } from '../domain/eventCapacity';
import { Router } from 'express';
import crypto from 'node:crypto';
import { db, Tx } from '../infra/db';
import { getTenantContext, requireRole, requireModuleWrite } from '../infra/tenantContext';
import { assignedRecordParam, rosterScope } from '../infra/memberScope';
import { handleDupEntry } from '../infra/db-helpers';
import { recordAudit } from '../infra/audit';
import { sendNotification } from '../infra/notifications';
import { sendStaffBookingAlerts } from './staff-booking-alerts';
import { staffBookingAlertType } from '../domain/staffBookingAlerts';
import { resolveRequestActor, SYSTEM_ACTOR } from '../domain/auditActor';
import { isLateCancellation, reasonForAttendance } from '../domain/serviceConsumption';
import { isServiceFull, serviceInUse, isBlockedByOtherService } from '../domain/serviceCapacity';
import { bookingEntitlementStateSql } from '../domain/prebooking';
import { PLACE_HOLDING_STATUSES_SQL, holdsPlace } from '../domain/bookingStatus';
import { loadServiceOccupancy, loadOccupyingServiceIds } from './service-capacity';
import { isAdHocBookable } from '../domain/calendarEventType';
import { parseTrialGuest } from '../domain/trialGuest';
import { bookTrialGuest } from './trial-guests';
// Late-imported by callers to avoid a cycle (package-credits imports registerBookingAccessHook).
let serviceConsumptionModule: typeof import('./service-consumption') | null = null;
async function serviceConsumption() {
  if (!serviceConsumptionModule) serviceConsumptionModule = await import('./service-consumption');
  return serviceConsumptionModule;
}
let reservationModule: typeof import('./service-reservation') | null = null;
async function serviceReservation() {
  if (!reservationModule) reservationModule = await import('./service-reservation');
  return reservationModule;
}
let packageCreditsModule: typeof import('./package-credits') | null = null;
async function packageCredits() {
  if (!packageCreditsModule) packageCreditsModule = await import('./package-credits');
  return packageCreditsModule;
}

/**
 * P2.5 bookings: waitlist + attendance — now backed by calendar_event_bookings.
 *
 * API shapes are preserved: `class_session_id` in requests/responses maps to
 * `ceb.calendar_event_id`; stage-4 frontend migration will rename the field.
 */
const SELECT = `
  SELECT ceb.*,
         ceb.calendar_event_id AS class_session_id,
         ceb.booked_at AS booked_on,
         -- #3648 stage 1: Booked vs Pre-booked (\`domain/prebooking.ts\` states the rule).
         ${bookingEntitlementStateSql('ceb')} AS entitlement_state,
         -- #4877: a Trial Guest has no Member; the row carries their name and details.
         COALESCE(m.name, ceb.guest_name) AS member_name, m.email AS member_email,
         ceb.member_id IS NULL AS is_guest,
         ce.starts_at AS session_starts_at, ce.ends_at AS session_ends_at,
         ce.status AS session_status,
         -- #4496: an ad-hoc event (no Activity Type) is named by its own title.
         COALESCE(at.name, ce.title) AS class_type_name,
         ${effectiveEventCapacitySql()} AS effective_capacity,
         -- #1382: what the refund action is offered from. A ledger row exists
         -- only when this booking spent a Professional Service session
         -- (#1189 stage 3); returned_at says it was already given back.
         EXISTS (SELECT 1 FROM professional_service_consumptions psc
                  WHERE psc.calendar_event_booking_id = ceb.id AND psc.returned_at IS NULL) AS service_consumed,
         EXISTS (SELECT 1 FROM professional_service_consumptions psc
                  WHERE psc.calendar_event_booking_id = ceb.id AND psc.returned_at IS NOT NULL) AS service_returned
  FROM calendar_event_bookings ceb
  LEFT JOIN members m ON m.id = ceb.member_id
  JOIN calendar_events ce ON ce.id = ceb.calendar_event_id
  LEFT JOIN activity_types at ON at.id = ce.activity_type_id
`;

// Hook point for P2.7 (plan-access) and P3.3 (packages). Called inside the
// booking transaction with the tx handle; must throw an Error with a message
// the router can surface as a translated string.
export interface AccessHook {
  (
    // #4496: `activityTypeId` is null for an ad-hoc Professional Services event.
    tx: Tx, gymId: string, memberId: number, activityTypeId: number | null, centerId?: number | null,
    // #980 stage 3: the occurrence being booked, so a gate that is answered
    // per occurrence (its own Eligible Professional Services) can read it.
    opts?: {
      overrideAccess?: boolean;
      calendarEventId?: number;
      /**
       * #1985: the service the member picked (in) and the one the gate settled on (out).
       * `inUse` (#4877): the service the event's bookings already use, taken instead of asking staff.
       */
      serviceChoice?: { requested?: number | null; resolved?: number | null; inUse?: number | null };
      /**
       * #3648 stage 2: a staff recurring-slot booking that may be Pre-booked. The
       * service gate lets a member with no balance through when they hold a
       * renewing source of a required service; the booking then finds no unit and
       * is kept as Pre-booked.
       */
      prebook?: boolean;
    },
  ): Promise<void>;
}
const accessHooks: AccessHook[] = [];
export function registerBookingAccessHook(fn: AccessHook) { accessHooks.push(fn); }

export const bookingsRouter = Router();
bookingsRouter.param('id', assignedRecordParam('calendar_event_bookings', 'Booking not found', { rosterOfEvent: true }));

bookingsRouter.get('/', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { session_id, status } = req.query as Record<string, string | undefined>;
  // #4787: a session's trainer sees everyone booked in it; anyone else limited, only their own Members.
  const where: string[] = ['ceb.gym_id = ?', rosterScope(getTenantContext(req))('ceb.member_id', 'ce')];
  const params: (string | number)[] = [gymId];
  if (session_id) { where.push('ceb.calendar_event_id = ?'); params.push(session_id); }
  if (status)     { where.push('ceb.status = ?'); params.push(status); }
  const { rows } = await db.query(
    `${SELECT} WHERE ${where.join(' AND ')}
     ORDER BY
       FIELD(ceb.status, 'booked','pre_booked','attended','no_show','waitlisted','cancelled'),
       ceb.waitlist_position IS NULL, ceb.waitlist_position ASC,
       ceb.booked_at ASC`,
    params,
  );
  res.json(rows);
});

bookingsRouter.get('/:id', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { rows } = await db.query(`${SELECT} WHERE ceb.id = ? AND ceb.gym_id = ?`, [req.params.id, gymId]);
  if (rows.length === 0) return res.status(404).json({ error: 'Booking not found' });
  res.json(rows[0]);
});

/**
 * Runs the booking flow inside a transaction; exported so /me/bookings can share it.
 * Pass force=true to allow adding a member even when the session is at capacity
 * (always inserts as 'booked', never waitlisted). Only staff-facing.
 *
 * Over-capacity attempts fall back to the waitlist only while the occurrence's
 * effective waitlist mode (#503 stage 2) is 'open'; under 'disabled'/'closed'
 * they are rejected with 409 instead.
 */
export async function bookMemberOnSession(
  gymId: string,
  memberId: number,
  sessionId: number,
  force = false,
  forceWaitlist = false,
  existingTx?: Tx,
  overrideAccess = false,
  /** #1182 stage 3: who booked — `created_by`. Plain text from `resolveRequestActor()`, `SYSTEM_ACTOR` for a run. */
  actor: string | null = null,
  /** #1985: the Professional Service the member chose to consume, when several qualify. */
  professionalServiceId?: number | null,
  /** #2605: a Duo partner's row holds no reservation of its own (one unit per group, the booker's). */
  reserveService = true,
  /**
   * #3648 stage 1: a staff recurring-slot booking. When no unit is available but the
   * member holds a renewing source of the service, the row is kept as Pre-booked
   * (`prebooked_at`, no reservation) instead of being refused.
   */
  prebookWhenNoBalance = false,
  /**
   * #3895 stage 2, #4568: the occurrence lies past the recurring-slot booking horizon
   * (`domain/prebooking.ts`). With `prebookWhenNoBalance`, it is kept Pre-booked even
   * while a unit is available, whatever the source of the member's balance (a one-off
   * package or a staff correction as much as a plan): no unit is reserved for it until
   * `confirmPrebookings()` books it inside the horizon.
   */
  prebookAhead = false,
  /**
   * #4576: staff assigning a member from the Admin's event panel. A standalone
   * event (no Activity Type) of any type takes such a booking; a member's own
   * booking keeps the #4496 rule (Professional Services Based only).
   */
  staffAssignment = false,
) {
  const run = async (tx: Tx) => {
    const { rows: session } = await tx.query(
      `SELECT ce.id, ce.activity_type_id, ce.status, ce.center_id, ce.event_type,
              ${effectiveEventCapacitySql()} AS effective_capacity,
              COALESCE(ce.waitlist_mode, at.waitlist_mode) AS effective_waitlist_mode
       FROM calendar_events ce
       LEFT JOIN activity_types at ON at.id = ce.activity_type_id
       WHERE ce.id = ? AND ce.gym_id = ? AND ce.deleted_at IS NULL FOR UPDATE`,
      [sessionId, gymId],
    );
    // #4496: an ad-hoc event (no Activity Type) takes a member's own booking only
    // when it is a Professional Services Based event; #4576: staff assign members
    // to a standalone event of any type.
    if (session.length === 0 || (session[0].activity_type_id == null
        && !isAdHocBookable(session[0].event_type, staffAssignment ? 'staff' : 'member'))) {
      throw Object.assign(new Error('Session not found'), { status: 404 });
    }
    const activityTypeId: number | null = session[0].activity_type_id == null ? null : Number(session[0].activity_type_id);
    // #4498: a booking recorded on an ended slot the cleanup job filed as `not_used`
    // (a late walk-in) reopens it to `scheduled`, so the next run decides it again —
    // `completed` now that someone is on it. Any other status stays closed.
    if (session[0].status === 'not_used') {
      await tx.query(
        "UPDATE calendar_events SET status = 'scheduled', modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND status = 'not_used'",
        [actor, session[0].id],
      );
      session[0].status = 'scheduled';
    }
    if (session[0].status !== 'scheduled') throw Object.assign(new Error('Session is not open for bookings'), { status: 400 });

    // #4877: the first booking fixes the event's Professional Service, so staff adding
    // someone later are not asked for it again. A waiting-list entry may name any service (#4388).
    const inUse = staffAssignment && professionalServiceId === null && !forceWaitlist
      ? serviceInUse(await loadOccupyingServiceIds(tx, gymId, Number(session[0].id))) : null;
    // Only a caller that passes the argument (the member's own booking) is asked to choose.
    const serviceChoice: { requested?: number | null; resolved?: number | null; inUse?: number | null } | undefined =
      professionalServiceId === undefined ? undefined : { requested: professionalServiceId, inUse };
    for (const hook of accessHooks) {
      await hook(tx, gymId, memberId, activityTypeId, session[0].center_id, { overrideAccess, calendarEventId: Number(session[0].id), serviceChoice, prebook: prebookWhenNoBalance });
    }
    let chosenServiceId = serviceChoice?.resolved ?? null;
    // #1986: a staff override skips the gate, so settle the service here; the
    // booking may be marked as accepting a negative balance when none is left.
    let negativeBalanceOk = false;
    if (overrideAccess && professionalServiceId !== undefined) {
      // Lazy: activity-eligibility imports this module to register its hook.
      const { resolveStaffServiceChoice } = await import('./activity-eligibility');
      const staff = await resolveStaffServiceChoice(
        tx, gymId, memberId, activityTypeId, Number(session[0].id), professionalServiceId, inUse,
      );
      chosenServiceId = staff.serviceId;
      negativeBalanceOk = staff.negativeBalanceOk;
    }

    const { rows: nextRows } = await tx.query(
      `SELECT COALESCE(MAX(waitlist_position), 0) + 1 AS next
       FROM calendar_event_bookings WHERE calendar_event_id = ? AND status = 'waitlisted'`,
      [sessionId],
    );

    // #503 stage 2: a waitlist row only exists while the waitlist is open.
    // Staff needing to add someone past capacity use force instead, which
    // books directly and never touches the waitlist.
    const waitlistOpen = session[0].effective_waitlist_mode === 'open';

    if (forceWaitlist) {
      if (!waitlistOpen) {
        throw Object.assign(new Error('The waitlist for this session is not open'), { status: 409, code: 'waitlist_not_open' });
      }
      const position = Number(nextRows[0].next);
      const { insertId } = await tx.query(
        `INSERT INTO calendar_event_bookings (gym_id, center_id, member_id, calendar_event_id, status, waitlist_position, waitlisted_at, created_by, professional_service_id)
         VALUES (?, ?, ?, ?, 'waitlisted', ?, UTC_TIMESTAMP(), ?, ?)`,
        [gymId, session[0].center_id, memberId, sessionId, position, actor, chosenServiceId],
      );
      return { id: insertId, status: 'waitlisted', waitlist_position: position, over_capacity: false };
    }

    const { rows: countRows } = await tx.query(
      `SELECT COUNT(*) AS booked FROM calendar_event_bookings WHERE calendar_event_id = ? AND status IN ${PLACE_HOLDING_STATUSES_SQL}`,
      [sessionId],
    );
    const booked = Number(countRows[0].booked);
    // #1984: the chosen Professional Service has places of its own. The event's
    // capacity stays the ceiling; a full service is a full session for the
    // member who asked for it, and booking another service does not touch it.
    let serviceFull = false;
    // #4388: the services of one occurrence are mutually exclusive. While another
    // service holds a place here, this one is unavailable whatever room it or the
    // event has left — a request for it waits on the list (when open) and is
    // never booked directly, not even with staff's over-capacity `force`.
    let otherServiceOccupies = false;
    if (chosenServiceId != null) {
      const svc = await loadServiceOccupancy(tx, gymId, Number(session[0].id), chosenServiceId, Number(session[0].effective_capacity));
      serviceFull = isServiceFull(svc.occupied, svc.capacity);
      otherServiceOccupies = isBlockedByOtherService(
        await loadOccupyingServiceIds(tx, gymId, Number(session[0].id)), chosenServiceId,
      );
      if (otherServiceOccupies) serviceFull = true;
    }
    // #4576: a standalone event with no limit from any source (`effective_capacity`
    // NULL, #3735) has no ceiling; an Activity occurrence keeps its rule unchanged.
    const unlimited = activityTypeId == null && session[0].effective_capacity == null;
    const overCapacity = (!unlimited && booked >= Number(session[0].effective_capacity)) || serviceFull;

    if (!overCapacity || (force && !otherServiceOccupies)) {
      const { insertId } = await tx.query(
        `INSERT INTO calendar_event_bookings (gym_id, center_id, member_id, calendar_event_id, status, booked_at, created_by, professional_service_id, negative_balance_ok)
         VALUES (?, ?, ?, ?, 'booked', UTC_TIMESTAMP(), ?, ?, ?)`,
        [gymId, session[0].center_id, memberId, sessionId, actor, chosenServiceId, negativeBalanceOk ? 1 : 0],
      );
      // #2605: a booking reserves one Professional Service unit. Staff overrides
      // and accepted negative balances book without one.
      if (reserveService && !negativeBalanceOk) {
        if (prebookWhenNoBalance && prebookAhead && !overrideAccess && !force) {
          const { markPrebookedIfExpected } = await import('./prebookings');
          if (await markPrebookedIfExpected(tx, gymId, memberId, insertId, Number(session[0].id), activityTypeId, chosenServiceId, true)) {
            return { id: insertId, status: 'pre_booked', waitlist_position: null, over_capacity: false, prebooked: true };
          }
        }
        const sr = await serviceReservation();
        const outcome = await sr.reserveForBooking(
          tx, gymId, memberId, insertId, Number(session[0].id), activityTypeId,
          chosenServiceId, actor,
        );
        if (outcome === 'no_available' && !overrideAccess && !force) {
          if (prebookWhenNoBalance) {
            const { markPrebookedIfExpected } = await import('./prebookings');
            if (await markPrebookedIfExpected(tx, gymId, memberId, insertId, Number(session[0].id), activityTypeId, chosenServiceId)) {
              return { id: insertId, status: 'pre_booked', waitlist_position: null, over_capacity: false, prebooked: true };
            }
          }
          throw Object.assign(new Error('No Professional Service sessions are available: all of them are already booked'),
            { status: 409, code: 'no_available_balance' });
        }
      }
      return { id: insertId, status: 'booked', waitlist_position: null, over_capacity: force && overCapacity, prebooked: false };
    }

    if (!waitlistOpen) {
      throw Object.assign(
        new Error(serviceFull ? 'This service is full for this session and its waitlist is not open' : 'This session is full and its waitlist is not open'),
        { status: 409, code: serviceFull ? 'service_full' : 'session_full_waitlist_not_open' },
      );
    }

    const position = Number(nextRows[0].next);
    const { insertId } = await tx.query(
      `INSERT INTO calendar_event_bookings (gym_id, center_id, member_id, calendar_event_id, status, waitlist_position, waitlisted_at, created_by, professional_service_id)
       VALUES (?, ?, ?, ?, 'waitlisted', ?, UTC_TIMESTAMP(), ?, ?)`,
      [gymId, session[0].center_id, memberId, sessionId, position, actor, chosenServiceId],
    );
    return { id: insertId, status: 'waitlisted', waitlist_position: position, over_capacity: false };
  };
  return existingTx ? run(existingTx) : db.transaction(run);
}

/** Cancel + promote the next waitlist row inside one transaction. */
export async function cancelBooking(
  gymId: string,
  bookingId: number,
  _actorMembershipId?: number | null,
  opts: {
    actor?: string | null; spendLateCancel?: boolean; returnService?: boolean;
    /**
     * #3648 stage 2: the system releasing a Pre-booked session whose credit is no
     * longer due. Refused (`409 not_prebooked`) unless the row is still a
     * Pre-booked one under the lock, and stamps `prebooking_released_at`.
     */
    releasePrebooking?: boolean;
  } = {},
) {
  return db.transaction(async (tx) => {
    const { rows: bookingRows } = await tx.query(
      `SELECT ceb.id, ceb.member_id, ceb.calendar_event_id, ceb.status, ceb.user_class_package_id, ceb.professional_service_id, ceb.prebooked_at,
              ce.starts_at AS session_starts_at,
              TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(), ce.starts_at) AS seconds_until_start
       FROM calendar_event_bookings ceb
       JOIN calendar_events ce ON ce.id = ceb.calendar_event_id
       WHERE ceb.id = ? AND ceb.gym_id = ? FOR UPDATE`,
      [bookingId, gymId],
    );
    if (bookingRows.length === 0) throw Object.assign(new Error('Booking not found'), { status: 404 });
    const b = bookingRows[0];
    if (b.status === 'cancelled') throw Object.assign(new Error('Already cancelled'), { status: 400 });
    if (opts.releasePrebooking && b.status !== 'pre_booked') {
      throw Object.assign(new Error('The booking is not Pre-booked any more'), { status: 409, code: 'not_prebooked' });
    }

    // #4877: a Trial Guest's row is deleted, so their contact details and remarks go with it.
    const memberId = b.member_id == null ? null : Number(b.member_id);
    if (memberId === null) await tx.query('DELETE FROM calendar_event_bookings WHERE id = ?', [bookingId]);
    else await tx.query(
      `UPDATE calendar_event_bookings SET status='cancelled', cancelled_at=UTC_TIMESTAMP(), modified_at=UTC_TIMESTAMP(), modified_by=?${
        opts.releasePrebooking ? ', prebooking_released_at=UTC_TIMESTAMP()' : ''} WHERE id = ?`,
      [opts.actor ?? null, bookingId],
    );

    // #1189 stage 3: a cancellation inside the notice window spends a session
    // (booking itself never does). A waiting-list place is not a booking, and a
    // caller that has already allowed the cancellation free of charge — a
    // member inside the grace period — passes `spendLateCancel: false`.
    // #2585: staff removing an attendee gives the session back instead — the
    // ledger row of the booking (if any) is returned once, in this transaction.
    if (b.status === 'booked' && opts.returnService) {
      const sc = await serviceConsumption();
      await sc.returnSessionForBooking(tx, gymId, bookingId, opts.actor ?? null);
    } else if (b.status === 'booked' && opts.spendLateCancel !== false && isLateCancellation(Number(b.seconds_until_start))) {
      const sc = await serviceConsumption();
      await sc.spendSessionForBooking(tx, gymId, bookingId, 'late_cancel', opts.actor ?? null);
    }
    // #2605: the reservation follows the booking. A spend (late cancellation)
    // turns it into the consumption; any other cancellation releases it, once.
    // #4098: a `pre_booked` row holds no reservation, so nothing is settled for it.
    if (b.status === 'booked' || b.status === 'waitlisted') {
      const sr = await serviceReservation();
      await sr.settleReservationOnCancel(tx, gymId, bookingId);
    }

    if (b.user_class_package_id) {
      const { rows: dayRows } = await tx.query(
        'SELECT (? >= DATE_ADD(UTC_TIMESTAMP(), INTERVAL 1 DAY)) AS cancelled_in_advance',
        [b.session_starts_at],
      );
      const cancelledInAdvance = Number(dayRows[0].cancelled_in_advance) === 1;
      if (cancelledInAdvance) {
        const pc = await packageCredits();
        await pc.refundPackageCredit(tx, bookingId, b.user_class_package_id, gymId, undefined, null, opts.actor ?? null);
      }
    }

    // #980 stage 2 — what was cancelled, for the caller to decide whether the
    // member needs telling. Only the *staff* route alerts on a waitlist
    // removal: a member cancelling their own place in the queue does not need
    // an alert about having done it.
    // #4098: a `pre_booked` row held a place too, so freeing it promotes the queue.
    if (!holdsPlace(b.status)) {
      return { promoted: null, promotedMemberId: null, previousStatus: b.status as string, memberId };
    }

    // #1984 stage 2b-4: a waiting-list place belongs to the Professional Service
    // the member chose, so a freed place goes to the first entry that can use
    // it: one with no service (the event's own capacity) or whose service has
    // room now. A full service's queue is skipped, never emptied.
    // #4388: the occurrence row is locked before the queue is judged, as the
    // booking path locks it, so a promotion and a concurrent booking of another
    // service cannot both take a place.
    await tx.query('SELECT id FROM calendar_events WHERE id = ? FOR UPDATE', [b.calendar_event_id]);
    const { rows: queue } = await tx.query(
      `SELECT id, member_id, waitlist_position, professional_service_id FROM calendar_event_bookings
       WHERE calendar_event_id = ? AND status = 'waitlisted'
       ORDER BY waitlist_position ASC FOR UPDATE`,
      [b.calendar_event_id],
    );
    const { rows: capRows } = await tx.query(
      `SELECT ${effectiveEventCapacitySql()} AS effective_capacity
         FROM calendar_events ce LEFT JOIN activity_types at ON at.id = ce.activity_type_id WHERE ce.id = ?`,
      [b.calendar_event_id],
    );
    const waitRows: any[] = [];
    // #4388: a queued request for another service waits until every place-holding
    // booking of the occupying service is released; a partially vacated service
    // still occupies the event. A skipped entry keeps its position.
    const occupying = await loadOccupyingServiceIds(tx, gymId, Number(b.calendar_event_id));
    for (const w of queue as any[]) {
      if (w.professional_service_id != null) {
        if (isBlockedByOtherService(occupying, Number(w.professional_service_id))) continue;
        const svc = await loadServiceOccupancy(tx, gymId, Number(b.calendar_event_id), Number(w.professional_service_id), Number(capRows[0].effective_capacity));
        if (isServiceFull(svc.occupied, svc.capacity)) continue;
      }
      waitRows.push(w);
      break;
    }
    if (waitRows.length === 0) {
      return { promoted: null, promotedMemberId: null, previousStatus: b.status as string, memberId };
    }
    await tx.query(
      "UPDATE calendar_event_bookings SET status='booked', booked_at=UTC_TIMESTAMP(), waitlist_position=NULL, modified_at=UTC_TIMESTAMP(), modified_by=? WHERE id = ?",
      [SYSTEM_ACTOR, waitRows[0].id],
    );

    const promotedMemberId = waitRows[0].member_id;
    const { rows: sessionRow } = await tx.query(
      'SELECT activity_type_id, center_id FROM calendar_events WHERE id = ?',
      [b.calendar_event_id],
    );
    for (const hook of accessHooks) {
      try { await hook(tx, gymId, promotedMemberId, sessionRow[0].activity_type_id, sessionRow[0].center_id); }
      catch { /* promotion never fails */ }
    }

    return {
      promoted: waitRows[0].id, promotedMemberId: waitRows[0].member_id,
      previousStatus: b.status as string, memberId,
    };
  });
}

bookingsRouter.post('/', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { member_id, class_session_id, force, waitlist, override_eligibility } = req.body;
  // #1986: the service staff chose (when several qualify); null = none chosen.
  const rawService = req.body.professional_service_id;
  const chosenService = rawService == null || rawService === '' ? null : Number(rawService);
  if (chosenService !== null && (!Number.isInteger(chosenService) || chosenService <= 0)) {
    return res.status(400).json({ error: 'professional_service_id must be a positive integer' });
  }
  if (!member_id || !class_session_id) {
    return res.status(400).json({ error: 'member_id and class_session_id are required' });
  }
  const { rows: memberRows } = await db.query(
    'SELECT id FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [member_id, gymId],
  );
  if (memberRows.length === 0) return res.status(404).json({ error: 'Member not found' });

  // #1984 stage 2b-3: a replacement attendee stands in for an absent booked
  // participant of the same occurrence. It joins the original's group, so the
  // one session is spent once and charged to the original booker.
  const rawReplaces = req.body.replaces_booking_id;
  const replacesId = rawReplaces == null || rawReplaces === '' ? null : Number(rawReplaces);
  if (replacesId !== null && (!Number.isInteger(replacesId) || replacesId <= 0)) {
    return res.status(400).json({ error: 'replaces_booking_id must be a positive integer' });
  }
  if (replacesId !== null && (waitlist || force)) {
    return res.status(400).json({ error: 'A replacement attendee cannot be waitlisted or forced' });
  }

  try {
    const actor = resolveRequestActor(getTenantContext(req));
    const result = await db.transaction(async (tx) => {
      let original: any = null;
      if (replacesId !== null) {
        const { rows: orig } = await tx.query(
          `SELECT id, member_id, calendar_event_id, status, attendance_status, booking_group_id, booked_by_member_id
             FROM calendar_event_bookings WHERE id = ? AND gym_id = ? FOR UPDATE`,
          [replacesId, gymId],
        );
        original = orig[0];
        if (!original) throw Object.assign(new Error('Booking to replace not found'), { status: 404 });
        if (Number(original.calendar_event_id) !== Number(class_session_id)) {
          throw Object.assign(new Error('The booking to replace belongs to another session'), { status: 400 });
        }
        if (!holdsPlace(original.status) || original.attendance_status !== 'absent') {
          throw Object.assign(new Error('Only an absent, booked participant can be replaced'), { status: 409, code: 'replacement_requires_absent' });
        }
        if (original.member_id == null) {
          throw Object.assign(new Error('A trial guest cannot be replaced: remove them and add the member'), { status: 409, code: 'guest_not_replaceable' });
        }
        if (Number(original.member_id) === Number(member_id)) {
          throw Object.assign(new Error('A member cannot replace themselves'), { status: 400 });
        }
        const { rows: dup } = await tx.query(
          'SELECT id FROM calendar_event_bookings WHERE gym_id = ? AND replaces_booking_id = ? AND status <> ? LIMIT 1',
          [gymId, replacesId, 'cancelled'],
        );
        if (dup.length > 0) throw Object.assign(new Error('This booking already has a replacement'), { status: 409, code: 'already_replaced' });
      }
      const r = await bookMemberOnSession(
        // A replacement takes the seat of the absent participant, so capacity is not re-checked.
        gymId, member_id, class_session_id, Boolean(force) || original != null, Boolean(waitlist),
        tx, Boolean(override_eligibility), actor, chosenService,
        // #4576: the staff assignment flow, which reaches a standalone event of any type.
        true, false, false, true,
      );
      if (original) {
        const groupId: string = original.booking_group_id ?? crypto.randomUUID();
        const bookedBy = original.booked_by_member_id ?? original.member_id;
        if (!original.booking_group_id) {
          await tx.query(
            'UPDATE calendar_event_bookings SET booking_group_id = ?, booked_by_member_id = ?, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
            [groupId, bookedBy, actor, original.id, gymId],
          );
        }
        await tx.query(
          'UPDATE calendar_event_bookings SET replaces_booking_id = ?, booking_group_id = ?, booked_by_member_id = ?, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
          [original.id, groupId, bookedBy, actor, r.id, gymId],
        );
      }
      return r;
    });
    const { rows } = await db.query(`${SELECT} WHERE ceb.id = ?`, [result.id]);
    // #980 stage 2 (the thread's `Q2`): every update to the waiting list
    // reaches the Members App, and #1113 §1/§4 made this staff side the only one
    // that alerts — a member's own `POST /me/bookings` raises nothing.
    //
    // #4536 / #4602: whatever staff did — a place (`staff_booking_added`) or a
    // waiting-list entry (`staff_booking_waitlisted`, the Auto `waitlist_joined`
    // until #4602) — it is one Staff alert naming who acted.
    const addedType = staffBookingAlertType({ kind: 'added', status: result.status });
    if (addedType && rows[0]) {
      await sendStaffBookingAlerts(getTenantContext(req), addedType, [Number(member_id)],
        { id: Number(class_session_id), title: rows[0].class_type_name, starts_at: rows[0].session_starts_at });
    }
    res.status(201).json({ ...rows[0], over_capacity: result.over_capacity });
  } catch (err: any) {
    if (err.status) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        // #973 stage 1: a `professional_service_required` refusal names the
        // services that would unlock the booking, for the member-facing
        // surface that routes to buying one.
        ...(err.professional_services ? { professional_services: err.professional_services } : {}),
        ...(err.negative_balance ? { negative_balance: true } : {}),
      });
    }
    handleDupEntry(err, res, next, 'This member already has an active booking for this session.');
  }
});

/**
 * #4542 stage 1 — the one Save of a staff Professional Services selection: the
 * service first, then every member, all booked in one transaction or none
 * (`api/event-participant-save.ts`). `409 capacity_exceeded` names each limit
 * the selection is outside of and writes nothing until `confirm_over_capacity`
 * is sent; a balance is never overridden. The Members App hears of it only
 * here, after the commit: one Staff `staff_booking_added` per booked member
 * (#4536; it was the Auto `booking_confirmed` until then, and is never both).
 */
bookingsRouter.post('/batch', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { parseParticipantSave } = await import('../domain/participantSaveLimits');
  const parsed = parseParticipantSave(req.body);
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  try {
    const { saveEventParticipants } = await import('./event-participant-save');
    const result = await saveEventParticipants(gymId, parsed.value, resolveRequestActor(getTenantContext(req)));
    await sendStaffBookingAlerts(getTenantContext(req), 'staff_booking_added', result.member_ids, result.event);
    res.status(201).json({ booking_ids: result.booking_ids, member_ids: result.member_ids, over_capacity: result.over_capacity });
  } catch (err: any) {
    if (err.status) {
      return res.status(err.status).json({
        error: err.message,
        code: err.code,
        ...(err.limits ? { limits: err.limits } : {}),
        ...(err.member_ids ? { member_ids: err.member_ids } : {}),
        ...(err.member_name ? { member_name: err.member_name } : {}),
        ...(err.professional_services ? { professional_services: err.professional_services } : {}),
      });
    }
    handleDupEntry(err, res, next, 'A selected member already has an active booking for this session.');
  }
});

/**
 * #4877 — add a Trial Guest (a person who is not a Member) to a future event, on
 * one of its Professional Services when it offers any (`api/trial-guests.ts`).
 */
bookingsRouter.post('/trial-guests', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const parsed = parseTrialGuest(req.body);
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  try {
    const { bookingId, standalone } = await bookTrialGuest(ctx, parsed.value);
    // Without the guest's details: they must not outlive the booking.
    recordAudit(req, {
      action: 'add_trial_guest', entityType: standalone ? 'calendar_event' : 'class_session', entityId: String(parsed.value.eventId),
      next: { booking_id: bookingId, professional_service_id: parsed.value.serviceId },
    });
    const { rows } = await db.query(`${SELECT} WHERE ceb.id = ? AND ceb.gym_id = ?`, [bookingId, ctx.gymId]);
    res.status(201).json(rows[0]);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message, code: err.code });
    next(err);
  }
});

bookingsRouter.delete('/:id', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const { gymId, gymMembershipId } = getTenantContext(req);
  try {
    const { rows: sessionRows } = await db.query<{ calendar_event_id: number; activity_type_id: number | null; title: string; starts_at: string }>(
      `SELECT ceb.calendar_event_id, ce.activity_type_id, ce.starts_at, COALESCE(at.name, ce.title) AS title
         FROM calendar_event_bookings ceb
         JOIN calendar_events ce ON ce.id = ceb.calendar_event_id
         LEFT JOIN activity_types at ON at.id = ce.activity_type_id
        WHERE ceb.id = ? AND ceb.gym_id = ?`,
      [req.params.id, gymId],
    );
    const cancelResult = await cancelBooking(gymId, Number(req.params.id), gymMembershipId, { actor: resolveRequestActor(getTenantContext(req)), returnService: true });
    if (cancelResult.promotedMemberId && sessionRows.length > 0) {
      sendNotification(gymId, cancelResult.promotedMemberId, 'promoted_from_waitlist', 'session',
        sessionRows[0].calendar_event_id, { title: sessionRows[0].title, starts_at: sessionRows[0].starts_at });
    }
    // #4877: a guest has no account to alert; the audit row says the place was taken back.
    if (cancelResult.memberId === null) {
      recordAudit(req, {
        action: 'remove_trial_guest', entityType: sessionRows[0].activity_type_id == null ? 'calendar_event' : 'class_session',
        entityId: String(sessionRows[0].calendar_event_id), previous: { booking_id: Number(req.params.id) },
      });
      return res.status(204).send();
    }
    // #980 stage 2 — staff took this member off the waiting list. Not
    // `waitlist_closed`, which says the list itself is gone: this one is still
    // open and the member may rejoin it.
    if (cancelResult.previousStatus === 'waitlisted' && sessionRows.length > 0) {
      sendNotification(gymId, cancelResult.memberId, 'waitlist_removed', 'session',
        sessionRows[0].calendar_event_id, { title: sessionRows[0].title, starts_at: sessionRows[0].starts_at });
    }
    // #4536 — staff removed or cancelled a place the member held: a Staff alert.
    const cancelledType = staffBookingAlertType({ kind: 'cancelled', previousStatus: cancelResult.previousStatus });
    if (cancelledType && sessionRows.length > 0) {
      await sendStaffBookingAlerts(getTenantContext(req), cancelledType, [cancelResult.memberId],
        { id: Number(sessionRows[0].calendar_event_id), title: sessionRows[0].title, starts_at: sessionRows[0].starts_at });
    }
    res.status(204).send();
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});

bookingsRouter.post('/:id/attendance', requireRole('admin', 'front_desk', 'trainer_performance'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId, gymMembershipId } = ctx;
  const { status } = req.body;
  if (!['present', 'absent'].includes(status)) {
    return res.status(400).json({ error: "status must be 'present' or 'absent'" });
  }
  // #1189 stage 3: marking someone absent spends their session automatically
  // (a no-show); `consume: false` is staff's "return class" answer. Present
  // always spends under `attendance`. Idempotent per booking either way.
  const consume = req.body.consume === undefined ? true : req.body.consume === true;
  const actor = resolveRequestActor(ctx);

  try {
    const { rows: current } = await db.query(
      `SELECT attendance_status FROM calendar_event_bookings WHERE id = ? AND gym_id = ? AND status IN ${PLACE_HOLDING_STATUSES_SQL}`,
      [req.params.id, gymId],
    );
    if (current.length === 0) {
      return res.status(404).json({ error: 'Booking not found or not eligible for attendance (must be booked, not waitlisted or cancelled)' });
    }

    await db.transaction(async (tx) => {
      await tx.query(
        `UPDATE calendar_event_bookings
         SET attendance_status = ?,
             attendance_recorded_at = UTC_TIMESTAMP(),
             attendance_recorded_by_membership_id = ?,
             modified_at = UTC_TIMESTAMP(),
             modified_by = ?
         WHERE id = ? AND gym_id = ?`,
        [status, gymMembershipId, actor, req.params.id, gymId],
      );
      const sc = await serviceConsumption();
      if (status === 'absent' && !consume) {
        await sc.returnSessionForBooking(tx, gymId, Number(req.params.id), actor);
      } else {
        await sc.spendSessionForBooking(tx, gymId, Number(req.params.id), reasonForAttendance(status), actor);
      }
    });

    const { rows } = await db.query(`${SELECT} WHERE ceb.id = ? AND ceb.gym_id = ?`, [req.params.id, gymId]);
    res.json(rows[0]);
  } catch (err) {
    next(err);
  }
});

/**
 * #1382: return the Professional Service session an *absent* attendee's booking
 * spent. A session refund through the ledger (`returnSessionForBooking()`), not
 * a monetary one: the exact session the booking consumed goes back to the
 * grant it came from, once. Eligibility is the server's: the booking must be
 * explicitly `absent` and hold an unreturned ledger row; a repeated or
 * concurrent call finds nothing to return and answers 409.
 */
bookingsRouter.post('/:id/refund-balance', requireRole('admin', 'front_desk', 'trainer_performance'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  try {
    await db.transaction(async (tx) => {
      const { rows } = await tx.query(
        `SELECT id, status, attendance_status, member_id, calendar_event_id
           FROM calendar_event_bookings WHERE id = ? AND gym_id = ? FOR UPDATE`,
        [req.params.id, gymId],
      );
      if (rows.length === 0) throw Object.assign(new Error('Booking not found'), { status: 404 });
      const b = rows[0];
      // #2588: any booked attendee (attended, absent or unconfirmed, on a past or future event)
      // whose booking spent a session may be refunded; the ledger row decides.
      if (!holdsPlace(b.status)) {
        throw Object.assign(new Error('Only a booked attendee can be refunded'), { status: 400, code: 'not_booked' });
      }
      const { rows: ledger } = await tx.query(
        'SELECT id, returned_at FROM professional_service_consumptions WHERE calendar_event_booking_id = ? AND gym_id = ? FOR UPDATE',
        [req.params.id, gymId],
      );
      if (ledger.length === 0) {
        throw Object.assign(new Error('This booking did not consume any Professional Services balance'), { status: 400, code: 'nothing_consumed' });
      }
      if (ledger[0].returned_at) {
        throw Object.assign(new Error('The balance for this booking has already been refunded'), { status: 409, code: 'already_refunded' });
      }
      const sc = await serviceConsumption();
      const returned = await sc.returnSessionForBooking(tx, gymId, Number(req.params.id), actor);
      if (!returned) {
        throw Object.assign(new Error('The balance for this booking has already been refunded'), { status: 409, code: 'already_refunded' });
      }
    });

    recordAudit(req, {
      action: 'refund_balance',
      entityType: 'booking',
      entityId: req.params.id,
      next: { returned: true },
    });

    const { rows } = await db.query(`${SELECT} WHERE ceb.id = ? AND ceb.gym_id = ?`, [req.params.id, gymId]);
    res.json(rows[0]);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message, code: err.code });
    next(err);
  }
});

/**
 * #372: explicit trainer/staff refund of a package credit kept consumed by a
 * same-day cancellation. Only cancelled bookings that still hold a package link
 * are eligible.
 */
bookingsRouter.post('/:id/refund-credit', requireRole('admin', 'front_desk', 'trainer_performance'), async (req, res, next) => {
  const { gymId, gymMembershipId, userId } = getTenantContext(req);
  try {
    const result = await db.transaction(async (tx) => {
      const { rows: bookingRows } = await tx.query(
        "SELECT id, status, user_class_package_id FROM calendar_event_bookings WHERE id = ? AND gym_id = ? FOR UPDATE",
        [req.params.id, gymId],
      );
      if (bookingRows.length === 0) throw Object.assign(new Error('Booking not found'), { status: 404 });
      const b = bookingRows[0];
      if (b.status !== 'cancelled' || !b.user_class_package_id) {
        throw Object.assign(new Error('Booking has no consumed package credit available to refund'), { status: 400 });
      }
      const pc = await packageCredits();
      await pc.refundPackageCredit(tx, b.id, b.user_class_package_id, gymId, 'Manual refund (same-day cancellation)', userId, resolveRequestActor(getTenantContext(req)));
      return { userClassPackageId: b.user_class_package_id };
    });

    recordAudit(req, {
      action: 'refund_credit',
      entityType: 'booking',
      entityId: req.params.id,
      next: { user_class_package_id: result.userClassPackageId, actor_membership_id: gymMembershipId },
    });

    const { rows } = await db.query(`${SELECT} WHERE ceb.id = ? AND ceb.gym_id = ?`, [req.params.id, gymId]);
    res.json(rows[0]);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    next(err);
  }
});
