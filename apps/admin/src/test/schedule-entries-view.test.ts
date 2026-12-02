import { describe, it, expect } from 'vitest';
import {
  entrySlotOptions, entrySlotKey, toggleEntryMember, updateEntryBody, entryErrorKey,
  entryServiceOptions, entrySlotOptionsForService, initialEntryService, firstSlotKeyFor,
  groupEntriesByService, scheduleServiceRows, scheduleSummarySlots,
  weeklyAvailabilityColumns, slotAvailabilityPercent, availabilityTone, availabilityBadgeStatus,
  scheduleRuleConfirmation, toggleRuleSlot, createEntriesBody,
  isRuleSlotShown, ruleAvailabilityColumns, initialRuleMembers, weeklyTableRows,
} from '../app/[locale]/members/scheduleEntriesView';

const slot = (weekday: number, start: string, extra: Record<string, unknown> = {}) => ({
  weekday, start_time: start, end_time: '23:00', activity_type_id: 1, professional_service_id: 2,
  center_id: null, professional_service_name: 'PT', activity_type_name: 'Act', center_name: null, ...extra,
});

describe('schedule entries view', () => {
  it('lists every offered slot once, by weekday then time, keeping the current one', () => {
    const days = [{ slots: [slot(3, '12:00'), slot(1, '10:00')] }, { slots: [slot(1, '10:00')] }];
    const gone = slot(5, '09:00');
    const options = entrySlotOptions(days, gone);
    expect(options.map(entrySlotKey)).toEqual([slot(1, '10:00'), slot(3, '12:00'), gone].map(entrySlotKey));
  });

  it('toggles members and sends only the identity fields', () => {
    expect(toggleEntryMember([1, 2], 2)).toEqual([1]);
    expect(toggleEntryMember([1], 3)).toEqual([1, 3]);
    const body = updateEntryBody(slot(1, '10:00'), slot(3, '12:00'), [1]);
    expect(Object.keys(body.slot).sort()).toEqual(
      ['activity_type_id', 'center_id', 'end_time', 'professional_service_id', 'start_time', 'weekday'],
    );
  });

  it('words the API refusals it knows', () => {
    expect(entryErrorKey('participants_below_minimum')).toBe('pt_entries_error_minimum');
    expect(entryErrorKey('other')).toBeNull();
  });

  // #3090 stage 7: Add opens the flow first; slots are judged once a service is chosen.
  it('offers the member\'s services before any slot, each once, by name', () => {
    const days = [{ slots: [slot(1, '10:00', { professional_service_id: 3, professional_service_name: 'Yoga' })] }];
    const options = entryServiceOptions(
      [{ professional_service_id: 2, name: 'PT' }, { professional_service_id: 5, name: 'Duo' }], days,
    );
    expect(options.map((o) => o.name)).toEqual(['Duo', 'PT', 'Yoga']);
    // No slot anywhere still offers the services, so the flow opens.
    expect(entryServiceOptions([{ professional_service_id: 2, name: 'PT' }], [{ slots: [] }]))
      .toEqual([{ professional_service_id: 2, name: 'PT' }]);
  });

  it('starts on the only service, else on none', () => {
    expect(initialEntryService([{ professional_service_id: 2, name: 'PT' }])).toBe(2);
    expect(initialEntryService([])).toBeNull();
    expect(initialEntryService([{ professional_service_id: 2, name: 'PT' }, { professional_service_id: 3, name: 'Y' }]))
      .toBeNull();
  });

  it('lists only the chosen service\'s slots, none before a service is chosen', () => {
    const yoga = slot(2, '18:00', { professional_service_id: 3, professional_service_name: 'Yoga' });
    const days = [{ slots: [slot(1, '10:00'), yoga] }];
    expect(entrySlotOptionsForService(days, null)).toEqual([]);
    expect(entrySlotOptionsForService(days, 3)).toEqual([yoga]);
    expect(entrySlotOptionsForService(days, 9)).toEqual([]);
    expect(firstSlotKeyFor(days, 9)).toBe('');
    expect(firstSlotKeyFor(days, 3)).toBe(entrySlotKey(yoga));
    // The edited entry keeps its own slot only under its own service.
    const gone = slot(5, '09:00');
    expect(entrySlotOptionsForService(days, 2, gone).map(entrySlotKey)).toContain(entrySlotKey(gone));
    expect(entrySlotOptionsForService(days, 3, gone).map(entrySlotKey)).not.toContain(entrySlotKey(gone));
  });

  it('groups entries beneath their Professional Service', () => {
    const entry = (svc: number, name: string, start: string) => ({
      ...slot(1, start, { professional_service_id: svc, professional_service_name: name }), members: [],
    });
    const groups = groupEntriesByService([entry(3, 'Yoga', '09:00'), entry(2, 'PT', '10:00'), entry(3, 'Yoga', '11:00')]);
    expect(groups.map((g) => [g.name, g.entries.map((e) => e.start_time)])).toEqual([
      ['PT', ['10:00']], ['Yoga', ['09:00', '11:00']],
    ]);
  });

  // #3090 stage 8: the Schedule section's one row per Professional Service.
  it('lists every service the Balance lists, Active with entries and None without', () => {
    const e = (weekday: number, start: string, ps: number, name: string) => ({
      ...slot(weekday, start, { professional_service_id: ps, professional_service_name: name }), members: [],
    });
    const rows = scheduleServiceRows(
      [
        { professional_service_id: 7, name: 'Zumba', image_thumbnail_url: 'z.webp' },
        { professional_service_id: 2, name: 'PT' },
      ],
      [e(1, '10:00', 2, 'PT'), e(3, '09:00', 9, 'Massage')],
    );
    expect(rows.map((r) => [r.professional_service_id, r.status, r.entries.length])).toEqual([
      [7, 'none', 0], [2, 'active', 1], [9, 'active', 1],
    ]);
    expect(rows[0].image_thumbnail_url).toBe('z.webp');
    expect(rows[2].image_thumbnail_url).toBeNull();
  });

  it('summarises a schedule Monday first by time, naming at most three slots', () => {
    const e = (weekday: number, start: string) => ({ ...slot(weekday, start), members: [] });
    const { slots, more } = scheduleSummarySlots([e(5, '08:00'), e(1, '18:00'), e(1, '09:00'), e(3, '07:00'), e(7, '10:00')]);
    expect(slots.map((s) => `${s.weekday} ${s.start_time}`)).toEqual(['1 09:00', '1 18:00', '3 07:00']);
    expect(more).toBe(2);
    expect(scheduleSummarySlots([])).toEqual({ slots: [], more: 0 });
  });
});

describe('#3090 stage 9: + Add Schedule Rule weekly table', () => {
  const s = (weekday: number, start: string, sid: number, percent: number) => ({
    weekday, start_time: start, end_time: `${String(Number(start.slice(0, 2)) + 1).padStart(2, '0')}:00`,
    activity_type_id: 1, professional_service_id: sid, center_id: null,
    professional_service_name: `S${sid}`, activity_type_name: 'PT', center_name: null,
    availability_percent: percent,
  });

  it('lays one service out Monday to Sunday, by time, every weekday a column', () => {
    const days = [
      { weekday: 1, slots: [s(1, '12:00', 7, 100), s(1, '09:00', 7, 88), s(1, '10:00', 8, 100)] },
      { weekday: 4, slots: [s(4, '18:00', 7, 55)] },
    ];
    const cols = weeklyAvailabilityColumns(days, 7);
    expect(cols.map((c) => c.weekday)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(cols[0].slots.map((x) => x.start_time)).toEqual(['09:00', '12:00']);
    expect(cols[3].slots).toHaveLength(1);
    expect(cols[1].slots).toEqual([]);
  });

  it('shows the API percentage and colours it 80+ green, 60–79 yellow, below 60 gray', () => {
    expect(slotAvailabilityPercent(s(1, '09:00', 7, 88))).toBe(88);
    expect(availabilityTone(100)).toBe('high');
    expect(availabilityTone(80)).toBe('high');
    expect(availabilityTone(79)).toBe('medium');
    expect(availabilityTone(60)).toBe('medium');
    expect(availabilityTone(59)).toBe('low');
    expect(availabilityBadgeStatus('high')).toBe('active');
    expect(availabilityBadgeStatus('medium')).toBe('pending');
    expect(availabilityBadgeStatus('low')).toBe('inactive');
  });

  it('confirms the selection by weekday and counts the classes per week', () => {
    const picked = [s(4, '18:00', 7, 55), s(1, '12:00', 7, 100), s(1, '09:00', 7, 88)];
    expect(scheduleRuleConfirmation(picked)).toEqual({
      days: [{ weekday: 1, times: ['09:00–10:00', '12:00–13:00'] }, { weekday: 4, times: ['18:00–19:00'] }],
      perWeek: 3,
    });
  });

  it('toggles a slot by identity and posts every ticked slot in one body', () => {
    const a = s(1, '09:00', 7, 88);
    const keys = toggleRuleSlot([], a);
    expect(keys).toEqual([entrySlotKey(a)]);
    expect(toggleRuleSlot(keys, a)).toEqual([]);
    expect(createEntriesBody([a], [5])).toEqual({
      slots: [{ weekday: 1, start_time: '09:00', end_time: '10:00', activity_type_id: 1, professional_service_id: 7, center_id: null }],
      member_ids: [5],
    });
  });
});

describe('#3090 stage 10: + Add Schedule Rule shows only slots above 50 %', () => {
  const s = (weekday: number, start: string, extra: Record<string, unknown>) => ({
    weekday, start_time: start, end_time: '23:00', activity_type_id: 1, professional_service_id: 7,
    center_id: null, professional_service_name: 'PT', activity_type_name: 'Act', center_name: null, ...extra,
  });

  it('hides a slot at exactly 50 % and below, shows one above', () => {
    expect(isRuleSlotShown(s(1, '09:00', { availability_percent: 51 }))).toBe(true);
    expect(isRuleSlotShown(s(1, '09:00', { availability_percent: 50 }))).toBe(false);
    expect(isRuleSlotShown(s(1, '09:00', { availability_percent: 10 }))).toBe(false);
  });

  it('judges on the counts, so a rounded-down 50 that is really above 50 % is shown', () => {
    expect(isRuleSlotShown(s(1, '09:00', { availability_percent: 50, available_count: 101, occurrence_count: 200 }))).toBe(true);
    expect(isRuleSlotShown(s(1, '09:00', { availability_percent: 50, available_count: 4, occurrence_count: 8 }))).toBe(false);
    expect(isRuleSlotShown(s(1, '09:00', { availability_percent: 0, available_count: 0, occurrence_count: 0 }))).toBe(false);
  });

  it('filters the table and says whether the service offered any slot at all', () => {
    const days = [{ weekday: 1, slots: [s(1, '09:00', { availability_percent: 100 }), s(1, '10:00', { availability_percent: 50 })] }];
    const shown = ruleAvailabilityColumns(days, 7);
    expect(shown.offered).toBe(true);
    expect(shown.columns[0].slots.map((x) => x.start_time)).toEqual(['09:00']);
    const none = ruleAvailabilityColumns([{ weekday: 1, slots: [s(1, '10:00', { availability_percent: 40 })] }], 7);
    expect(none.offered).toBe(true);
    expect(none.columns.every((c) => c.slots.length === 0)).toBe(true);
    expect(ruleAvailabilityColumns([], 7).offered).toBe(false);
  });
});

describe('#3090 stage 11: rule defaults and table rows', () => {
  const people = [{ member_id: 5 }, { member_id: 3 }, { member_id: 9 }];

  it('starts a rule with the API default members, in the family order, kept to the family', () => {
    const services = [{ professional_service_id: 7, default_member_ids: [3, 5, 42] }];
    expect(initialRuleMembers(services, 7, people, 9)).toEqual([5, 3]);
  });

  it('falls back to the card member when the service has no default', () => {
    expect(initialRuleMembers([{ professional_service_id: 7, default_member_ids: [] }], 7, people, 9)).toEqual([9]);
    expect(initialRuleMembers([], 7, people, 9)).toEqual([9]);
    expect(initialRuleMembers([{ professional_service_id: 7, default_member_ids: [42] }], 7, people, 9)).toEqual([9]);
  });

  it('lays the weekday columns out as rows, padding shorter weekdays', () => {
    const cols = weeklyAvailabilityColumns([
      { weekday: 1, slots: [slot(1, '09:00'), slot(1, '10:00')] },
      { weekday: 3, slots: [slot(3, '18:00')] },
    ], 2);
    const rows = weeklyTableRows(cols);
    expect(rows).toHaveLength(2);
    expect(rows[0].map((c) => c?.start_time ?? null)).toEqual(['09:00', null, '18:00', null, null, null, null]);
    expect(rows[1].map((c) => c?.start_time ?? null)).toEqual(['10:00', null, null, null, null, null, null]);
    expect(weeklyTableRows(weeklyAvailabilityColumns([], 2))).toEqual([]);
  });
});
