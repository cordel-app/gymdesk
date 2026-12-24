import { describe, expect, it } from 'vitest';
import { isReminderDue, isReminderVisible, normalizeReminderRecipients, parseReminderInput } from '../domain/staffReminders';

// #4746: the three due-date modes around the boundary date, and what a request may say.
describe('due-date rules', () => {
  const DATE = '2026-05-10';
  it.each([
    // mode, today, visible, due
    ['before', '2026-05-09', true, false],
    ['before', DATE, true, true],
    ['before', '2027-01-01', true, true],
    ['on', '2026-05-09', false, false],
    ['on', DATE, true, true],
    ['on', '2027-01-01', true, true],
  ] as const)('%s on %s: visible %s, warning %s', (due_mode, today, visible, due) => {
    const rule = { due_mode, due_date: DATE };
    expect(isReminderVisible(rule, today)).toBe(visible);
    expect(isReminderDue(rule, today)).toBe(due);
  });
  it('no end date is always shown and never warns', () => {
    const rule = { due_mode: 'none' as const, due_date: null };
    expect(isReminderVisible(rule, '2030-01-01')).toBe(true);
    expect(isReminderDue(rule, '2030-01-01')).toBe(false);
  });
});

describe('recipients', () => {
  it('drop duplicates', () => {
    expect(normalizeReminderRecipients([
      { kind: 'staff', staff_id: 4 }, { kind: 'profile', profile: 'Front Desk' }, { kind: 'self' },
      { kind: 'staff', staff_id: 4 }, { kind: 'profile', profile: 'Front Desk' },
    ])).toEqual([{ kind: 'self' }, { kind: 'profile', profile: 'Front Desk' }, { kind: 'staff', staff_id: 4 }]);
  });
  it('all staff absorbs profiles and people but keeps the creator', () => {
    expect(normalizeReminderRecipients([
      { kind: 'all' }, { kind: 'staff', staff_id: 4 }, { kind: 'self' }, { kind: 'profile', profile: 'Accountant' },
    ])).toEqual([{ kind: 'self' }, { kind: 'all' }]);
  });
  it.each([[undefined], [[]], [[{ kind: 'member' }]], [[{ kind: 'profile', profile: 'Janitor' }]], [[{ kind: 'staff', staff_id: '4' }]], [[null]]])(
    'refuses %j', (input) => { expect(normalizeReminderRecipients(input)).toBeNull(); });
});

describe('parseReminderInput', () => {
  const body = { summary: ' Call ', description: ' ', icon: 'bell', due_mode: 'on', due_date: '2026-05-10', recipients: [{ kind: 'self' }] };
  it('trims, and drops the date of a reminder with no end date', () => {
    expect(parseReminderInput(body)).toEqual({ value: { ...body, summary: 'Call', description: null } });
    expect(parseReminderInput({ ...body, due_mode: 'none' })).toMatchObject({ value: { due_date: null } });
  });
  it.each([
    { summary: ' ' }, { summary: 'x'.repeat(121) }, { description: 'x'.repeat(2001) }, { icon: 'unicorn' },
    { due_mode: 'after' }, { due_date: null }, { due_date: '2026-02-31' }, { recipients: [] },
  ])('refuses %j', (patch) => { expect(parseReminderInput({ ...body, ...patch })).toHaveProperty('error'); });
});
