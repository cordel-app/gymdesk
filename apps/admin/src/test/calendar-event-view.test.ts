import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  customEventView, eventCapabilities, eventDetailRows, eventSpan, eventTimeLines, inGymWallTime, sessionEventView, wallAsUtc,
  type CalendarEventView, type EventTimeFormat,
} from '../app/[locale]/calendar/calendarEventView';
import { DEFAULT_GYM_FORMAT, formatGymDate, formatGymTime } from '@/lib/gymFormat';
import type { CalendarEventForm } from '../app/[locale]/calendar/CalendarEventModal';

// #1891 stage 3 — one representation behind both calendar detail panels.
const fmt: EventTimeFormat = {
  date: (v) => `D(${v.slice(0, 10)})`,
  time: (v) => `T(${v.slice(11, 16)})`,
  allDay: 'All day',
};

const form = (over: Partial<CalendarEventForm> = {}): CalendarEventForm => ({
  title: 'Open day', activity_type_id: '', space_id: '', location_type: 'physical', center_id: '', trainer_membership_id: '',
  professional_service_id: '', event_type: 'public', capacity: '', eligible_professional_service_ids: [], color: '', starts_at: '2026-10-24T10:00', ends_at: '2026-10-24T11:30',
  all_day: false, description: '', status: 'scheduled', intensity_level: '', waitlist_mode: 'disabled', ...over,
});

const lookups = {
  activityTypes: [{ id: 3, name: 'Yoga' }],
  spaces: [{ id: 4, name: 'Room A' }],
  centers: [{ id: 5, name: 'Downtown' }],
  trainers: [{ gym_membership_id: 6, name: 'Ana' }],
  professionalServices: [{ id: 7, name: 'Physio' }],
};

describe('custom event view', () => {
  it('lists the Professional Services of a Professional Services Based event and hides capacity (#2559)', () => {
    const v = customEventView(form({ event_type: 'professional_services', eligible_professional_service_ids: ['7'], capacity: '9' }), lookups);
    expect(v).toMatchObject({ professionalService: 'Physio', capacity: null });
  });

  it('shows the capacity of a Public event (#2559)', () => {
    expect(customEventView(form({ capacity: '12' }), lookups).capacity).toEqual({ enrolled: 0, total: 12 });
  });

  it("reads a stored event's enrolment against its effective capacity, none when unlimited (#4576)", () => {
    expect(customEventView(form({ capacity: '12' }), lookups, { enrolled: 3, capacity: 8 }).capacity).toEqual({ enrolled: 3, total: 8 });
    expect(customEventView(form({ capacity: '' }), lookups, { enrolled: 2, capacity: null }).capacity).toBeNull();
  });

  it('resolves the stored ids through the page lookups, including the Professional Service', () => {
    const v = customEventView(form({
      activity_type_id: '3', space_id: '4', center_id: '5', trainer_membership_id: '6', professional_service_id: '7',
    }), lookups);
    expect(v).toMatchObject({
      kind: 'custom', activity: 'Yoga', space: 'Room A', center: 'Downtown', trainer: 'Ana',
      professionalService: 'Physio', capacity: null,
    });
    expect(eventDetailRows(v).map((r) => [r.key, r.value])).toEqual([
      ['activity', 'Yoga'], ['professional_service', 'Physio'], ['trainer', 'Ana'], ['space', 'Room A'], ['center', 'Downtown'],
    ]);
  });

  it('keeps unset rows as null (rendered as —) and omits the center when there is none', () => {
    const rows = eventDetailRows(customEventView(form(), lookups));
    expect(rows.map((r) => r.key)).toEqual(['activity', 'professional_service', 'trainer', 'space']);
    expect(rows.every((r) => r.value === null)).toBe(true);
  });
});

const sessionRow = {
  class_type_name: 'Spinning', starts_at: '2026-10-24T09:00:00.000Z', ends_at: '2026-10-24T10:00:00.000Z',
  professional_service_name: null, trainer_name: 'Ana', effective_trainer_name: null, space_name: 'Room B',
  effective_capacity: 12, status: 'scheduled', execution_status: 'scheduled',
};

describe('session event view', () => {
  const v = sessionEventView({
    class_type_name: 'Spinning', starts_at: '2026-10-24T09:00:00.000Z', ends_at: '2026-10-24T10:00:00.000Z',
    professional_service_name: 'PT', trainer_name: 'Ana', effective_trainer_name: 'Bea', space_name: 'Room B',
    effective_capacity: 12, status: 'scheduled', execution_status: 'not_used',
  }, 5);

  it('reports capacity, the covering trainer and the derived execution status', () => {
    expect(v.capacity).toEqual({ enrolled: 5, total: 12 });
    expect(v.status).toBe('not_used');
    expect(eventDetailRows(v).map((r) => r.key)).toContain('covering_trainer');
    expect(eventDetailRows(v).map((r) => r.key)).not.toContain('activity');
  });

  it('hides the covering trainer when it is the scheduled one', () => {
    expect(eventDetailRows({ ...v, coveringTrainer: 'Ana' }).map((r) => r.key)).not.toContain('covering_trainer');
  });
});

describe('capabilities', () => {
  it('a standalone event takes members like a session; only change time is session-only (#4576)', () => {
    expect(eventCapabilities('session')).toEqual({
      enrollment: true, waitingList: true, attendance: true, changeTime: true, capacity: true,
    });
    expect(eventCapabilities('custom')).toEqual({
      enrollment: true, waitingList: true, attendance: true, changeTime: false, capacity: true,
    });
  });
});

describe('time lines', () => {
  it('timed single-day', () => {
    const v = customEventView(form(), lookups);
    expect(eventSpan(v)).toBe('timed');
    expect(eventTimeLines(v, fmt)).toEqual(['D(2026-10-24)', 'T(10:00) – T(11:30)']);
  });

  it('all-day single-day', () => {
    const v = customEventView(form({ all_day: true, starts_at: '2026-10-24', ends_at: '2026-10-24' }), lookups);
    expect(eventSpan(v)).toBe('all_day');
    expect(eventTimeLines(v, fmt)).toEqual(['D(2026-10-24)', 'All day']);
  });

  it('all-day multi-day', () => {
    const v = customEventView(form({ all_day: true, starts_at: '2026-10-24', ends_at: '2026-10-26' }), lookups);
    expect(eventSpan(v)).toBe('multi_day');
    expect(eventTimeLines(v, fmt)).toEqual(['D(2026-10-24) – D(2026-10-26)', 'All day']);
  });

  it('timed multi-day shows both ends', () => {
    const v = customEventView(form({ starts_at: '2026-10-24T22:00', ends_at: '2026-10-25T02:00' }), lookups);
    expect(eventSpan(v)).toBe('multi_day');
    expect(eventTimeLines(v, fmt)).toEqual(['D(2026-10-24) T(22:00)', 'D(2026-10-25) T(02:00)']);
  });
});

describe('#4819: the header shows the gym\'s time whatever the browser\'s zone', () => {
  const browserZone = process.env.TZ;
  beforeAll(() => { process.env.TZ = 'America/New_York'; });
  afterAll(() => { if (browserZone === undefined) delete process.env.TZ; else process.env.TZ = browserZone; });
  const s = { ...DEFAULT_GYM_FORMAT, time_zone: 'UTC' };
  const lines = (v: CalendarEventView) => eventTimeLines(inGymWallTime(v, 'Europe/Madrid'), {
    date: (x) => formatGymDate(wallAsUtc(x), s), time: (x) => formatGymTime(wallAsUtc(x), s), allDay: 'All day',
  });

  it('a custom event\'s own wall time', () => {
    expect(lines(customEventView(form({ starts_at: '2027-02-11T18:00', ends_at: '2027-02-11T19:00' }), lookups))).toEqual(['11/02/2027', '18:00 – 19:00']);
    expect(lines(customEventView(form({ all_day: true, starts_at: '2027-02-11', ends_at: '2027-02-11' }), lookups))).toEqual(['11/02/2027', 'All day']);
  });

  it('a session\'s instants, on one day even when the browser\'s midnight falls inside it', () => {
    const v = { ...customEventView(form(), lookups), kind: 'session' as const, startsAt: '2027-02-11T04:30:00.000Z', endsAt: '2027-02-11T05:30:00.000Z' };
    expect(lines(v)).toEqual(['11/02/2027', '05:30 – 06:30']);
  });
});

describe('both panels render the shared layout', () => {
  const DIR = join(__dirname, '..', 'app', '[locale]', 'calendar');
  const read = (f: string) => readFileSync(join(DIR, f), 'utf8');

  it('the session panel and the custom panel use the shared header and info card', () => {
    for (const f of ['ClassSessionDetailPanel.tsx', 'EventDetailsPanel.tsx']) {
      const src = read(f);
      expect(src).toContain('CalendarEventHeader');
      expect(src).toContain('CalendarEventInfoCard');
    }
  });

  it('the session panel keeps no private DetailRow', () => {
    expect(read('ClassSessionDetailPanel.tsx')).not.toMatch(/^function DetailRow/m);
  });

  // #4576: a standalone event takes members through the Activity panel's own
  // participants section; neither panel keeps a private copy of it.
  it('both panels render the one participants section and keep no enrolment code of their own', () => {
    for (const f of ['ClassSessionDetailPanel.tsx', 'EventDetailsPanel.tsx']) {
      const src = read(f);
      expect(src).toContain('<EventParticipantsSection');
      expect(src).not.toMatch(/Enrolled members|'waitlisted'|waitlist_position|MemberSearchInput|ServiceParticipantsEditor/i);
    }
  });
});

describe('#3742 — an Online event', () => {
  it('names its location instead of a Space, and a physical one keeps the Space row', () => {
    const online = customEventView(form({ location_type: 'online', space_id: '' }), lookups as any);
    expect(online.online).toBe(true);
    const keys = eventDetailRows(online).map((r) => r.key);
    expect(keys).toContain('location');
    expect(keys).not.toContain('space');

    const physical = customEventView(form({ space_id: '4' }), lookups as any);
    expect(eventDetailRows(physical)).toContainEqual({ key: 'space', value: 'Room A' });
    expect(eventDetailRows(physical).map((r) => r.key)).not.toContain('location');
  });
});

// #4627 — the Space's maximum beside its name, and the capacity line by event type.
describe('#4627 — Space maximum capacity and the event capacity line', () => {
  const withCaps = { ...lookups, spaces: [{ id: 4, name: 'Main Space', capacity: 10 }, { id: 8, name: 'Open Air', capacity: null }] };

  it('names a Space with its configured maximum, and only its name when it has none', () => {
    expect(eventDetailRows(customEventView(form({ space_id: '4' }), withCaps)))
      .toContainEqual({ key: 'space', value: 'Main Space', capacity: 10 });
    expect(eventDetailRows(customEventView(form({ space_id: '8' }), withCaps)))
      .toContainEqual({ key: 'space', value: 'Open Air' });
  });

  it('hides the capacity line of an event linked to Professional Services, even with enrolment', () => {
    const v = customEventView(form({ event_type: 'professional_services', space_id: '4' }), withCaps, { enrolled: 1, capacity: '4' });
    expect(v.capacity).toBeNull();
    const s = sessionEventView({ ...sessionRow, access_mode: 'professional_services' }, 2);
    expect(s.capacity).toBeNull();
  });

  it('labels a Public event Event Capacity and leaves a Private one as Capacity', () => {
    expect(customEventView(form({ event_type: 'public', capacity: '5' }), withCaps).capacityLabel).toBe('event_capacity');
    expect(customEventView(form({ event_type: 'private', capacity: '5' }), withCaps).capacityLabel).toBe('capacity');
    expect(sessionEventView({ ...sessionRow, access_mode: 'public' }, 2).capacityLabel).toBe('event_capacity');
    expect(sessionEventView({ ...sessionRow, access_mode: 'private' }, 2).capacityLabel).toBe('capacity');
  });

  it('shows the lower of the event capacity and the Space maximum, the event capacity when the Space has none', () => {
    expect(customEventView(form({ capacity: '12', space_id: '4' }), withCaps).capacity).toEqual({ enrolled: 0, total: 10 });
    expect(customEventView(form({ capacity: '6', space_id: '4' }), withCaps).capacity).toEqual({ enrolled: 0, total: 6 });
    expect(customEventView(form({ capacity: '12', space_id: '8' }), withCaps).capacity).toEqual({ enrolled: 0, total: 12 });
    // A stored event reads the API's effective capacity, which already applies the Space.
    expect(customEventView(form({ capacity: '12', space_id: '4' }), withCaps, { enrolled: 3, capacity: 10 }).capacity)
      .toEqual({ enrolled: 3, total: 10 });
  });

  it("reads an Activity occurrence's Space maximum from the API, none when held Online", () => {
    expect(eventDetailRows(sessionEventView({ ...sessionRow, space_capacity: 10 }, 0)))
      .toContainEqual({ key: 'space', value: 'Room B', capacity: 10 });
    expect(eventDetailRows(sessionEventView({ ...sessionRow, space_capacity: null }, 0)))
      .toContainEqual({ key: 'space', value: 'Room B' });
    expect(sessionEventView({ ...sessionRow, space_capacity: 10, location_type: 'online' }, 0).spaceCapacity).toBeNull();
  });
});
