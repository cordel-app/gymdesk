import { Router, type Request, type Response, type NextFunction } from 'express';
import { db } from '../infra/db';
import { getTenantContext } from '../infra/tenantContext';
import {
  PAST_BOOKING_SQL, PAST_BOOKING_STATUS_FILTERS, PAST_BOOKINGS_PAGE_SIZE, UPCOMING_BOOKING_SQL,
  parsePastBookingsQuery, pastBookingFilterSql, splitMemberBookings,
} from '../domain/memberBookingHistory';
import { bookingEntitlementStateSql } from '../domain/prebooking';
import { parseListSort } from '../domain/listSort';
import {
  PAST_BOOKING_SORT, UPCOMING_BOOKING_SORT, bookingDateRangeSql, parseBookingDateRange,
} from '../domain/memberBookingSort';
import { loadGymTimeZone } from './event-times';
import { LIVE_BOOKING_STATUSES_SQL, PLACE_HOLDING_STATUSES_SQL } from '../domain/bookingStatus';
import { resolveTimeZone, todayInZone } from '../domain/homeDashboard';
import { DEFAULT_GYM_LOCALIZATION } from '../domain/gymLocalization';
import {
  analyticsWindow, topActivities, weeklyBookingSeries, type ActivityAttendance,
} from '../domain/memberBookingAnalytics';

/**
 * #2720 — the Admin Member card's **Bookings** tab, mounted at
 * `/members/:memberId/bookings` behind MEMBERS access and the Calendar flag
 * (the staff `/bookings` router's own gates). Read-only: the rows are the
 * member's `calendar_event_bookings`, split by `splitMemberBookings()`.
 *
 * #2731 — `?scope=upcoming` answers the Upcoming list alone (the tab no longer
 * loads the history until Staff opens *Past Events*), and `GET /past` is the
 * history filtered and paginated in SQL through `PAST_BOOKING_SQL`, the same
 * rule `splitMemberBookings()` applies.
 *
 * #4217 stage 1 — both reads sort by the clicked header (`sort` + `order`,
 * `domain/memberBookingSort.ts`; Upcoming nearest first and Past most recent
 * first by default), and `GET /past` takes a `from` / `to` date range read as
 * whole days in the gym's zone. The range narrows the history only: the filter
 * options still come from the member's whole past.
 *
 * #4217 stage 2 — `GET /analytics` is the tab's overview: booked / attended per
 * gym-local week and the Top 10 activities by attendance, both decided by
 * `domain/memberBookingAnalytics.ts`.
 *
 * #4598 — each Upcoming row carries its `beneficiaries`: every Member holding a
 * live booking in the same booking unit (`loadBookingBeneficiaries()`).
 */
export const memberBookingsRouter = Router({ mergeParams: true });

const BOOKING_COLUMNS = `ceb.id, ceb.status, ceb.waitlist_position, ceb.attendance_status,
              ${bookingEntitlementStateSql('ceb')} AS entitlement_state,
              ceb.booked_at AS booked_on, ceb.cancelled_at,
              ceb.calendar_event_id, ceb.professional_service_id,
              ce.starts_at, ce.ends_at, ce.status AS session_status,
              COALESCE(NULLIF(TRIM(ce.title), ''), at.name) AS event_name,
              c.name AS center_name, sp.name AS space_name, tm.name AS trainer_name,
              ps.name AS professional_service_name`;

const BOOKING_FROM = `FROM calendar_event_bookings ceb
       JOIN calendar_events ce ON ce.id = ceb.calendar_event_id AND ce.gym_id = ceb.gym_id
       LEFT JOIN activity_types at ON at.id = ce.activity_type_id
       LEFT JOIN centers c ON c.id = ce.center_id
       LEFT JOIN spaces sp ON sp.id = ce.space_id
       LEFT JOIN gym_memberships tm ON tm.id = ce.trainer_membership_id
       LEFT JOIN professional_services ps ON ps.id = ceb.professional_service_id
       WHERE ceb.gym_id = ? AND ceb.member_id = ? AND ce.deleted_at IS NULL`;

async function resolveMember(req: Request, gymId: string | number): Promise<number | null> {
  const memberId = Number(req.params.memberId);
  if (!Number.isInteger(memberId) || memberId < 1) return null;
  const { rows } = await db.query('SELECT id FROM members WHERE id = ? AND gym_id = ?', [memberId, gymId]);
  return rows.length ? memberId : null;
}

/**
 * #4598 — the Members a booking is for: everyone holding a live booking
 * (`booked`, `pre_booked`, `waitlisted`) in the same unit as it, the booking's
 * own Member first, then by name. The unit is the existing one, never a new rule:
 * a Duo booking's `booking_group_id` (#1984), else — for a booking of a
 * Professional Service — the family's bookings of the same occurrence and
 * service (#2813's family booking, a Schedule entry's per-member bookings; the
 * rows `service-consumption.ts` treats as one family unit, #4493). Any other
 * booking is its own Member's alone. Read-only.
 */
export async function loadBookingBeneficiaries(
  gymId: string | number,
  bookingIds: readonly number[],
): Promise<Map<number, { member_id: number; name: string | null }[]>> {
  const out = new Map<number, { member_id: number; name: string | null }[]>();
  const ids = bookingIds.map(Number).filter((id) => Number.isInteger(id) && id > 0);
  if (ids.length === 0) return out;
  const { rows } = await db.query(
    `SELECT ceb.id AS booking_id, o.member_id, m.name, (o.id = ceb.id) AS is_own
       FROM calendar_event_bookings ceb
       JOIN calendar_event_bookings o ON o.gym_id = ceb.gym_id AND o.calendar_event_id = ceb.calendar_event_id
       JOIN members m ON m.id = o.member_id AND m.gym_id = o.gym_id
      WHERE ceb.gym_id = ? AND ceb.id IN (${ids.map(() => '?').join(', ')})
        AND (o.id = ceb.id OR (
              o.status IN ${LIVE_BOOKING_STATUSES_SQL} AND m.deleted_at IS NULL AND (
                (ceb.booking_group_id IS NOT NULL AND o.booking_group_id = ceb.booking_group_id)
                OR (ceb.booking_group_id IS NULL AND o.booking_group_id IS NULL
                    AND ceb.professional_service_id IS NOT NULL
                    AND o.professional_service_id = ceb.professional_service_id
                    AND EXISTS (SELECT 1 FROM family_members f1
                                  JOIN family_members f2 ON f2.family_id = f1.family_id AND f2.gym_id = f1.gym_id
                                 WHERE f1.gym_id = ceb.gym_id AND f1.member_id = ceb.member_id
                                   AND f2.member_id = o.member_id)))))
      ORDER BY ceb.id, is_own DESC, m.name, o.member_id`,
    [gymId, ...ids],
  );
  for (const r of rows as any[]) {
    const id = Number(r.booking_id);
    const list = out.get(id) ?? [];
    const memberId = Number(r.member_id);
    if (!list.some((b) => b.member_id === memberId)) list.push({ member_id: memberId, name: r.name ?? null });
    out.set(id, list);
  }
  return out;
}

/** Each filter's options: the values that occur in the member's own past bookings. */
async function pastFilterOptions(gymId: string | number, memberId: number) {
  const base = `${BOOKING_FROM} AND ${PAST_BOOKING_SQL}`;
  const opt = (idCol: string, nameCol: string) => db.query(
    `SELECT DISTINCT ${idCol} AS id, ${nameCol} AS name ${base} AND ${idCol} IS NOT NULL ORDER BY name, id`,
    [gymId, memberId],
  ).then((r) => r.rows as { id: number; name: string | null }[]);
  const [activities, centers, trainers, professionalServices] = await Promise.all([
    opt('ce.activity_type_id', 'at.name'),
    opt('ce.center_id', 'c.name'),
    opt('ce.trainer_membership_id', 'tm.name'),
    opt('ceb.professional_service_id', 'ps.name'),
  ]);
  return {
    activities, centers, trainers, professional_services: professionalServices,
    statuses: [...PAST_BOOKING_STATUS_FILTERS],
  };
}

memberBookingsRouter.get('/analytics', async (req: Request, res: Response, next: NextFunction) => {
  const { gymId } = getTenantContext(req);
  try {
    const memberId = await resolveMember(req, gymId);
    if (memberId == null) return res.status(404).json({ error: 'Member not found' });
    const { rows: gym } = await db.query<{ time_zone: string | null; first_day_of_week: number | null }>(
      'SELECT time_zone, first_day_of_week FROM gyms WHERE id = ?',
      [gymId],
    );
    const zone = resolveTimeZone(gym[0]?.time_zone);
    const firstDay = Number(gym[0]?.first_day_of_week ?? DEFAULT_GYM_LOCALIZATION.first_day_of_week);
    const today = todayInZone(zone);
    const window = analyticsWindow(today, zone, firstDay);

    const [{ rows: weekRows }, { rows: activityRows }] = await Promise.all([
      db.query(
        `SELECT ce.starts_at, ceb.status, ceb.attendance_status, ce.status AS session_status
           FROM calendar_event_bookings ceb
           JOIN calendar_events ce ON ce.id = ceb.calendar_event_id AND ce.gym_id = ceb.gym_id
          WHERE ceb.gym_id = ? AND ceb.member_id = ? AND ce.deleted_at IS NULL
            AND ceb.status IN ${PLACE_HOLDING_STATUSES_SQL}
            AND ce.starts_at >= ? AND ce.starts_at < ?`,
        [gymId, memberId, window.from, window.to],
      ),
      // The same attendance definition as the weekly line: a place-holding booking
      // of an occurrence that was not cancelled, marked present.
      db.query(
        `SELECT at.id AS activity_type_id, at.name, COUNT(*) AS attended
           FROM calendar_event_bookings ceb
           JOIN calendar_events ce ON ce.id = ceb.calendar_event_id AND ce.gym_id = ceb.gym_id
           JOIN activity_types at ON at.id = ce.activity_type_id
          WHERE ceb.gym_id = ? AND ceb.member_id = ? AND ce.deleted_at IS NULL
            AND ceb.status IN ${PLACE_HOLDING_STATUSES_SQL}
            AND COALESCE(ce.status, '') <> 'cancelled'
            AND ceb.attendance_status = 'present'
          GROUP BY at.id, at.name`,
        [gymId, memberId],
      ),
    ]);
    const top = topActivities((activityRows as any[]).map((r): ActivityAttendance => ({
      activity_type_id: Number(r.activity_type_id), name: String(r.name ?? ''), attended: Number(r.attended),
    })));
    res.json({
      today,
      time_zone: zone,
      first_day_of_week: firstDay,
      weeks: weeklyBookingSeries(weekRows as any[], today, zone, firstDay),
      top_activities: top.activities,
      top_activities_total: top.total,
    });
  } catch (err) {
    next(err);
  }
});

memberBookingsRouter.get('/past', async (req: Request, res: Response, next: NextFunction) => {
  const { gymId } = getTenantContext(req);
  try {
    const memberId = await resolveMember(req, gymId);
    if (memberId == null) return res.status(404).json({ error: 'Member not found' });
    const parsed = parsePastBookingsQuery(req.query as Record<string, unknown>);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const query = parsed.value;
    const range = parseBookingDateRange(req.query as Record<string, unknown>);
    if (!range.ok) return res.status(400).json({ error: range.error });
    const sort = parseListSort(req.query as Record<string, unknown>, PAST_BOOKING_SORT);
    const filter = pastBookingFilterSql(query);
    const dates = range.value.from || range.value.to
      ? bookingDateRangeSql(range.value, await loadGymTimeZone(String(gymId)))
      : { sql: '', params: [] as string[] };
    const where = `${BOOKING_FROM} AND ${PAST_BOOKING_SQL}${filter.sql}${dates.sql}`;
    const params = [gymId, memberId, ...filter.params, ...dates.params];

    // LIMIT/OFFSET are validated integers written into the statement: mysql2's
    // execute() refuses a bound LIMIT (CLAUDE.md).
    const offset = (query.page - 1) * PAST_BOOKINGS_PAGE_SIZE;
    const [{ rows }, { rows: countRows }, options] = await Promise.all([
      db.query(
        `SELECT ${BOOKING_COLUMNS} ${where}
         ORDER BY ${sort.orderBy}
         LIMIT ${PAST_BOOKINGS_PAGE_SIZE} OFFSET ${offset}`,
        params,
      ),
      db.query(`SELECT COUNT(*) AS total ${where}`, params),
      pastFilterOptions(gymId, memberId),
    ]);
    res.json({
      rows,
      total: Number((countRows as any[])[0]?.total ?? 0),
      page: query.page,
      page_size: PAST_BOOKINGS_PAGE_SIZE,
      sort: { key: sort.key, order: sort.direction },
      options,
    });
  } catch (err) {
    next(err);
  }
});

memberBookingsRouter.get('/', async (req: Request, res: Response, next: NextFunction) => {
  const { gymId } = getTenantContext(req);
  try {
    const scope = req.query.scope;
    if (scope !== undefined && scope !== 'upcoming') return res.status(400).json({ error: "scope must be 'upcoming'" });
    const memberId = await resolveMember(req, gymId);
    if (memberId == null) return res.status(404).json({ error: 'Member not found' });

    const shape = (r: any) => {
      const { has_ended: _ended, ...rest } = r;
      return rest;
    };
    if (scope === 'upcoming') {
      // #4217 — the Upcoming table sorts by its clicked header; the rows are
      // already the upcoming ones (`UPCOMING_BOOKING_SQL`), in the SQL's order.
      const sort = parseListSort(req.query as Record<string, unknown>, UPCOMING_BOOKING_SORT);
      const { rows } = await db.query(
        `SELECT ${BOOKING_COLUMNS} ${BOOKING_FROM} AND ${UPCOMING_BOOKING_SQL} ORDER BY ${sort.orderBy}`,
        [gymId, memberId],
      );
      const beneficiaries = await loadBookingBeneficiaries(gymId, (rows as any[]).map((r) => Number(r.id)));
      const withBeneficiaries = (rows as any[]).map((r) => ({ ...shape(r), beneficiaries: beneficiaries.get(Number(r.id)) ?? [] }));
      return res.json({ upcoming: withBeneficiaries, sort: { key: sort.key, order: sort.direction } });
    }

    const { rows } = await db.query(
      `SELECT ${BOOKING_COLUMNS},
              (COALESCE(ce.ends_at, ce.starts_at) <= UTC_TIMESTAMP()) AS has_ended
       ${BOOKING_FROM}`,
      [gymId, memberId],
    );
    const { upcoming, past } = splitMemberBookings(rows as any[]);
    res.json({ upcoming: upcoming.map(shape), past: past.map(shape) });
  } catch (err) {
    next(err);
  }
});
