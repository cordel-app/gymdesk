import { describe, it, expect } from 'vitest';
import {
  entrySlotOptions, entrySlotKey, toggleEntryMember, updateEntryBody, entryErrorKey,
  entryServiceOptions, entrySlotOptionsForService, initialEntryService, firstSlotKeyFor,
  groupEntriesByService, scheduleServiceRows, scheduleSummarySlots,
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
