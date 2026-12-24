// #4746 — the reminder form's pure rules, Home's quick actions and the copy in every locale.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { reminderBody, reminderFormError, reminderFormOf, reminderRecipientsText, reminderStaffOptions, type StaffReminder } from '@/lib/staffReminders';

const reminder: StaffReminder = {
  id: 1, summary: 'Call', description: null, icon: 'bell', due_mode: 'on', due_date: '2026-05-10', status: 'pending',
  created_at: '2026-05-01T10:00:00Z', created_by: 'Dani', modified_at: null, modified_by: null, is_due: false, is_mine: false, can_edit: true,
  recipients: [{ kind: 'self' }, { kind: 'profile', profile: 'Front Desk' }, { kind: 'staff', staff_id: 7, name: 'Toni' }],
};

describe('reminder form', () => {
  it('starts addressed to its creator, and needs a recipient, a date and a summary', () => {
    const form = reminderFormOf(null);
    expect(form.self).toBe(true);
    expect(reminderFormError(form)).toBe('error_summary');
    expect(reminderFormError({ ...form, summary: 'x', due_mode: 'before' })).toBe('error_date');
    expect(reminderFormError({ ...form, summary: 'x', self: false })).toBe('error_recipients');
    expect(reminderFormError({ ...form, summary: 'x' })).toBeNull();
  });
  it('an unchanged edit sends back what the reminder holds', () => {
    expect(reminderBody(reminderFormOf(reminder))).toEqual({
      summary: 'Call', description: null, icon: 'bell', due_mode: 'on', due_date: '2026-05-10',
      recipients: [{ kind: 'self' }, { kind: 'profile', profile: 'Front Desk' }, { kind: 'staff', staff_id: 7 }],
    });
  });
  it('all staff replaces profiles and people, and no end date sends no date', () => {
    const body = reminderBody({ ...reminderFormOf(reminder), all: true, due_mode: 'none' });
    expect(body.recipients).toEqual([{ kind: 'self' }, { kind: 'all' }]);
    expect(body.due_date).toBeNull();
  });
  it('keeps listing a recipient who is no longer on offer', () => {
    expect(reminderStaffOptions({ profiles: [], staff: [{ id: 2, name: 'Ana' }] }, reminder)).toEqual([{ id: 2, name: 'Ana' }, { id: 7, name: 'Toni' }]);
  });
  it('names the creator to everyone but the creator', () => {
    const text = (r: StaffReminder) => reminderRecipientsText(r, (k) => k, (p) => `[${p}]`);
    expect(text(reminder)).toBe('Dani, [Front Desk], Toni');
    expect(text({ ...reminder, is_mine: true })).toBe('recipient_self, [Front Desk], Toni');
  });
});

describe('copy and quick actions', () => {
  const locales = ['en', 'es', 'ca'].map((l) => JSON.parse(readFileSync(join(__dirname, '..', '..', 'locales', 'base', `${l}.json`), 'utf-8')));
  it('every locale has the same reminder keys, and New Class is gone from Quick Actions', () => {
    for (const l of locales) {
      expect(Object.keys(l.reminders).sort()).toEqual(Object.keys(locales[0].reminders).sort());
      expect(l.home.quick_new_reminder).toBeTruthy();
      expect(l.home.quick_view_reminders).toBeTruthy();
      expect(l.home).not.toHaveProperty('quick_new_class');
    }
  });
});
