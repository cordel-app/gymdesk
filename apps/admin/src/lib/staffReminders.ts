// #4746 — staff reminders' pure UI rules: the form's state, the body it sends and
// how a recipient and a due rule read. The API judges every one of them again
// (`api/src/domain/staffReminders.ts`) and decides who sees what, and when.
import type { CommunicationIconId } from '@/components/communicationIcons';
import type { StaffOption } from './staffMultiSelect';

// Mirror REMINDER_SUMMARY_MAX / REMINDER_DESCRIPTION_MAX of the API.
export const REMINDER_SUMMARY_MAX = 120;
export const REMINDER_DESCRIPTION_MAX = 2000;

export const REMINDER_DUE_MODES = ['before', 'on', 'none'] as const;
export type ReminderDueMode = (typeof REMINDER_DUE_MODES)[number];

export type ReminderRecipient =
  | { kind: 'self' }
  | { kind: 'all' }
  | { kind: 'profile'; profile: string }
  | { kind: 'staff'; staff_id: number; name?: string | null };

export interface StaffReminder {
  id: number;
  summary: string;
  description: string | null;
  icon: CommunicationIconId | null;
  due_mode: ReminderDueMode;
  due_date: string | null;
  status: string;
  created_at: string;
  created_by: string | null;
  modified_at: string | null;
  modified_by: string | null;
  recipients: ReminderRecipient[];
  /** The date has been reached in the gym's zone: the red warning. */
  is_due: boolean;
  is_mine: boolean;
  can_edit: boolean;
}

export interface ReminderOptions {
  profiles: string[];
  staff: StaffOption[];
}

export interface ReminderForm {
  summary: string;
  description: string;
  icon: CommunicationIconId | null;
  due_mode: ReminderDueMode;
  due_date: string;
  self: boolean;
  all: boolean;
  profiles: string[];
  staff: number[];
}

export function reminderFormOf(reminder: StaffReminder | null): ReminderForm {
  const recipients: ReminderRecipient[] = reminder?.recipients ?? [{ kind: 'self' }];
  return {
    summary: reminder?.summary ?? '',
    description: reminder?.description ?? '',
    icon: reminder?.icon ?? null,
    due_mode: reminder?.due_mode ?? 'none',
    due_date: reminder?.due_date ?? '',
    self: recipients.some((r) => r.kind === 'self'),
    all: recipients.some((r) => r.kind === 'all'),
    profiles: recipients.flatMap((r) => (r.kind === 'profile' ? [r.profile] : [])),
    staff: recipients.flatMap((r) => (r.kind === 'staff' ? [r.staff_id] : [])),
  };
}

/** The staff the form lists: those on offer, plus anyone the reminder already names who no longer is. */
export function reminderStaffOptions(options: ReminderOptions, reminder: StaffReminder | null): ReminderOptions['staff'] {
  const offered = new Set(options.staff.map((s) => s.id));
  const kept = (reminder?.recipients ?? []).flatMap((r) => (
    r.kind === 'staff' && !offered.has(r.staff_id) ? [{ id: r.staff_id, name: r.name ?? `#${r.staff_id}` }] : []
  ));
  return [...options.staff, ...kept];
}

/** The `reminders` key of what stops the form from being saved, or null. */
export function reminderFormError(form: ReminderForm): 'error_recipients' | 'error_date' | 'error_summary' | null {
  if (!form.self && !form.all && form.profiles.length === 0 && form.staff.length === 0) return 'error_recipients';
  if (form.due_mode !== 'none' && !form.due_date) return 'error_date';
  if (!form.summary.trim()) return 'error_summary';
  return null;
}

/** The request body. *All staff* already reaches every profile and person, so it is sent instead of them. */
export function reminderBody(form: ReminderForm) {
  const recipients: ReminderRecipient[] = [
    ...(form.self ? [{ kind: 'self' as const }] : []),
    ...(form.all
      ? [{ kind: 'all' as const }]
      : [
        ...form.profiles.map((profile) => ({ kind: 'profile' as const, profile })),
        ...form.staff.map((staff_id) => ({ kind: 'staff' as const, staff_id })),
      ]),
  ];
  return {
    summary: form.summary.trim(),
    description: form.description.trim() || null,
    icon: form.icon,
    due_mode: form.due_mode,
    due_date: form.due_mode === 'none' ? null : form.due_date,
    recipients,
  };
}

/** Who a reminder is for, as one line. `self` is the viewer only on their own reminder. */
export function reminderRecipientsText(
  reminder: Pick<StaffReminder, 'recipients' | 'is_mine' | 'created_by'>,
  t: (key: 'recipient_self' | 'recipient_creator' | 'recipient_all') => string,
  profileLabel: (profile: string) => string,
): string {
  return reminder.recipients.map((r) => {
    switch (r.kind) {
      case 'self': return reminder.is_mine ? t('recipient_self') : (reminder.created_by ?? t('recipient_creator'));
      case 'all': return t('recipient_all');
      case 'profile': return profileLabel(r.profile);
      case 'staff': return r.name ?? `#${r.staff_id}`;
    }
  }).join(', ') || '—';
}
