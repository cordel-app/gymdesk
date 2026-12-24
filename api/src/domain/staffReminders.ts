/**
 * #4746: what a staff reminder is — pure, no DB and no HTTP.
 *
 * A reminder is one row with one status (`pending` → `done` | `deleted`),
 * whoever it is addressed to. Its recipients are rules resolved when Home is
 * read, never a frozen list of people: `self` (its creator), `staff` (one staff
 * member), `profile` (every holder of a staff profile) and `all` (all staff).
 */
import { STAFF_PROFILES, roleForProfile, type RoleSet } from '../infra/permissions';
import { parseDashboardDate } from './homeDashboard';
import { COMMUNICATION_MESSAGE_MAX, COMMUNICATION_TITLE_MAX, isCommunicationIcon, type CommunicationIcon } from './staffCommunication';

export const REMINDER_SUMMARY_MAX = COMMUNICATION_TITLE_MAX;
export const REMINDER_DESCRIPTION_MAX = COMMUNICATION_MESSAGE_MAX;

/** Mirrors `chk_staff_reminders_due_mode` (migration 595). */
export const REMINDER_DUE_MODES = ['before', 'on', 'none'] as const;
export type ReminderDueMode = (typeof REMINDER_DUE_MODES)[number];

export type ReminderRecipient =
  | { kind: 'self' }
  | { kind: 'all' }
  | { kind: 'profile'; profile: string }
  | { kind: 'staff'; staff_id: number };

export interface ReminderInput {
  summary: string;
  description: string | null;
  icon: CommunicationIcon | null;
  due_mode: ReminderDueMode;
  due_date: string | null;
  recipients: ReminderRecipient[];
}

/**
 * The recipients of a request, without duplicates and in one order (self, all,
 * profiles, staff). *All staff* already reaches every profile and person, so it
 * absorbs them; `self` stays beside it, because a creator with no Staff login
 * (a superadmin) is not one of the staff.
 */
export function normalizeReminderRecipients(input: unknown): ReminderRecipient[] | null {
  if (!Array.isArray(input) || input.length === 0) return null;
  let self = false;
  let all = false;
  const profiles = new Set<string>();
  const staff = new Set<number>();
  for (const raw of input) {
    const r = (raw ?? {}) as Record<string, unknown>;
    if (r.kind === 'self') self = true;
    else if (r.kind === 'all') all = true;
    else if (r.kind === 'profile' && typeof r.profile === 'string' && STAFF_PROFILES.includes(r.profile)) profiles.add(r.profile);
    else if (r.kind === 'staff' && typeof r.staff_id === 'number' && Number.isInteger(r.staff_id) && r.staff_id > 0) staff.add(r.staff_id);
    else return null;
  }
  const out: ReminderRecipient[] = [];
  if (self) out.push({ kind: 'self' });
  if (all) return [...out, { kind: 'all' }];
  for (const profile of STAFF_PROFILES) if (profiles.has(profile)) out.push({ kind: 'profile', profile });
  for (const staff_id of staff) out.push({ kind: 'staff', staff_id });
  return out;
}

/** The one judge of a create or edit body; an edit sends the whole reminder. */
export function parseReminderInput(body: unknown): { value: ReminderInput } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const summary = typeof b.summary === 'string' ? b.summary.trim() : '';
  if (!summary) return { error: 'summary is required' };
  if (summary.length > REMINDER_SUMMARY_MAX) return { error: `summary must be at most ${REMINDER_SUMMARY_MAX} characters` };

  if (b.description != null && typeof b.description !== 'string') return { error: 'description must be text' };
  const description = ((b.description as string | null | undefined) ?? '').trim() || null;
  if (description && description.length > REMINDER_DESCRIPTION_MAX) {
    return { error: `description must be at most ${REMINDER_DESCRIPTION_MAX} characters` };
  }

  let icon: CommunicationIcon | null = null;
  if (b.icon != null && b.icon !== '') {
    if (!isCommunicationIcon(b.icon)) return { error: 'icon is not a supported communication icon' };
    icon = b.icon;
  }

  if (!(REMINDER_DUE_MODES as readonly unknown[]).includes(b.due_mode)) {
    return { error: `due_mode must be one of: ${REMINDER_DUE_MODES.join(', ')}` };
  }
  const due_mode = b.due_mode as ReminderDueMode;
  // A date beside `none` means nothing, so it is dropped rather than stored.
  const due_date = due_mode === 'none' ? null : parseDashboardDate(b.due_date);
  if (due_mode !== 'none' && !due_date) return { error: 'due_date must be a valid YYYY-MM-DD date' };

  const recipients = normalizeReminderRecipients(b.recipients);
  if (!recipients) return { error: 'recipients must name at least one valid recipient' };

  return { value: { summary, description, icon, due_mode, due_date, recipients } };
}

type DueRule = { due_mode: ReminderDueMode; due_date: string | null };

/** The red warning: the date (gym-local) has been reached. `none` never warns. */
export function isReminderDue(r: DueRule, today: string): boolean {
  return r.due_mode !== 'none' && r.due_date !== null && r.due_date <= today;
}

/** Whether Home shows a pending reminder on `today`: only `on` waits for its date. */
export function isReminderVisible(r: DueRule, today: string): boolean {
  return r.due_mode !== 'on' || isReminderDue(r, today);
}

/** The profiles whose role the person holds (`PROFILE_ROLE_MAP` is 1:1). */
export function profilesOfRoles(roles: RoleSet): string[] {
  const held = Array.isArray(roles) ? roles : [roles];
  return STAFF_PROFILES.filter((p) => held.includes(roleForProfile(p)!));
}
