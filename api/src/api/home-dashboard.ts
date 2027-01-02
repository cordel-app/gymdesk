/**
 * #1367: Home dashboard — one read, tenant-scoped, for the four summary cards,
 * the six conditional tasks, Today's Classes and Latest Members.
 *
 * Nothing here writes and nothing re-decides a business rule: active members is
 * `latestEnrollmentStatusSql()` (#809), a failed payment is a persisted `failed` status
 * (#779, #3816), a professional-service balance is the wallet (`loadMemberProfessionalServiceGrants()`)
 * (#1189). Each section is gated by the module its own management screen is
 * behind (`homeAccess()`), so Home never shows data a role cannot open.
 *
 * Mounted with auth + tenantContext only (any staff role may open Home); the
 * response simply omits what the caller may not read.
 */
import { recordedPayerSql } from './payer-resolution';
import { loadHomeReminders } from './staff-reminders';
import { countActiveUsers } from './platform-presence';
import { readPlatformAvailability } from '../infra/platformAvailability';
import { PRESENCE_PLATFORMS, type PlatformStatus, type PresencePlatform } from '../domain/platformPresence';
import { isFeatureEnabled } from '../infra/featureFlags';
import { loadMerchandiseAwaitingDelivery } from './merchandise-deliveries';
import { loadPlanMerchandiseAwaitingDelivery } from './plan-merchandise-grants';
import { effectiveEventCapacitySql } from '../domain/eventCapacity';
import { themeHomeImageUrl } from '../domain/themeHomeImage';
import { effectiveImageUrlSql } from '../domain/effectiveExerciseImage';
import { isCurrentAssignmentSnapshotSql } from '../domain/planAssignments';
import { Router } from 'express';
import { db } from '../infra/db';
import { actsAsSuperadmin, getTenantContext } from '../infra/tenantContext';
import { memberScope, rosterScope, type MemberScope } from '../infra/memberScope';
import { latestEnrollmentStatusSql } from '../domain/memberEnrollment';
import { loadMemberProfessionalServiceGrants } from '../domain/memberProfessionalServices';
import {
  dayWindow, weekWindow, recentDaysWindow, nowSql, todayInZone, resolveTimeZone, completedWeekWindows,
  attendanceKpis, FOUR_WEEKS, homeAccess, visibleTasks, listProblemBillingEvents, PROBLEM_BILLING_EVENT_LIMIT, PROBLEM_BILLING_EVENT_STATUSES,
  UNPAID_MANDATORY_PRODUCT_LIMIT,
  type HomeTask, type ProblemBillingEventRow, type UtcWindow,
} from '../domain/homeDashboard';
import { runAttemptCountSql } from '../domain/billingRetryPolicy';
import { memberPaymentStatusSql } from '../domain/memberPaymentStatus';
import { notZeroAmountFailureSql } from '../domain/unresolvedPayment';
import { PAYMENT_PROBLEM_STATUSES } from '../domain/memberAccessRights';
import { DEFAULT_GYM_LOCALIZATION } from '../domain/gymLocalization';
import { loadServiceCapacityViews } from './service-capacity';
import { loadGymMandatoryProductRegister } from './mandatory-product-register';
import { getRequestLocale } from '../infra/locale';
import { outOfDateMembers } from '../domain/mandatoryProductRegister';
import { incompleteServiceRows, type IncompleteServiceRow } from '../domain/incompleteClasses';
import { bookingHorizonEndDate, gymLocalDate, unfundedPrebookingCount } from '../domain/prebooking';
import { loadServiceBalanceViews } from './service-reservation';
import { loadRequiredServices } from './activity-eligibility';
import { DateTime } from 'luxon';
import { memberLeaveDate, memberPlanLeaveDateSql } from '../domain/memberLeaveDate';
import { NEW_MEMBERS_WINDOW_DAYS, membershipTrendMonths, type MemberSpan } from '../domain/membershipTrends';
import { planNameSql } from '../domain/planDisplayName';

export const homeDashboardRouter = Router();

const SAMPLE_LIMIT = 5;
/** Bound on members evaluated by the pre-booking balance task: each needs a balance read. */
const SERVICE_TASK_MEMBER_CAP = 200;

/**
 * The names of the plans a Member (`m`) owns that are running or paused, newest assignment first.
 * #2125 M6b-8: an assignment is its current plan snapshot, and `anchor_plan_snapshot_id` (the id of its first
 * snapshot) orders assignments by when they were created.
 */
const MEMBER_PLAN_NAMES_SQL = `(SELECT GROUP_CONCAT(${planNameSql('mp')} ORDER BY pa.anchor_plan_snapshot_id DESC SEPARATOR ', ')
          FROM plan_snapshots pa
          JOIN membership_plans mp ON mp.id = pa.membership_plan_id
         WHERE pa.member_id = m.id AND pa.gym_id = m.gym_id
           AND pa.status NOT IN ('in_cart', 'pending_payment', 'active_cancel_at_period_end', 'to_be_reactivated', 'to_be_canceled_immediately', 'cancelled', 'superseded')
           AND ${isCurrentAssignmentSnapshotSql('pa')})`;

/**
 * #2171: the gym's exercise of the day for the welcome banner. Candidates are
 * the gym's own active exercises that have an effective image: their own
 * master, else their primary muscle's image (#2171 follow-up; never a goal
 * image), ordered by id; the gym-local day number picks
 * one, so it changes every day, is the same for every load and viewer of that
 * day, and needs no stored state or per-request randomness.
 */
export function welcomeExerciseIndex(count: number, zone: string, now: Date = new Date()): number {
  if (count <= 0) return 0;
  const ymd = now.toLocaleDateString('en-CA', { timeZone: zone }); // YYYY-MM-DD
  const [y, m, d] = ymd.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000) % count;
}

async function loadWelcomeImage(gymId: string, zone: string): Promise<{ id: number; url: string } | null> {
  const { rows } = await db.query<{ id: number; url: string }>(
    `SELECT x.id, x.url FROM (
       SELECT e.id, ${effectiveImageUrlSql('e')} AS url
         FROM exercises e
        WHERE e.gym_id = ? AND e.status = 'active'
     ) x
      WHERE x.url IS NOT NULL
      ORDER BY x.id`,
    [gymId],
  );
  if (!rows.length) return null;
  const r = rows[welcomeExerciseIndex(rows.length, zone)];
  return { id: Number(r.id), url: r.url };
}

/** #2287: the gym's active Theme's Home Image, if it has one (else the exercise fallback). */
async function loadThemeHomeImage(gymId: string): Promise<string | null> {
  const { rows } = await db.query<any>(
    `SELECT t.home_image_object_key, t.modified_at
       FROM gyms g JOIN themes t ON t.id = g.theme_id
      WHERE g.id = ? AND t.deleted_at IS NULL`,
    [gymId],
  );
  return rows[0] ? themeHomeImageUrl(rows[0]) : null;
}

const iso = (v: Date | string) => new Date(v).toISOString();

async function loadGymClock(gymId: string): Promise<{ zone: string; firstDay: number }> {
  const { rows } = await db.query<{ time_zone: string | null; first_day_of_week: number | null }>(
    'SELECT time_zone, first_day_of_week FROM gyms WHERE id = ?',
    [gymId],
  );
  return {
    zone: resolveTimeZone(rows[0]?.time_zone),
    firstDay: rows[0]?.first_day_of_week ?? DEFAULT_GYM_LOCALIZATION.first_day_of_week,
  };
}

async function countMembers(gymId: string, inScope: MemberScope, w: UtcWindow | null, activeOnly: boolean): Promise<number> {
  const params: any[] = [gymId];
  let createdClause = '';
  if (w) { createdClause = 'AND m.created_at >= ? AND m.created_at < ?'; params.push(w.from, w.to); }
  const { rows } = await db.query<{ c: number | string }>(
    `SELECT COUNT(*) AS c
       FROM members m
      WHERE m.gym_id = ? AND m.deleted_at IS NULL AND ${inScope('m.id')} ${createdClause}
        ${activeOnly ? `AND ${latestEnrollmentStatusSql('m')} = 'active'` : ''}`,
    params,
  );
  return Number(rows[0].c);
}

/** Sessions (events with an Activity Type) of the gym that are still on the calendar. */
const LIVE_SESSION = `ce.gym_id = ? AND ce.deleted_at IS NULL AND ce.status <> 'cancelled'
                      AND ce.activity_type_id IS NOT NULL`;

async function loadPayments(gymId: string, day: UtcWindow) {
  // #3816 stage 4: read from the persisted status. Outstanding is a `failed`
  // obligation (the attention badge's population, `loadFailedPaymentsAttention()`),
  // paid today a `paid` event written today. #4761: a failed payment of 0 owes nothing.
  const { rows } = await db.query<{
    status: string; amount: number | string | null; created_at: Date | string;
  }>(
    `SELECT be.status, be.amount, be.created_at
       FROM billing_events be
      WHERE be.gym_id = ?
        AND be.event_type NOT IN ('product_purchase', 'card_verification')
        AND ${notZeroAmountFailureSql('be')}
        AND (be.status = 'failed'
             OR (be.status = 'paid' AND be.created_at >= ? AND be.created_at < ?))`,
    [gymId, day.from, day.to],
  );
  let outstandingCount = 0;
  let outstandingAmount = 0;
  let paidOnDay = 0;
  for (const r of rows) {
    if (r.status === 'failed') {
      outstandingCount += 1;
      outstandingAmount += Number(r.amount ?? 0);
    } else {
      paidOnDay += 1;
    }
  }
  return { outstandingCount, outstandingAmount: Math.round(outstandingAmount * 100) / 100, paidOnDay };
}

/**
 * #1466 / #3569 / #4208: the gym's problem Billing Events, one entry each:
 * `listProblemBillingEvents()` — persisted `overdue` or `failed`, an obligation,
 * of a live member — with the event's own status, amount, due date and attempts
 * beside its member. The SQL only narrows the candidates; no member-level status
 * is read, so an unrelated Paid event of the member cannot relabel one.
 */
async function loadProblemBillingEvents(gymId: string) {
  const { rows: candidates } = await db.query<ProblemBillingEventRow & { member_name: string; payer_member_id: number }>(
    `SELECT be.id AS billing_event_id, be.member_id, be.event_type, be.status,
            be.billing_date, be.created_at, ${runAttemptCountSql('be')} AS run_attempts, be.amount,
            m.name AS member_name, ${recordedPayerSql('be')} AS payer_member_id
       FROM billing_events be
       JOIN members m ON m.id = be.member_id AND m.gym_id = be.gym_id AND m.deleted_at IS NULL
      WHERE be.gym_id = ?
        AND be.status IN (${PROBLEM_BILLING_EVENT_STATUSES.map((s) => `'${s}'`).join(', ')})`,
    [gymId],
  );
  const names = new Map(candidates.map((r) => [Number(r.member_id), r.member_name]));
  // #4645: the event is listed on its payer's Payments tab, so its link opens that card.
  const payers = new Map(candidates.map((r) => [Number(r.billing_event_id), Number(r.payer_member_id)]));
  const all = listProblemBillingEvents(candidates);
  const listed = all.slice(0, PROBLEM_BILLING_EVENT_LIMIT);
  const failures = await loadLatestFailureMessages(gymId, listed.map((e) => e.billing_event_id));
  const events = listed.map((e) => ({
    ...e, member_name: names.get(e.member_id) ?? null, payer_member_id: payers.get(e.billing_event_id) ?? e.member_id,
    failure_message: failures.get(e.billing_event_id) ?? null,
  }));
  return { count: all.length, events };
}

/**
 * #4915: why the latest Payment Transaction of each listed event failed, as the provider
 * said it (`payment_requests.failure_message`). One read for all of them. An event is absent
 * when that transaction has no message or completed; an earlier one's is never used instead.
 */
async function loadLatestFailureMessages(gymId: string, eventIds: number[]): Promise<Map<number, string>> {
  if (eventIds.length === 0) return new Map();
  const { rows } = await db.query<{ billing_event_id: number; status: string; failure_message: string | null }>(
    `SELECT pr.billing_event_id, pr.status, pr.failure_message
       FROM payment_requests pr
      WHERE pr.gym_id = ? AND pr.billing_event_id IN (${eventIds.map(() => '?').join(', ')})
        AND pr.id = (SELECT latest.id FROM payment_requests latest
                      WHERE latest.billing_event_id = pr.billing_event_id
                      ORDER BY latest.created_at DESC, latest.id DESC LIMIT 1)`,
    [gymId, ...eventIds],
  );
  return new Map(rows
    .filter((r) => r.status !== 'completed' && r.failure_message?.trim())
    .map((r) => [Number(r.billing_event_id), r.failure_message!.trim()]));
}

/**
 * #3186 / #3681 stage 2: the "Members without mandatory product" card. Since #3681 it is the
 * Mandatory Products register (`loadGymMandatoryProductRegister()`, the one the Member's
 * Products tab shows) read for the whole gym: a member is listed when any Product the gym
 * marked Mandatory (`products.mandatory`, #832) is Missing or Expired for them, with those
 * Products, and a member whose every Mandatory Product is Active is never listed. There is no
 * second calculation here. The count is the members not up to date; at most
 * `UNPAID_MANDATORY_PRODUCT_LIMIT` are listed (`outOfDateMembers()`' order). Each listed
 * Product is named in that member's own language (#4578), else the viewer's.
 */
async function loadMandatoryProductCard(gymId: string, viewerLocale: string) {
  const all = outOfDateMembers(await loadGymMandatoryProductRegister(gymId, viewerLocale));
  return { count: all.length, items: all.slice(0, UNPAID_MANDATORY_PRODUCT_LIMIT) };
}

/**
 * #3648 stage 2: how staff are told a Pre-booked session was released because its
 * credit is no longer due (`releaseUnduePrebookings()`): the released sessions that
 * have not started yet, so staff can book them again. One per booking; a session
 * that has started leaves the task by itself, so there is nothing to acknowledge.
 */
async function loadReleasedPrebookings(gymId: string, inScope: MemberScope): Promise<HomeTask> {
  const { rows } = await db.query<{ member_id: number; member_name: string; activity_name: string; image_url: string | null; image_thumbnail_url: string | null }>(
    `SELECT m.id AS member_id, m.name AS member_name, COALESCE(at.name, ce.title) AS activity_name,
            m.image_url, m.image_thumbnail_url
       FROM calendar_event_bookings ceb
       JOIN calendar_events ce ON ce.id = ceb.calendar_event_id AND ce.gym_id = ceb.gym_id
       -- #4496: an ad-hoc Professional Services event (no Activity) is named by its title.
       LEFT JOIN activity_types at ON at.id = ce.activity_type_id
       JOIN members m ON m.id = ceb.member_id AND m.gym_id = ceb.gym_id AND m.deleted_at IS NULL
      WHERE ceb.gym_id = ? AND ceb.status = 'cancelled' AND ceb.prebooking_released_at IS NOT NULL
        AND ${inScope('ceb.member_id')}
        AND ce.deleted_at IS NULL AND ce.starts_at > UTC_TIMESTAMP()
      ORDER BY ce.starts_at ASC, ceb.id ASC`,
    [gymId],
  );
  const samples = new Map<number, { id: number; name: string; detail: string; image_url: string | null; image_thumbnail_url: string | null }>();
  for (const r of rows) {
    const id = Number(r.member_id);
    if (!samples.has(id)) {
      samples.set(id, { id, name: r.member_name, detail: r.activity_name, image_url: r.image_url ?? null, image_thumbnail_url: r.image_thumbnail_url ?? null });
    }
  }
  return { key: 'prebookings_released', count: rows.length, samples: [...samples.values()].slice(0, SAMPLE_LIMIT) };
}

/**
 * #4138: the member/service pairs whose Pre-booked sessions in the next seven gym-local
 * calendar days (`bookingHorizonEndDate()`, the confirmation pass's own horizon) have
 * neither an available unit (`loadServiceBalanceViews()`, the booking gate's balance)
 * nor a regular purchase expected to replenish the service (`unfundedPrebookingCount()`).
 * Booked sessions are not read: they already hold a reservation. Derived on read, so a
 * case leaves Home by itself once the balance, the pre-bookings or the renewal changes.
 */
async function loadUnfundedPrebookings(gymId: string, zone: string, inScope: MemberScope): Promise<HomeTask> {
  const horizonEnd = dayWindow(bookingHorizonEndDate(zone), zone).from;
  const { rows: raw } = await db.query<{
    member_id: number; member_name: string; image_url: string | null; image_thumbnail_url: string | null;
    service_id: number | null; service_name: string | null; calendar_event_id: number; activity_type_id: number | null;
    starts_at: Date | string;
  }>(
    `SELECT m.id AS member_id, m.name AS member_name, m.image_url, m.image_thumbnail_url,
            ps.id AS service_id, ps.name AS service_name, ce.id AS calendar_event_id, ce.activity_type_id, ce.starts_at
       FROM calendar_event_bookings ceb
       JOIN calendar_events ce ON ce.id = ceb.calendar_event_id AND ce.gym_id = ceb.gym_id
       LEFT JOIN professional_services ps ON ps.id = COALESCE(ceb.professional_service_id, ce.professional_service_id)
       JOIN members m ON m.id = ceb.member_id AND m.gym_id = ceb.gym_id AND m.deleted_at IS NULL
      WHERE ceb.gym_id = ? AND ceb.status = 'pre_booked' AND ${inScope('ceb.member_id')}
        AND ce.status = 'scheduled' AND ce.deleted_at IS NULL
        AND ce.starts_at > UTC_TIMESTAMP() AND ce.starts_at < ?
      ORDER BY m.name ASC, m.id ASC, ce.starts_at ASC`,
    [gymId, horizonEnd],
  );
  // A booking that names no service is the occurrence's: the first service it requires
  // (`loadRequiredServices()`, the list the release pass judges it by). One that
  // requires none needs no credit and is left out.
  const rows: (typeof raw[number] & { service_id: number; service_name: string })[] = [];
  for (const r of raw) {
    if (r.service_id != null) { rows.push({ ...r, service_id: Number(r.service_id), service_name: r.service_name ?? '' }); continue; }
    if (r.activity_type_id == null) continue;
    const required = await loadRequiredServices(db, gymId, Number(r.activity_type_id), Number(r.calendar_event_id));
    const first = [...required].sort((a, b) => Number(a.id) - Number(b.id))[0];
    if (first) rows.push({ ...r, service_id: Number(first.id), service_name: first.name });
  }
  const task: HomeTask = { key: 'prebookings_without_balance', count: 0, samples: [] };
  const byMember = new Map<number, typeof rows>();
  for (const r of rows) {
    const id = Number(r.member_id);
    if (!byMember.has(id)) {
      if (byMember.size >= SERVICE_TASK_MEMBER_CAP) continue;
      byMember.set(id, []);
    }
    byMember.get(id)!.push(r);
  }
  const affected: NonNullable<HomeTask['samples']> = [];
  for (const [memberId, list] of byMember) {
    const [grants, balances] = await Promise.all([
      loadMemberProfessionalServiceGrants(gymId, memberId),
      loadServiceBalanceViews(gymId, memberId),
    ]);
    const byService = new Map<number, typeof list>();
    for (const r of list) {
      const sid = Number(r.service_id);
      byService.set(sid, [...(byService.get(sid) ?? []), r]);
    }
    for (const [serviceId, sessions] of byService) {
      const unfunded = unfundedPrebookingCount(
        sessions.map((s) => gymLocalDate(new Date(s.starts_at), zone)),
        balances.get(serviceId)?.available ?? 0,
        grants,
        serviceId,
      );
      if (unfunded === 0) continue;
      const first = sessions[0];
      affected.push({
        id: memberId, name: first.member_name, detail: first.service_name, sessions: unfunded,
        image_url: first.image_url ?? null, image_thumbnail_url: first.image_thumbnail_url ?? null,
      });
    }
  }
  task.count = new Set(affected.map((a) => a.id)).size;
  task.samples = affected.slice(0, SAMPLE_LIMIT);
  return task;
}

/** Upcoming events inspected for incomplete services; bounds the per-service reads. */
const INCOMPLETE_EVENT_SCAN_LIMIT = 200;
const INCOMPLETE_LIST_LIMIT = 20;

/**
 * #1984 stage 3: upcoming sessions where a Professional Service has at least one
 * booking but not all its places. Derived on read from the per-service capacity
 * (`loadServiceCapacityViews()`), so it is never stored and cannot disagree with
 * the Calendar. Cancelled, past and full services are excluded.
 */
async function loadIncompleteClasses(gymId: string, now: string, onRoster: ReturnType<typeof rosterScope>): Promise<{ count: number; items: IncompleteServiceRow[] }> {
  const { rows: events } = await db.query<any>(
    `SELECT ce.id, ce.starts_at, COALESCE(at.name, ce.title) AS name
       FROM calendar_events ce
       -- #4496: an ad-hoc Professional Services event can be incomplete too.
       LEFT JOIN activity_types at ON at.id = ce.activity_type_id
      WHERE ${LIVE_SESSION} AND ce.starts_at > ?
        AND EXISTS (SELECT 1 FROM calendar_event_bookings eb
                     WHERE eb.calendar_event_id = ce.id AND eb.status IN ('booked','pre_booked') AND eb.professional_service_id IS NOT NULL)
      ORDER BY ce.starts_at ASC, ce.id ASC
      LIMIT ${INCOMPLETE_EVENT_SCAN_LIMIT}`,
    [gymId, now],
  );
  if (events.length === 0) return { count: 0, items: [] };
  const ids = events.map((e: any) => Number(e.id));
  const views = await loadServiceCapacityViews(db, gymId, ids);
  const { rows: people } = await db.query<any>(
    `SELECT ceb.calendar_event_id AS event_id, ceb.professional_service_id AS service_id, COALESCE(m.name, ceb.guest_name) AS name
       FROM calendar_event_bookings ceb
       LEFT JOIN members m ON m.id = ceb.member_id AND m.gym_id = ceb.gym_id
       JOIN calendar_events ce ON ce.id = ceb.calendar_event_id
      WHERE ceb.gym_id = ? AND ceb.status IN ('booked','pre_booked') AND ceb.professional_service_id IS NOT NULL
        AND ${onRoster('ceb.member_id', 'ce')}
        AND ceb.calendar_event_id IN (${ids.map(() => '?').join(',')})
      ORDER BY ceb.booked_at ASC, ceb.id ASC`,
    [gymId, ...ids],
  );
  const all = incompleteServiceRows(
    events.map((e: any) => ({ id: Number(e.id), name: e.name, starts_at: iso(e.starts_at) })),
    views,
    people.map((p: any) => ({ event_id: Number(p.event_id), service_id: Number(p.service_id), name: p.name })),
  );
  return { count: all.length, items: all.slice(0, INCOMPLETE_LIST_LIMIT) };
}

/**
 * The weekly average of attended classes (#1754): actual attendance only
 * (`attendance_status = 'present'` on a still-booked row of a live session),
 * over the last four complete gym-local weeks. Numerator and
 * denominator are over the same members, the active ones.
 */
async function loadAttendanceKpis(gymId: string, today: string, zone: string, activeMembers: number, inScope: MemberScope) {
  const weeks = completedWeekWindows(today, zone, FOUR_WEEKS);
  const { rows } = await db.query<{ starts_at: Date | string }>(
    `SELECT ce.starts_at
       FROM calendar_event_bookings ceb
       JOIN calendar_events ce ON ce.id = ceb.calendar_event_id AND ce.gym_id = ceb.gym_id
       JOIN members m ON m.id = ceb.member_id AND m.gym_id = ceb.gym_id
      WHERE ceb.gym_id = ? AND ceb.status IN ('booked','pre_booked') AND ceb.attendance_status = 'present'
        AND ce.deleted_at IS NULL AND ce.status <> 'cancelled' AND ce.activity_type_id IS NOT NULL
        AND ce.starts_at >= ? AND ce.starts_at < ?
        AND m.deleted_at IS NULL AND ${inScope('m.id')} AND ${latestEnrollmentStatusSql('m')} = 'active'`,
    [gymId, weeks[0].from, weeks[weeks.length - 1].to],
  );
  return attendanceKpis(
    rows.map((r) => ({ at: new Date(r.starts_at).toISOString().replace('T', ' ').slice(0, 19) })),
    weeks,
    activeMembers,
  );
}

/** A UTC instant (as mysql2 hands it back) as its gym-local calendar day. */
function localDay(value: Date | string, zone: string): string {
  return DateTime.fromJSDate(new Date(value)).setZone(zone).toISODate()!;
}

/**
 * #4281: every Member of the gym — soft-deleted ones included, since they were
 * members until they were deleted — as a span of gym-local dates.
 */
async function loadMemberSpans(gymId: string, zone: string, inScope: MemberScope): Promise<MemberSpan[]> {
  const { rows } = await db.query<{ created_at: Date | string; deleted_at: Date | string | null; plan_leave_date: string | null }>(
    `SELECT m.created_at, m.deleted_at, ${memberPlanLeaveDateSql('m')} AS plan_leave_date
       FROM members m
      WHERE m.gym_id = ? AND ${inScope('m.id')}`,
    [gymId],
  );
  return rows.map((r) => ({
    registered_on: localDay(r.created_at, zone),
    leave_date: memberLeaveDate(r.plan_leave_date ?? null, r.deleted_at ? localDay(r.deleted_at, zone) : null),
  }));
}

/**
 * GET /dashboard/home/membership-trends — #4281: the New members card's chart.
 * The last twelve gym-local months: registrations, departures and the members
 * active on the month's last day (today for the current month). Members data,
 * so it needs what Home's members section needs.
 */
homeDashboardRouter.get('/home/membership-trends', async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId, roles: role } = ctx;
  const isSuperadmin = actsAsSuperadmin(ctx);
  try {
    if (!homeAccess(role, isSuperadmin).members) return res.status(403).json({ error: 'Forbidden' });
    const { zone } = await loadGymClock(gymId);
    const today = todayInZone(zone);
    const spans = await loadMemberSpans(gymId, zone, memberScope(getTenantContext(req)));
    res.json({ today, time_zone: zone, months: membershipTrendMonths(spans, today) });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /dashboard/platform-status — #4874: whether each app answers, and how many users are
 * connected to this gym on it now. Home polls it, so it is its own small read rather than a
 * part of `/home`. Counts only: no id or name of a connected user leaves the API. It takes the
 * Members section's access, as the Top Trainers card it replaced did.
 */
homeDashboardRouter.get('/platform-status', async (req, res, next) => {
  const ctx = getTenantContext(req);
  try {
    if (!homeAccess(ctx.roles, actsAsSuperadmin(ctx)).members) return res.status(403).json({ error: 'Forbidden' });
    const entries = await Promise.all(PRESENCE_PLATFORMS.map(async (platform): Promise<[PresencePlatform, PlatformStatus]> => {
      const [status, activeUsers] = await Promise.all([
        readPlatformAvailability(platform),
        // A count that cannot be read is unknown, never zero.
        countActiveUsers(ctx.gymId, platform).catch((err) => {
          req.log.error({ err: (err as Error).message, platform }, 'platform status: active users not read');
          return null;
        }),
      ]);
      return [platform, { status, active_users: activeUsers }];
    }));
    return res.json({ platforms: Object.fromEntries(entries) });
  } catch (err) {
    return next(err);
  }
});

/**
 * GET /dashboard/home — always today (#1754: no date navigation).
 */
homeDashboardRouter.get('/home', async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId, roles: role } = ctx;
  const isSuperadmin = actsAsSuperadmin(ctx);
  try {
    const { zone, firstDay } = await loadGymClock(gymId);
    const today = todayInZone(zone);
    const date = today;
    const day = dayWindow(date, zone);
    const week = weekWindow(today, zone, firstDay);
    const now = nowSql();
    const access = homeAccess(role, isSuperadmin);
    // #4787: every section that counts or names Members answers for the caller's own.
    const inScope = memberScope(getTenantContext(req));
    const onRoster = rosterScope(getTenantContext(req));
    // #4580: Today's Classes and the class figures read the calendar, so they
    // follow its feature key — and with it the gym's Calendar module — exactly
    // as `/calendar-events` does (a native superadmin bypasses, as there).
    if (access.classes && !isSuperadmin) {
      access.classes = await isFeatureEnabled('calendar.calendar', gymId);
    }

    const out: Record<string, unknown> = { date, today, time_zone: zone, access };
    const tasks: HomeTask[] = [];
    const cards: Record<string, unknown> = {};

    if (access.members) {
      const [active, joinedThisWeek, newRecently] = await Promise.all([
        countMembers(gymId, inScope, null, true),
        // The only reliably historical figure: members who joined this week and are active now.
        countMembers(gymId, inScope, week, true),
        // #4281: registered in the latest 30 gym-local days (today included).
        countMembers(gymId, inScope, recentDaysWindow(today, zone, NEW_MEMBERS_WINDOW_DAYS), false),
      ]);
      cards.active_members = { count: active, joined_this_week: joinedThisWeek };
      cards.new_members = { count: newRecently, days: NEW_MEMBERS_WINDOW_DAYS };
      cards.attendance = await loadAttendanceKpis(gymId, today, zone, active, inScope);

      const { rows: welcome } = await db.query<{ id: number; name: string; image_url: string | null; image_thumbnail_url: string | null }>(
        `SELECT m.id, m.name, m.image_url, m.image_thumbnail_url FROM members m
          WHERE m.gym_id = ? AND m.deleted_at IS NULL AND m.welcomed_at IS NULL AND ${inScope('m.id')}
          ORDER BY m.created_at DESC, m.id DESC`,
        [gymId],
      );
      tasks.push({
        key: 'welcome_new_members',
        count: welcome.length,
        samples: welcome.slice(0, SAMPLE_LIMIT).map((r) => ({
          id: Number(r.id), name: r.name, image_url: r.image_url ?? null, image_thumbnail_url: r.image_thumbnail_url ?? null,
        })),
      });
      // #3104: Access = To be Reviewed is derived (a stored `granted` with a failed/expired
      // Payment Status), so the task counts with the very predicate deriveAccessRights() applies.
      const { rows: review } = await db.query<{ id: number; name: string; image_url: string | null; image_thumbnail_url: string | null }>(
        `SELECT t.id, t.name, t.image_url, t.image_thumbnail_url FROM (
           SELECT m.id, m.name, m.image_url, m.image_thumbnail_url, m.created_at,
                  ${memberPaymentStatusSql('m')} AS payment_status
             FROM members m
            WHERE m.gym_id = ? AND m.deleted_at IS NULL AND m.access_rights = 'granted' AND ${inScope('m.id')}
         ) t
         WHERE t.payment_status IN (${PAYMENT_PROBLEM_STATUSES.map((s) => `'${s}'`).join(', ')})
         ORDER BY t.created_at DESC, t.id DESC`,
        [gymId],
      );
      tasks.push({
        key: 'access_to_review',
        count: review.length,
        samples: review.slice(0, SAMPLE_LIMIT).map((r) => ({
          id: Number(r.id), name: r.name, image_url: r.image_url ?? null, image_thumbnail_url: r.image_thumbnail_url ?? null,
        })),
      });
      tasks.push(await loadReleasedPrebookings(gymId, inScope));
      tasks.push(await loadUnfundedPrebookings(gymId, zone, inScope));
      // #4206: Home → Merchandise, every paid Merchandise purchase still awaiting delivery
      // (Deliver and Close Delivery are Members writes, so the section follows the Members read).
      out.merchandise_deliveries = await loadMerchandiseAwaitingDelivery(gymId, inScope);
      // #4206 stage 3: and every plan's Merchandise grant still awaiting delivery, one row per member.
      out.plan_merchandise_deliveries = await loadPlanMerchandiseAwaitingDelivery(gymId, inScope);

      const { rows: latest } = await db.query<any>(
        `SELECT m.id, m.name, m.image_url, m.created_at,
                ${MEMBER_PLAN_NAMES_SQL} AS plan_name
           FROM members m
          WHERE m.gym_id = ? AND m.deleted_at IS NULL AND ${inScope('m.id')}
          ORDER BY m.created_at DESC, m.id DESC
          LIMIT 5`,
        [gymId],
      );
      out.latest_members = latest.map((r: any) => ({
        id: Number(r.id), name: r.name, image_url: r.image_url ?? null,
        created_at: iso(r.created_at), plan_name: r.plan_name ?? null,
      }));
    }

    if (access.classes) {
      const { rows: classes } = await db.query<any>(
        `SELECT ce.id, ce.starts_at, ce.ends_at, ce.status, at.name AS name,
                gmt.name AS trainer_name, sp.name AS space_name, ps.name AS service_name, ce.professional_service_id AS service_id, cn.name AS center_name,
                ${effectiveEventCapacitySql()} AS capacity,
                (SELECT COUNT(*) FROM calendar_event_bookings b WHERE b.calendar_event_id = ce.id AND b.status IN ('booked','pre_booked')) AS booked_count,
                (SELECT COUNT(*) FROM calendar_event_bookings b WHERE b.calendar_event_id = ce.id AND b.status = 'waitlisted') AS waitlist_count
           FROM calendar_events ce
           JOIN activity_types at ON at.id = ce.activity_type_id
           LEFT JOIN gym_memberships gmt ON gmt.id = ce.trainer_membership_id
           LEFT JOIN spaces sp ON sp.id = ce.space_id
           LEFT JOIN professional_services ps ON ps.id = ce.professional_service_id
           LEFT JOIN centers cn ON cn.id = ce.center_id
          WHERE ${LIVE_SESSION} AND ce.starts_at >= ? AND ce.starts_at < ?
            AND EXISTS (SELECT 1 FROM calendar_event_bookings eb
                         WHERE eb.calendar_event_id = ce.id AND eb.status IN ('booked','pre_booked'))
          ORDER BY ce.starts_at ASC, ce.id ASC`,
        [gymId, day.from, day.to],
      );
      // #3096: who is booked (read-only), each with the day they last attended.
      const ids = classes.map((c: any) => Number(c.id));
      const attendeesByEvent = new Map<number, any[]>();
      if (ids.length > 0) {
        const ph = ids.map(() => '?').join(',');
        const { rows: att } = await db.query<any>(
          // #4877: a Trial Guest (no Member) is listed with the remarks of their booking.
          `SELECT b.calendar_event_id AS event_id, b.id AS booking_id, m.id AS member_id, COALESCE(m.name, b.guest_name) AS name,
                  b.guest_remarks,
                  COALESCE(m.image_thumbnail_url, m.image_url) AS image_url,
                  (SELECT MAX(pe.starts_at)
                     FROM calendar_event_bookings pb
                     JOIN calendar_events pe ON pe.id = pb.calendar_event_id
                    WHERE pb.member_id = m.id AND pb.gym_id = b.gym_id AND pb.status IN ('booked','pre_booked')
                      AND pb.attendance_status <> 'absent' AND pe.starts_at < ?
                      AND pe.id <> b.calendar_event_id) AS last_attended
             FROM calendar_event_bookings b
             LEFT JOIN members m ON m.id = b.member_id
             JOIN calendar_events ce ON ce.id = b.calendar_event_id
            WHERE ${onRoster('b.member_id', 'ce')} AND b.gym_id = ? AND b.status IN ('booked','pre_booked') AND b.calendar_event_id IN (${ph})
            ORDER BY name ASC, b.id ASC`,
          [now, gymId, ...ids],
        );
        for (const r of att) {
          const arr = attendeesByEvent.get(Number(r.event_id)) ?? [];
          arr.push({
            booking_id: Number(r.booking_id), member_id: r.member_id == null ? null : Number(r.member_id),
            is_guest: r.member_id == null, remarks: r.guest_remarks ?? null, name: r.name, image_url: r.image_url ?? null, last_attended: r.last_attended ? iso(r.last_attended) : null,
          });
          attendeesByEvent.set(Number(r.event_id), arr);
        }
      }
      const list = classes.map((c: any) => ({
        id: Number(c.id), name: c.name, starts_at: iso(c.starts_at), ends_at: iso(c.ends_at), status: c.status,
        trainer_name: c.trainer_name ?? null, space_name: c.space_name ?? null,
        service_name: c.service_name ?? null, center_name: c.center_name ?? null, has_service: c.service_id != null,
        attendees: attendeesByEvent.get(Number(c.id)) ?? [],
        capacity: c.capacity == null ? null : Number(c.capacity),
        booked_count: Number(c.booked_count), waitlist_count: Number(c.waitlist_count),
      }));
      out.classes = list;
      const { rows: totalRows } = await db.query<{ c: number | string }>(
        `SELECT COUNT(*) AS c FROM calendar_events ce
          WHERE ${LIVE_SESSION} AND ce.starts_at >= ? AND ce.starts_at < ?`,
        [gymId, day.from, day.to],
      );
      cards.classes_today = {
        count: list.length,
        total: Number(totalRows[0]?.c ?? 0),
        waitlist_total: list.reduce((n: number, c: any) => n + c.waitlist_count, 0),
      };

      out.incomplete_classes = await loadIncompleteClasses(gymId, now, onRoster);

      const weekParams = [gymId, now, week.from, week.to];
      const weekScope = `${LIVE_SESSION} AND ce.ends_at > ? AND ce.starts_at >= ? AND ce.starts_at < ?`;
      const [{ rows: noSpace }, { rows: noTrainer }, { rows: waitEvents }] = await Promise.all([
        db.query<{ c: number | string }>(`SELECT COUNT(*) AS c FROM calendar_events ce WHERE ${weekScope} AND ce.space_id IS NULL`, [gymId, now, week.from, week.to]),
        db.query<{ c: number | string }>(`SELECT COUNT(*) AS c FROM calendar_events ce WHERE ${weekScope} AND ce.trainer_membership_id IS NULL`, weekParams),
        db.query<{ events: number | string; people: number | string | null }>(
          `SELECT COUNT(*) AS events, SUM(w.n) AS people
             FROM calendar_events ce
             JOIN (SELECT calendar_event_id, COUNT(*) AS n FROM calendar_event_bookings
                    WHERE gym_id = ? AND status = 'waitlisted' GROUP BY calendar_event_id) w
               ON w.calendar_event_id = ce.id
            WHERE ${LIVE_SESSION} AND ce.starts_at > ?`,
          [gymId, gymId, now],
        ),
      ]);
      tasks.push({ key: 'events_without_space', count: Number(noSpace[0].c) });
      tasks.push({ key: 'events_without_trainer', count: Number(noTrainer[0].c) });
      tasks.push({ key: 'events_with_waitlist', count: Number(waitEvents[0].events), secondary: Number(waitEvents[0].people ?? 0) });
    }

    if (access.payments) {
      const p = await loadPayments(gymId, day);
      cards.outstanding_payments = { count: p.outstandingCount, amount: p.outstandingAmount, paid_count: p.paidOnDay, currency: 'EUR' };
      tasks.push({ key: 'payments_with_issues', count: p.outstandingCount });
      out.problem_billing_events = await loadProblemBillingEvents(gymId);
      out.unpaid_mandatory_products = await loadMandatoryProductCard(gymId, getRequestLocale(req));
    }

    const themeImage = await loadThemeHomeImage(gymId);
    const welcomeImage = themeImage ? null : await loadWelcomeImage(gymId, (await loadGymClock(gymId)).zone);
    out.welcome_image_url = themeImage ?? welcomeImage?.url ?? null;
    out.welcome_exercise_id = welcomeImage?.id ?? null;

    out.cards = cards;
    out.tasks = visibleTasks(tasks);
    // #4746: addressed to the caller, so no module gates them.
    out.reminders = await loadHomeReminders(getTenantContext(req), today);
    res.json(out);
  } catch (err) {
    next(err);
  }
});
