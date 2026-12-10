/**
 * #4219 — Organization → General → Dashboard (`GET /organization/dashboard/summary`).
 *
 * Read-only aggregation; nothing is stored. Every rule a figure follows is
 * `domain/organizationDashboard.ts`'s, and every input is an existing rule's read:
 * the Members' center access is `loadCenterAccessInputsForGym()` (the booking
 * gate's plans, batched) through `resolveCenterAccess()`, a Staff member's
 * centers are `STAFF_AT_CENTER_SQL`'s, and attendance is #4217's.
 *
 * Mounted under the ORGANIZATION module and the `organization` flag, the
 * General section's own gates.
 */
import { Router } from 'express';
import { db } from '../infra/db';
import { getTenantContext } from '../infra/tenantContext';
import { resolveTimeZone } from '../domain/homeDashboard';
import { resolveCenterAccess } from '../domain/planCenterAccess';
import { PLACE_HOLDING_STATUSES_SQL } from '../domain/bookingStatus';
import {
  EVENT_WINDOW_DAYS, averageAttendees, eventWindow, heldEventSql, membersPerCenter,
} from '../domain/organizationDashboard';
import { staffAtCenterSql } from '../domain/staffLocations';
import { loadCenterAccessInputsForGym } from './plan-center-access';

export const organizationDashboardRouter = Router();

organizationDashboardRouter.get('/summary', async (req, res, next) => {
  try {
    const { gymId } = getTenantContext(req);
    const gid = String(gymId);
    const { rows: gym } = await db.query<{ time_zone: string | null }>('SELECT time_zone FROM gyms WHERE id = ?', [gid]);
    const zone = resolveTimeZone(gym[0]?.time_zone);
    const window = eventWindow(zone);

    const [{ rows: centers }, { rows: families }, { rows: staff }, { rows: events }, { rows: activities }, accessInputs] = await Promise.all([
      db.query<{ id: number; name: string }>(
        "SELECT id, name FROM centers WHERE gym_id = ? AND deleted_at IS NULL AND status = 'active' ORDER BY name, id",
        [gid],
      ),
      db.query<{ families: number | string }>(
        `SELECT COUNT(*) AS families FROM (
           SELECT fm.family_id
             FROM family_members fm
             JOIN members m ON m.id = fm.member_id AND m.gym_id = fm.gym_id AND m.deleted_at IS NULL
            WHERE fm.gym_id = ?
            GROUP BY fm.family_id
           HAVING COUNT(DISTINCT fm.member_id) >= 2
         ) f`,
        [gid],
      ),
      db.query<{ center_id: number; staff: number | string }>(
        `SELECT c.id AS center_id, COUNT(DISTINCT s.id) AS staff
           FROM centers c
           JOIN staff s ON s.gym_id = c.gym_id AND s.deleted_at IS NULL AND s.employment_status = 'active'
            AND ${staffAtCenterSql('c.id')}
          WHERE c.gym_id = ? AND c.deleted_at IS NULL
          GROUP BY c.id`,
        [gid],
      ),
      db.query<{ center_id: number; events: number | string; attendees: number | string }>(
        `SELECT ce.center_id, COUNT(*) AS events, COALESCE(SUM(a.attended), 0) AS attendees
           FROM calendar_events ce
           LEFT JOIN (
             SELECT ab.calendar_event_id, COUNT(*) AS attended
               FROM calendar_event_bookings ab
              WHERE ab.gym_id = ? AND ab.status IN ${PLACE_HOLDING_STATUSES_SQL} AND ab.attendance_status = 'present'
              GROUP BY ab.calendar_event_id
           ) a ON a.calendar_event_id = ce.id
          WHERE ce.gym_id = ? AND ${heldEventSql('ce')}
          GROUP BY ce.center_id`,
        [gid, gid, window.from, window.to],
      ),
      db.query<{ center_id: number; activity_type_id: number | null; name: string | null; events: number | string; attendees: number | string }>(
        `SELECT ce.center_id, ce.activity_type_id, at.name, COUNT(*) AS events, COALESCE(SUM(a.attended), 0) AS attendees
           FROM calendar_events ce
           LEFT JOIN activity_types at ON at.id = ce.activity_type_id
           LEFT JOIN (
             SELECT ab.calendar_event_id, COUNT(*) AS attended
               FROM calendar_event_bookings ab
              WHERE ab.gym_id = ? AND ab.status IN ${PLACE_HOLDING_STATUSES_SQL} AND ab.attendance_status = 'present'
              GROUP BY ab.calendar_event_id
           ) a ON a.calendar_event_id = ce.id
          WHERE ce.gym_id = ? AND ${heldEventSql('ce')}
          GROUP BY ce.center_id, ce.activity_type_id, at.name
          ORDER BY events DESC, at.name, ce.activity_type_id`,
        [gid, gid, window.from, window.to],
      ),
      loadCenterAccessInputsForGym(db, gid),
    ]);

    const centerIds = centers.map((c) => Number(c.id));
    const access = [...accessInputs.values()].map((v) => resolveCenterAccess(v.plans, v.defaultCenterId));
    const members = membersPerCenter(centerIds, access);
    const staffOf = new Map(staff.map((r) => [Number(r.center_id), Number(r.staff)]));
    const eventsOf = new Map(events.map((r) => [Number(r.center_id), { events: Number(r.events), attendees: Number(r.attendees) }]));

    res.json({
      time_zone: zone,
      window: { days: EVENT_WINDOW_DAYS, from: window.from_date, to: window.to_date },
      families: Number(families[0]?.families ?? 0),
      centers: centers.map((c) => {
        const id = Number(c.id);
        const ev = eventsOf.get(id) ?? { events: 0, attendees: 0 };
        return {
          id,
          name: c.name,
          members: members.get(id) ?? 0,
          staff: staffOf.get(id) ?? 0,
          events: ev.events,
          attendees: ev.attendees,
          avg_attendees: averageAttendees(ev.attendees, ev.events),
          activities: activities
            .filter((r) => Number(r.center_id) === id)
            .map((r) => {
              const n = Number(r.events);
              const att = Number(r.attendees);
              return {
                activity_type_id: r.activity_type_id == null ? null : Number(r.activity_type_id),
                name: r.name ?? null,
                events: n,
                attendees: att,
                avg_attendees: averageAttendees(att, n),
              };
            }),
        };
      }),
    });
  } catch (err) { next(err); }
});
