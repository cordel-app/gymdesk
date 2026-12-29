/**
 * #4787 — which Members a staff member may open. The one place that decides it.
 *
 * A gym chooses (`gyms.staff_member_access`) whether its Personal Trainers and Nutritionists see
 * all Members or only their own. A Member is theirs when either is true:
 *
 *  1. the Member's record names them (`member_staff_assignments`), or
 *  2. the Member has a live booking in a session they give (as its trainer or standing in),
 *     upcoming or ended in the last `SESSION_ACCESS_DAYS` days.
 *
 * Every other role is never limited, and a person with several profiles has the widest access of
 * them, so one Gym Manager or Front Desk profile lifts the limit.
 *
 * Three uses, all from the tenant context:
 *  - `refuseUnassignedMember()` runs on every tenant request (`tenantContext.ts`), so any route
 *    under `/members/:id`, and any body that names a Member, is covered without asking;
 *  - `memberScope(ctx)` / `rosterScope(ctx)` are conditions for a query that lists Members or
 *    their records: every such query a trainer or nutritionist can reach carries one;
 *  - `refuseSessionTakeover` keeps a limited caller from making other people theirs by naming
 *    themselves the trainer of a session already booked;
 *  - `assignedRecordParam()` guards a router whose `:id` is a record of a Member (a plan, a goal).
 */
import type { NextFunction, Request, Response } from 'express';
import { db } from './db';
import type { RoleSet } from './permissions';
import type { TenantContext } from './tenantContext';
import { LIVE_BOOKING_STATUSES_SQL } from '../domain/bookingStatus';

export const STAFF_MEMBER_ACCESS = ['all', 'assigned'] as const;
export type StaffMemberAccess = (typeof STAFF_MEMBER_ACCESS)[number];

/** How long a session keeps its trainer's access to the people who were booked in it. */
export const SESSION_ACCESS_DAYS = 30;

const ALL_MEMBERS_ROLES = ['admin', 'front_desk'];
const LIMITED_ROLES = ['trainer_performance', 'nutritionist'];

/** Whether these roles are limited to their own Members in a gym that says so. */
export function isLimitedToAssigned(roles: RoleSet, access: unknown): boolean {
  const held: readonly string[] = typeof roles === 'string' ? [roles] : roles;
  return access === 'assigned'
    && held.some((r) => LIMITED_ROLES.includes(r))
    && !held.some((r) => ALL_MEMBERS_ROLES.includes(r));
}

/** A condition over a column holding a member id. */
export type MemberScope = (memberIdColumn: string) => string;
export const everyMember: MemberScope = () => 'TRUE';

/** The caller's `gym_memberships.id`, written into the SQL: an integer of ours, never input. */
function limitedTo(ctx: TenantContext): number | null {
  if (!ctx.assignedMembersOnly) return null;
  const id = Number(ctx.gymMembershipId);
  if (!Number.isInteger(id) || id <= 0) throw new Error('A caller limited to their Members has no membership');
  return id;
}

/** `<=>`, so a session without a trainer answers false and not NULL: the condition is also negated. */
const givenBy = (event: string, me: number) =>
  `(${event}.trainer_membership_id <=> ${me} OR ${event}.effective_trainer_membership_id <=> ${me})`;

/** A live booking (`scope_b`) in a session (`scope_e`) recent enough to count. */
const SESSION_COUNTS = `scope_b.gym_id = scope_e.gym_id
         AND scope_b.status IN ${LIVE_BOOKING_STATUSES_SQL}
         AND scope_e.deleted_at IS NULL AND scope_e.status <> 'cancelled'
         AND scope_e.ends_at >= UTC_TIMESTAMP() - INTERVAL ${SESSION_ACCESS_DAYS} DAY`;

/**
 * #4840: rule 2 as `(member_id, staff_id)` rows, for the views that show who is whose. Takes one
 * `gym_id` parameter.
 */
export const sessionRelationsSql = `
  SELECT DISTINCT scope_b.member_id, scope_s.id AS staff_id
    FROM calendar_events scope_e
    JOIN calendar_event_bookings scope_b ON scope_b.calendar_event_id = scope_e.id
    JOIN staff scope_s ON scope_s.gym_id = scope_e.gym_id AND scope_s.deleted_at IS NULL
     AND scope_s.gym_membership_id IN (scope_e.trainer_membership_id, scope_e.effective_trainer_membership_id)
   WHERE scope_e.gym_id = ? AND ${SESSION_COUNTS}`;

/** The Members the caller may open. A membership belongs to one gym, so it also keeps the tenant. */
export function memberScope(ctx: TenantContext): MemberScope {
  const me = limitedTo(ctx);
  if (me === null) return everyMember;
  return (member) => `(EXISTS (
      SELECT 1 FROM member_staff_assignments scope_a
        JOIN staff scope_s ON scope_s.id = scope_a.staff_id AND scope_s.deleted_at IS NULL
       WHERE scope_a.member_id = ${member} AND scope_s.gym_membership_id = ${me})
    OR EXISTS (
      SELECT 1 FROM calendar_event_bookings scope_b
        JOIN calendar_events scope_e ON scope_e.id = scope_b.calendar_event_id
       WHERE scope_b.member_id = ${member} AND ${SESSION_COUNTS}
         AND ${givenBy('scope_e', me)}))`;
}

/** The people of a session: the caller's own Members, and everyone in a session the caller gives. */
export function rosterScope(ctx: TenantContext): (memberIdColumn: string, eventAlias: string) => string {
  const me = limitedTo(ctx);
  if (me === null) return () => 'TRUE';
  const inScope = memberScope(ctx);
  return (member, event) => `(${givenBy(event, me)} OR ${inScope(member)})`;
}

async function allAssigned(ctx: TenantContext, ids: number[]): Promise<boolean> {
  const unique = [...new Set(ids)];
  const { rows } = await db.query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM members m
      WHERE m.gym_id = ? AND m.id IN (${unique.map(() => '?').join(',')}) AND ${memberScope(ctx)('m.id')}`,
    [ctx.gymId, ...unique],
  );
  return Number(rows[0].n) === unique.length;
}

/** An id exactly as a route would read it. MySQL reads '12abc' as 12, so nothing else is one. */
const asId = (value: unknown) => (/^\d{1,10}$/.test(String(value)) ? Number(value) : NaN);

/** The Members a request names: the one in a `/members/:id` path and those in its body. */
export function namedMemberIds(path: string, body: unknown): number[] {
  const ids: number[] = [];
  const segment = /^\/members\/([^/]+)/i.exec(path)?.[1];
  if (segment !== undefined) {
    let decoded = segment;
    try { decoded = decodeURIComponent(segment); } catch { /* Express refuses it too */ }
    // A word is a route of the list (`/members/count`), never a Member.
    if (!/^[a-z-]+$/i.test(decoded)) ids.push(asId(decoded));
  }
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const { member_id, requesting_member_id, member_ids } = body as Record<string, unknown>;
    for (const value of [member_id, requesting_member_id, ...(Array.isArray(member_ids) ? member_ids : [])]) {
      if (value !== undefined && value !== null && value !== '') ids.push(asId(value));
    }
  }
  return ids;
}

/** Answers 404 when a limited caller names a Member who is not theirs; true when it did. */
export async function refuseUnassignedMember(req: Request, res: Response): Promise<boolean> {
  const ctx = req.tenantCtx!;
  if (!ctx.assignedMembersOnly) return false;
  const ids = namedMemberIds(req.baseUrl + req.path, req.body);
  if (ids.length === 0) return false;
  if (!ids.some(Number.isNaN) && await allAssigned(ctx, ids)) return false;
  res.status(404).json({ error: 'Member not found', code: 'member_not_assigned' });
  return true;
}

/**
 * For the routes that change a session's trainer: a limited caller cannot name themselves the
 * trainer of a session with somebody else's Members in it, because that would assign those Members
 * to them. The trainer who gives it, the Gym Manager or Front Desk can hand it over.
 */
export async function refuseSessionTakeover(req: Request, res: Response, next: NextFunction) {
  try {
    const ctx = req.tenantCtx!;
    const named = req.body?.trainer_membership_id;
    if (!ctx.assignedMembersOnly || named == null || parseFloat(String(named)) !== Number(ctx.gymMembershipId)) return next();
    const { rows } = await db.query(
      `SELECT 1 FROM calendar_events e
         JOIN calendar_event_bookings b ON b.calendar_event_id = e.id AND b.status IN ${LIVE_BOOKING_STATUSES_SQL}
        WHERE e.id = ? AND e.gym_id = ? AND NOT ${rosterScope(ctx)('b.member_id', 'e')} LIMIT 1`,
      [req.params.id, ctx.gymId],
    );
    if (rows.length === 0) return next();
    res.status(403).json({
      error: 'Ask the session\'s trainer, the Gym Manager or Front Desk to hand this session over to you',
      code: 'session_takeover_not_allowed',
    });
  } catch (err) { next(err); }
}

/**
 * A `router.param('id')` for a router whose `:id` is a record of a Member. `rosterOfEvent` is for
 * a record of a session, which the trainer who gives it may also open.
 */
export function assignedRecordParam(
  table: string,
  notFound: string,
  { member = 'member_id', rosterOfEvent = false }: { member?: string; rosterOfEvent?: boolean } = {},
) {
  return async (req: Request, res: Response, next: NextFunction, value: string) => {
    try {
      const ctx = req.tenantCtx;
      if (!ctx?.assignedMembersOnly) return next();
      const id = asId(value);
      if (!Number.isNaN(id)) {
        const condition = rosterOfEvent
          ? rosterScope(ctx)(`r.${member}`, 'e')
          : memberScope(ctx)(`r.${member}`);
        const { rows } = await db.query(
          `SELECT 1 FROM ${table} r ${rosterOfEvent ? 'JOIN calendar_events e ON e.id = r.calendar_event_id' : ''}
            WHERE r.id = ? AND r.gym_id = ? AND ${condition}`,
          [id, ctx.gymId],
        );
        if (rows.length > 0) return next();
      }
      res.status(404).json({ error: notFound });
    } catch (err) { next(err); }
  };
}
