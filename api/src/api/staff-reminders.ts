/**
 * #4746: staff reminders. `domain/staffReminders.ts` decides what a reminder is;
 * this file is its SQL and its routes.
 *
 * Any staff role may write a reminder. Who may do what with an existing one:
 *  - read, Done, Delete: its creator, its recipients and a Gym Manager;
 *  - Edit: its creator and a Gym Manager.
 * One the caller may not read answers 404, as another gym's does.
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import { db, type Tx } from '../infra/db';
import { recordAudit } from '../infra/audit';
import { getTenantContext, requireRole, type TenantContext } from '../infra/tenantContext';
import { ASSIGNABLE_ROLES, STAFF_PROFILES } from '../infra/permissions';
import { resolveRequestActor } from '../domain/auditActor';
import { todayInZone } from '../domain/homeDashboard';
import {
  isReminderDue, isReminderVisible, parseReminderInput, profilesOfRoles,
  type ReminderDueMode, type ReminderRecipient,
} from '../domain/staffReminders';
import { loadGymTimeZone } from './event-times';

export const staffRemindersRouter = Router();
staffRemindersRouter.use(requireRole(...ASSIGNABLE_ROLES));

interface Viewer {
  gymId: string;
  userId: string;
  /** False for a superadmin acting as themselves: not one of the gym's staff. */
  isStaff: boolean;
  staffId: number | null;
  profiles: string[];
  isManager: boolean;
}

async function loadViewer(ctx: TenantContext): Promise<Viewer> {
  const isStaff = ctx.gymMembershipId !== null;
  const { rows } = isStaff
    ? await db.query<{ id: number }>(
      'SELECT id FROM staff WHERE gym_membership_id = ? AND gym_id = ? AND deleted_at IS NULL LIMIT 1',
      [ctx.gymMembershipId, ctx.gymId],
    )
    : { rows: [] };
  return {
    gymId: ctx.gymId,
    userId: ctx.effectiveUserId,
    isStaff,
    staffId: rows[0] ? Number(rows[0].id) : null,
    profiles: isStaff ? profilesOfRoles(ctx.roles) : [],
    isManager: ctx.roles.includes('admin'),
  };
}

/** Whether the viewer is one of the reminder's (`sr`) recipients. */
function isRecipientSql(viewer: Viewer): { sql: string; params: unknown[] } {
  const rules = ["(r.kind = 'self' AND sr.created_by_user_id = ?)"];
  const params: unknown[] = [viewer.userId];
  if (viewer.isStaff) rules.push("r.kind = 'all'");
  if (viewer.profiles.length > 0) {
    rules.push(`(r.kind = 'profile' AND r.profile IN (${viewer.profiles.map(() => '?').join(', ')}))`);
    params.push(...viewer.profiles);
  }
  if (viewer.staffId !== null) {
    rules.push("(r.kind = 'staff' AND r.staff_id = ?)");
    params.push(viewer.staffId);
  }
  return {
    sql: `EXISTS (SELECT 1 FROM staff_reminder_recipients r WHERE r.reminder_id = sr.id AND (${rules.join(' OR ')}))`,
    params,
  };
}

interface ReminderRow {
  id: number;
  summary: string;
  description: string | null;
  icon: string | null;
  due_mode: ReminderDueMode;
  due_date: string | null;
  status: string;
  created_by_user_id: string;
  created_at: Date | string;
  created_by: string | null;
  modified_at: Date | string | null;
  modified_by: string | null;
}

type RecipientView = ReminderRecipient & { name?: string | null };

/** The gym's pending reminders matching `where`, those whose date has come first. */
async function loadPending(gymId: string, where: string, params: unknown[]): Promise<ReminderRow[]> {
  const { rows } = await db.query<ReminderRow>(
    `SELECT sr.id, sr.summary, sr.description, sr.icon, sr.due_mode,
            DATE_FORMAT(sr.due_date, '%Y-%m-%d') AS due_date, sr.status, sr.created_by_user_id,
            sr.created_at, sr.created_by, sr.modified_at, sr.modified_by
       FROM staff_reminders sr
      WHERE sr.gym_id = ? AND sr.status = 'pending' AND ${where}
      ORDER BY sr.due_date IS NULL, sr.due_date, sr.id`,
    [gymId, ...params],
  );
  return rows;
}

async function loadRecipients(gymId: string, ids: number[]): Promise<Map<number, RecipientView[]>> {
  const out = new Map<number, RecipientView[]>();
  if (ids.length === 0) return out;
  const { rows } = await db.query<{ reminder_id: number; kind: ReminderRecipient['kind']; profile: string | null; staff_id: number | null; name: string | null }>(
    `SELECT r.reminder_id, r.kind, r.profile, r.staff_id, TRIM(CONCAT(s.first_name, ' ', s.last_name)) AS name
       FROM staff_reminder_recipients r
       LEFT JOIN staff s ON s.id = r.staff_id AND s.gym_id = r.gym_id
      WHERE r.gym_id = ? AND r.reminder_id IN (${ids.map(() => '?').join(', ')})
      ORDER BY r.id`,
    [gymId, ...ids],
  );
  for (const r of rows) {
    const view: RecipientView = r.kind === 'staff' ? { kind: 'staff', staff_id: Number(r.staff_id), name: r.name }
      : r.kind === 'profile' ? { kind: 'profile', profile: r.profile! }
        : { kind: r.kind };
    const id = Number(r.reminder_id);
    out.set(id, [...(out.get(id) ?? []), view]);
  }
  return out;
}

function reminderView(row: ReminderRow, recipients: RecipientView[], viewer: Viewer, today: string) {
  const { created_by_user_id, ...rest } = row;
  const isMine = created_by_user_id === viewer.userId;
  return {
    ...rest,
    id: Number(row.id),
    recipients,
    is_due: isReminderDue(row, today),
    is_mine: isMine,
    can_edit: isMine || viewer.isManager,
  };
}

/** The pending reminders the viewer may read: every one for a Gym Manager, else their own and the ones they receive. */
async function loadReadable(viewer: Viewer, id?: number) {
  const recipient = isRecipientSql(viewer);
  const where = [
    viewer.isManager ? 'TRUE' : `(sr.created_by_user_id = ? OR ${recipient.sql})`,
    ...(id !== undefined ? ['sr.id = ?'] : []),
  ].join(' AND ');
  const params = [
    ...(viewer.isManager ? [] : [viewer.userId, ...recipient.params]),
    ...(id !== undefined ? [id] : []),
  ];
  const rows = await loadPending(viewer.gymId, where, params);
  const [recipients, zone] = await Promise.all([
    loadRecipients(viewer.gymId, rows.map((r) => Number(r.id))),
    loadGymTimeZone(viewer.gymId),
  ]);
  const today = todayInZone(zone);
  return rows.map((r) => reminderView(r, recipients.get(Number(r.id)) ?? [], viewer, today));
}

/** Home → Today's Tasks: the reminders addressed to the caller that `today` shows. */
export async function loadHomeReminders(ctx: TenantContext, today: string) {
  if (!ctx.roles.some((r) => ASSIGNABLE_ROLES.includes(r))) return [];
  const viewer = await loadViewer(ctx);
  const recipient = isRecipientSql(viewer);
  const rows = (await loadPending(ctx.gymId, recipient.sql, recipient.params)).filter((r) => isReminderVisible(r, today));
  const recipients = await loadRecipients(ctx.gymId, rows.map((r) => Number(r.id)));
  return rows.map((r) => reminderView(r, recipients.get(Number(r.id)) ?? [], viewer, today));
}

/**
 * Whether every named staff member can be reminded: a live Staff record of this
 * gym with a login, since Home is where the reminder is read. One the reminder
 * already names (`keep`) stays valid, so losing a login never blocks an edit.
 */
async function staffRecipientsAreValid(gymId: string, recipients: ReminderRecipient[], keep: RecipientView[] = []): Promise<boolean> {
  const kept = new Set(keep.flatMap((r) => (r.kind === 'staff' ? [r.staff_id] : [])));
  const ids = recipients.flatMap((r) => (r.kind === 'staff' && !kept.has(r.staff_id) ? [r.staff_id] : []));
  if (ids.length === 0) return true;
  const { rows } = await db.query<{ id: number }>(
    `SELECT id FROM staff
      WHERE gym_id = ? AND deleted_at IS NULL AND gym_membership_id IS NOT NULL
        AND id IN (${ids.map(() => '?').join(', ')})`,
    [gymId, ...ids],
  );
  return rows.length === ids.length;
}

async function insertRecipients(tx: Tx, gymId: string, reminderId: number, recipients: ReminderRecipient[]): Promise<void> {
  for (const r of recipients) {
    await tx.query(
      'INSERT INTO staff_reminder_recipients (gym_id, reminder_id, kind, staff_id, profile) VALUES (?, ?, ?, ?, ?)',
      [gymId, reminderId, r.kind, r.kind === 'staff' ? r.staff_id : null, r.kind === 'profile' ? r.profile : null],
    );
  }
}

const INVALID_STAFF = { error: 'One or more staff recipients are not valid for this gym' };
const NOT_FOUND = { error: 'Reminder not found' };

function reminderId(req: Request): number {
  const id = Number(req.params.id);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

staffRemindersRouter.get('/', async (req, res, next) => {
  try {
    res.json(await loadReadable(await loadViewer(getTenantContext(req))));
  } catch (err) {
    next(err);
  }
});

/** What the form offers. Names only: a role with no access to Staff can still address a colleague. */
staffRemindersRouter.get('/recipient-options', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const { rows } = await db.query<{ id: number; name: string }>(
      `SELECT id, TRIM(CONCAT(first_name, ' ', last_name)) AS name
         FROM staff
        WHERE gym_id = ? AND deleted_at IS NULL AND gym_membership_id IS NOT NULL
        ORDER BY first_name, last_name, id`,
      [gymId],
    );
    res.json({ profiles: STAFF_PROFILES, staff: rows.map((r) => ({ id: Number(r.id), name: r.name })) });
  } catch (err) {
    next(err);
  }
});

staffRemindersRouter.post('/', async (req, res, next) => {
  const ctx = getTenantContext(req);
  try {
    const parsed = parseReminderInput(req.body);
    if ('error' in parsed) return res.status(400).json(parsed);
    const { recipients, ...input } = parsed.value;
    if (!(await staffRecipientsAreValid(ctx.gymId, recipients))) return res.status(400).json(INVALID_STAFF);

    const id = await db.transaction(async (tx) => {
      const { insertId } = await tx.query(
        `INSERT INTO staff_reminders
           (gym_id, summary, description, icon, due_mode, due_date, created_by_user_id, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [ctx.gymId, input.summary, input.description, input.icon, input.due_mode, input.due_date, ctx.effectiveUserId, resolveRequestActor(ctx)],
      );
      await insertRecipients(tx, ctx.gymId, Number(insertId), recipients);
      return Number(insertId);
    });
    recordAudit(req, { action: 'create', entityType: 'staff_reminder', entityId: id, next: parsed.value });
    const [created] = await loadReadable(await loadViewer(ctx), id);
    res.status(201).json(created);
  } catch (err) {
    next(err);
  }
});

staffRemindersRouter.put('/:id', async (req, res, next) => {
  const ctx = getTenantContext(req);
  const id = reminderId(req);
  try {
    const viewer = await loadViewer(ctx);
    const [current] = await loadReadable(viewer, id);
    if (!current) return res.status(404).json(NOT_FOUND);
    if (!current.can_edit) return res.status(403).json({ error: 'Only its creator or a Gym Manager can edit a reminder' });
    const parsed = parseReminderInput(req.body);
    if ('error' in parsed) return res.status(400).json(parsed);
    const { recipients, ...input } = parsed.value;
    if (!(await staffRecipientsAreValid(ctx.gymId, recipients, current.recipients))) return res.status(400).json(INVALID_STAFF);

    const saved = await db.transaction(async (tx) => {
      const { rowCount } = await tx.query(
        `UPDATE staff_reminders
            SET summary = ?, description = ?, icon = ?, due_mode = ?, due_date = ?,
                modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE id = ? AND gym_id = ? AND status = 'pending'`,
        [input.summary, input.description, input.icon, input.due_mode, input.due_date, resolveRequestActor(ctx), id, ctx.gymId],
      );
      if (!rowCount) return false;
      await tx.query('DELETE FROM staff_reminder_recipients WHERE reminder_id = ? AND gym_id = ?', [id, ctx.gymId]);
      await insertRecipients(tx, ctx.gymId, id, recipients);
      return true;
    });
    if (!saved) return res.status(404).json(NOT_FOUND);
    recordAudit(req, {
      action: 'update', entityType: 'staff_reminder', entityId: id,
      previous: {
        summary: current.summary, description: current.description, icon: current.icon,
        due_mode: current.due_mode, due_date: current.due_date, recipients: current.recipients,
      },
      next: parsed.value,
    });
    const [updated] = await loadReadable(viewer, id);
    res.json(updated);
  } catch (err) {
    next(err);
  }
});

/** The one way a reminder leaves `pending`; a second Done or Delete finds nothing pending and answers 404. */
async function closeReminder(req: Request, res: Response, next: NextFunction, status: 'done' | 'deleted') {
  const ctx = getTenantContext(req);
  const id = reminderId(req);
  try {
    const [current] = await loadReadable(await loadViewer(ctx), id);
    if (!current) return res.status(404).json(NOT_FOUND);
    const { rowCount } = await db.query(
      `UPDATE staff_reminders SET status = ?, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ? AND status = 'pending'`,
      [status, resolveRequestActor(ctx), id, ctx.gymId],
    );
    if (!rowCount) return res.status(404).json(NOT_FOUND);
    recordAudit(req, {
      action: status === 'done' ? 'complete' : 'soft_delete', entityType: 'staff_reminder', entityId: id,
      previous: { status: 'pending' }, next: { status },
    });
    res.status(204).send();
  } catch (err) {
    next(err);
  }
}

staffRemindersRouter.post('/:id/done', (req, res, next) => closeReminder(req, res, next, 'done'));
staffRemindersRouter.delete('/:id', (req, res, next) => closeReminder(req, res, next, 'deleted'));
