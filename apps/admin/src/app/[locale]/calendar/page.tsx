'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { useRouter, useSearchParams } from 'next/navigation';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import interactionPlugin from '@fullcalendar/interaction';
import { useApiClient } from '@/lib/apiClient';
import { calendarLocale } from '@/lib/calendarLocale';
import { useGym } from '@/context/GymContext';
import { useCenter } from '@/context/CenterContext';
import { useToast } from '@/components/Toast';
import { primaryBtnStyle } from '@/components/ui';
import { CalendarSectionTabs } from '@/components/CalendarSectionTabs';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { nextHalfHour } from '@/lib/homeDashboard';
import { centerFilterHides, linkedEventDay, loadLinkedCalendarEvent, parseCalendarDeepLink, type LinkedCalendarEvent } from '@/lib/calendarDeepLink';
import { EMPTY_FORM, type CalendarEventForm } from './CalendarEventModal';
import { localizedText, rowTextValues, toMultilingualTexts, toTranslationsPayload } from '@/lib/multilingualText';
import { allDayDate, gymInputValue, gymWallIso, toWallDate, wallInputValue, wallIso, wallToInstant, wallToLocalDate } from '@/lib/gymZoneTime';
import { toEventLocationType } from '../../../lib/eventLocation';
import { EventDetailsPanel, type EventImageInfo, type EventMeta, type EventParticipation } from './EventDetailsPanel';
import { ClassSessionDetailPanel } from './ClassSessionDetailPanel';
import { durationOf, fitSlotHeight, timeGridViewport, type GridDay } from '@/lib/calendarViewport';
import { weeklyToBusinessHours, closedWeekdays, closedDayClassNames, holidayBackgroundEvents, type WeeklyShiftDTO, type HolidayDTO } from '@/lib/operatingHoursDisplay';
import { CalendarThemeStyles } from '@/components/CalendarThemeStyles';
import { CalendarStatusBadge } from '@/components/CalendarStatusBadge';
import { calendarEventPaint } from '@/lib/calendarEventPaint';
import { calendarEventMeta, calendarEventMetaItems, joinMetaParts } from '@/lib/calendarEventMeta';
import { ActivityMetaIcon } from '@/components/ActivityMetaIcon';
import { calendarEventServiceNames } from '@/lib/calendarEventServices';
import { calendarEventBadgeStatus, calendarEventExecutionStatus, serviceOccupancyLabel } from '@/lib/calendarEventFullness';
import { CalendarCenterFilter } from './CalendarCenterFilter';
import { EventDayDetailsModal } from './EventDayDetailsModal';
import { eventDayDetails, type EventDayDetails } from './eventDayDetails';
import { locationFilterParams } from './calendarLocationFilter';
import { filterControlStyle } from '@/components/FilterBar';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymTime, type GymFormatSettings } from '@/lib/gymFormat';
import { FeatureRouteGuard } from '@/components/FeatureRouteGuard';

interface ActivityType {
  id: number; name: string; color: string | null;
  duration_minutes: number;
  max_capacity: number | null;
  default_space_id: number | null;
  default_trainer_membership_id: number | null;
}
// `status` and `center_id` are what `GET /spaces` returns beside the name, and
// #980's Edit mode needs both to offer the spaces an occurrence may actually
// move to (its own center's active ones).
interface Space { id: number; name: string; status?: string; center_id?: number | null; capacity?: number | null }
interface Center { id: number; name: string }
interface Trainer { gym_membership_id: number; name: string }
// #980 stage 3: the Professional Services the session panel's Eligible list picks from.
interface ProfessionalService { id: number; name: string; status: 'active' | 'inactive'; max_capacity?: number | null; min_participants?: number | null; display_name?: string | null }

type FilterMode = 'all' | 'space' | 'activity_type' | 'trainer';

// #3951 stage 2: the grid shows the gym's local time whatever the browser's zone. FullCalendar
// runs in its UTC mode and is fed wall dates (`lib/gymZoneTime.ts`), so a date it hands back
// already carries the gym's time in its UTC fields and is formatted as such.
function formatHM(wall: Date, s: GymFormatSettings): string {
  return formatGymTime(wall, { ...s, time_zone: 'UTC' });
}

// Statuses with a `calendar.status_*` translation (#559 stage 3). next-intl
// has no locale fallback, so an unknown status would render as its raw key
// path — anything outside this list falls back to the raw value instead.
const TRANSLATED_BADGE_STATUSES = ['draft', 'scheduled', 'not_used', 'completed', 'cancelled', 'full'];

function statusBadgeLabel(t: (key: any) => string, status: string): string {
  return TRANSLATED_BADGE_STATUSES.includes(status) ? t(`status_${status}`) : status.toUpperCase();
}

const MIN_PANEL_WIDTH = 280;
const MAX_PANEL_WIDTH = 800;
const DEFAULT_PANEL_WIDTH = 380;
const STORAGE_KEY = 'calendar-panel-width';

function readStoredWidth(): number {
  try {
    const v = sessionStorage.getItem(STORAGE_KEY);
    if (v) {
      const n = parseInt(v, 10);
      if (n >= MIN_PANEL_WIDTH && n <= MAX_PANEL_WIDTH) return n;
    }
  } catch {}
  return DEFAULT_PANEL_WIDTH;
}

/**
 * #3731: the Calendar tab renders only while `calendar.calendar` is on. A page
 * wrapper rather than a `calendar/layout.tsx`, which would also wrap Operating
 * Hours and tie that tab's flag to this one.
 */
export default function CalendarPage() {
  return (
    <FeatureRouteGuard featureKey="calendar.calendar">
      <CalendarPageContent />
    </FeatureRouteGuard>
  );
}

function CalendarPageContent() {
  const t = useTranslations('calendar');
  const router = useRouter();
  const locale = useLocale();
  const { apiFetch, uploadFetch } = useApiClient();
  const gymFormat = useGymFormatSettings();
  const gymZone = gymFormat.time_zone;
  const { activeGymId, loading: gymLoading } = useGym();
  // #930 — the Center filter lives in this page's filter bar now, over the same
  // center context the header dropdown used to drive. Reading it here is what
  // makes the selection narrow the calendar, which it never did before.
  const { activeCenterId, setActiveCenterId, loading: centersLoading } = useCenter();
  const { toast } = useToast();
  const calendarRef = useRef<InstanceType<typeof FullCalendar>>(null);
  const calendarHostRef = useRef<HTMLDivElement>(null);
  const dblClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastClickDateStrRef = useRef<string | null>(null);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const [panelWidth, setPanelWidth] = useState<number>(DEFAULT_PANEL_WIDTH);

  useEffect(() => {
    setPanelWidth(readStoredWidth());
  }, []);

  const [activityTypes, setActivityTypes] = useState<ActivityType[]>([]);
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [centers, setCenters] = useState<Center[]>([]);
  const [trainers, setTrainers] = useState<Trainer[]>([]);
  const [professionalServices, setProfessionalServices] = useState<ProfessionalService[]>([]);
  const [weeklyHours, setWeeklyHours] = useState<WeeklyShiftDTO[]>([]);
  const [holidays, setHolidays] = useState<HolidayDTO[]>([]);

  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  // #3893 — the location filter's Online choice; never a center id.
  const [onlineOnly, setOnlineOnly] = useState(false);
  const [filterId, setFilterId] = useState('');

  const [panelOpen, setPanelOpen] = useState(false);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingMeta, setEditingMeta] = useState<EventMeta | null>(null);
  const [editingImage, setEditingImage] = useState<EventImageInfo>({ image_url: null, effective_image_url: null, modified_at: null });
  const [initialForm, setInitialForm] = useState<CalendarEventForm>(EMPTY_FORM);
  // #4576: the stored event's participants section reads these, never an Activity's.
  const [editingParticipation, setEditingParticipation] = useState<EventParticipation | null>(null);

  // #4608: the Day view thumbnail's details popover.
  const [dayDetails, setDayDetails] = useState<EventDayDetails | null>(null);

  // Class session panel
  const [sessionPanelId, setSessionPanelId] = useState<number | null>(null);
  const [sessionStartInEdit, setSessionStartInEdit] = useState(false);

  // #613: impersonation-aware (isSuperadmin stays true while impersonating).
  const { canWrite } = useModuleAccess('CALENDAR');

  useEffect(() => {
    if (!gymLoading && !activeGymId) router.replace(`/${locale}`);
  }, [gymLoading, activeGymId]);

  useEffect(() => {
    if (!activeGymId || gymLoading) return;
    Promise.all([
      apiFetch<ActivityType[]>('/activity-types?status=active'),
      apiFetch<Space[]>('/spaces'),
      apiFetch<Trainer[]>('/trainers'),
      apiFetch<ProfessionalService[]>('/professional-services'),
    ]).then(([at, sp, tr, ps]) => {
      setActivityTypes(at);
      setSpaces(sp);
      setTrainers(tr);
      setProfessionalServices(ps);
    }).catch((err: any) => toast(err.message));

    // Centers is a feature-gated module (organization.centers) — some gyms
    // don't have it enabled, so this fetch is independent and non-fatal.
    apiFetch<Center[]>('/centers').then(setCenters).catch(() => {});
  }, [activeGymId, gymLoading]);

  // #418: Operating Hours & Holidays — fetched once for the grey-out background.
  // Reference-only for admins: staff can freely create events outside these
  // hours (no selectConstraint is applied), unlike the member calendar.
  useEffect(() => {
    if (!activeGymId || gymLoading) return;
    Promise.all([
      apiFetch<WeeklyShiftDTO[]>('/operating-hours/weekly'),
      apiFetch<HolidayDTO[]>('/operating-hours/holidays'),
    ]).then(([weekly, hol]) => {
      setWeeklyHours(weekly);
      setHolidays(hol);
    }).catch(() => { /* feature may be disabled/unconfigured — non-fatal */ });
  }, [activeGymId, gymLoading]);

  const businessHours = weeklyToBusinessHours(weeklyHours);
  const closedDays = closedWeekdays(weeklyHours);

  // #4608 stage 2: Day and Week open on the business hours of the displayed
  // day(s) ± 1 h, widened for any event outside them (`lib/calendarViewport.ts`).
  // The grid still runs 00:00–24:00, so staff scroll past the window freely;
  // a refetch that leaves the window unchanged does not scroll them back.
  const viewportKeyRef = useRef<string | null>(null);
  const applyViewport = useCallback(() => {
    const api = calendarRef.current?.getApi();
    const host = calendarHostRef.current;
    if (!api || !host) return;
    const view = api.view;
    if (view.type !== 'timeGridDay' && view.type !== 'timeGridWeek') {
      viewportKeyRef.current = null;
      host.style.removeProperty('--gd-calendar-slot-fit');
      return;
    }
    // The grid's wall time is UTC-encoded (#3951 stage 2), so days are UTC days.
    const days: GridDay[] = [];
    for (let t = view.activeStart.getTime(); t < view.activeEnd.getTime(); t += 86_400_000) {
      days.push({ weekday: new Date(t).getUTCDay(), start: t, end: t + 86_400_000 });
    }
    const spans = api.getEvents()
      .filter((ev) => !ev.allDay && ev.display !== 'background' && ev.start)
      .map((ev) => ({ start: ev.start!.getTime(), end: (ev.end ?? ev.start!).getTime() }));
    const win = timeGridViewport(weeklyHours, days, spans);
    const key = `${view.type}|${view.activeStart.getTime()}|${win ? `${win.startMinutes}-${win.endMinutes}` : 'none'}`;
    if (key === viewportKeyRef.current) return;
    viewportKeyRef.current = key;
    const scroller = host.querySelector('.fc-timegrid-slots')?.closest('.fc-scroller') as HTMLElement | null;
    if (win && scroller) host.style.setProperty('--gd-calendar-slot-fit', `${fitSlotHeight(scroller.clientHeight, win)}px`);
    else host.style.removeProperty('--gd-calendar-slot-fit');
    // After FullCalendar's own render pass, which resets the scroll on navigation.
    setTimeout(() => {
      api.updateSize();
      // No window: FullCalendar's own default scroll time.
      api.scrollToTime(win ? durationOf(win.startMinutes) : '06:00:00');
    }, 0);
  }, [weeklyHours]);
  useEffect(() => { applyViewport(); }, [applyViewport]);

  const fetchEvents = useCallback(
    (info: any, successCb: (events: any[]) => void, failureCb: (err: Error) => void) => {
      if (!activeGymId) return;
      // The visible range is in gym-local time; the API filters instants.
      const params = new URLSearchParams({
        from: wallToInstant(info.start, gymZone).toISOString(),
        to: wallToInstant(info.end, gymZone).toISOString(),
      });
      for (const [k, v] of Object.entries(locationFilterParams(onlineOnly, activeCenterId))) params.set(k, v);
      if (filterMode === 'space'         && filterId) params.set('space_id', filterId);
      if (filterMode === 'activity_type' && filterId) params.set('activity_type_id', filterId);
      if (filterMode === 'trainer'       && filterId) params.set('trainer_membership_id', filterId);

      Promise.all([
        apiFetch<any[]>(`/calendar-events?${params}`),
        apiFetch<any[]>(`/class-sessions?${params}`),
      ])
        .then(([calEvents, sessions]) => {
          // #4374 (#4358's rule): the calendar surface as this page resolves
          // it (a Center's own Theme included), for the composite each
          // coloured event's body shows — its text is scored against that.
          const surface = calendarHostRef.current
            ? getComputedStyle(calendarHostRef.current).getPropertyValue('--gd-calendar-surface-bg')
            : null;
          // #975 — the box takes the *event's* configured colour
          // (`COALESCE(calendar_events.color, activity_types.color)`), which is
          // the same for every viewer and for every state the event passes
          // through. An event with no colour configured gets no inline style
          // at all, so the theme's Calendar event tokens show through (#559
          // stage 2) — FullCalendar writes these as inline styles, which would
          // otherwise beat them. What a status changes is the badge in
          // `eventContent` below, never the fill (#559 stage 3, #977 §8).
          const calMapped = calEvents.map((e) => ({
            id: `ce-${e.id}`,
            // #4062: the event's Name in the staff member's language.
            title: localizedText(rowTextValues({ name: e.title, description: e.description, translations: e.translations }, 'name'), locale) || e.title,
            // An all-day event is a date and is placed as stored; a timed one at the gym's local time.
            start: e.all_day ? e.starts_at : gymWallIso(e.starts_at, gymZone),
            end: e.all_day ? e.ends_at : gymWallIso(e.ends_at, gymZone),
            allDay: !!e.all_day,
            editable: true,
            ...(calendarEventPaint(e, surface) ?? {}),
            extendedProps: { ...e, _type: 'event' },
          }));
          const sessionMapped = sessions.map((s) => ({
            id: `cs-${s.id}`,
            title: s.class_type_name,
            start: gymWallIso(s.starts_at, gymZone),
            end: gymWallIso(s.ends_at, gymZone),
            allDay: false,
            // Sessions use a different time-change flow; disable FC drag/resize
            editable: false,
            ...(calendarEventPaint(s, surface) ?? {}),
            extendedProps: { ...s, _type: 'session' },
          }));
          const holidayBg = holidayBackgroundEvents(holidays, wallToLocalDate(info.start), wallToLocalDate(info.end));
          successCb([...calMapped, ...sessionMapped, ...holidayBg]);
        })
        .catch(failureCb);
    },
    [activeGymId, activeCenterId, onlineOnly, filterMode, filterId, apiFetch, holidays, gymZone],
  );

  function refetch() {
    calendarRef.current?.getApi().refetchEvents();
  }

  /** `start` / `end` are wall dates: what the grid hands back, or `toWallDate()` of an instant. */
  function openCreate(start: Date, end?: Date) {
    const allDay = !end;
    setSessionPanelId(null);
    setEditingId(null);
    setEditingMeta(null);
    setEditingParticipation(null);
    setInitialForm({
      ...EMPTY_FORM,
      starts_at: wallInputValue(start, allDay),
      ends_at:   allDay ? wallInputValue(start, true) : wallInputValue(end ?? new Date(start.getTime() + 60 * 60000)),
      all_day:   allDay,
    });
    setPanelOpen(true);
  }

  // #1754 — Home's deep links: `?new=1` opens the new-event form on the next
  // HH:00/HH:30 for one hour (nothing is created until it is saved) and
  // `?session=<id>` opens that occurrence's panel, attendance included.
  // #4819: read through the router, which is right at first render on a client-side
  // navigation too; `window.location` still holds the previous page's URL then.
  const search = useSearchParams().toString();
  // #4209: `&date=YYYY-MM-DD` is the day the grid opens on, so it does not flash today first.
  const initialDateRef = useRef<string | null>(null);
  const handledLinkRef = useRef('');
  if (initialDateRef.current === null) initialDateRef.current = parseCalendarDeepLink(search).date;
  const [linked, setLinked] = useState<(LinkedCalendarEvent & { gymId: string; edit: boolean }) | null>(null);

  useEffect(() => {
    if (gymLoading || !activeGymId) return;
    if (handledLinkRef.current === search) return;
    handledLinkRef.current = search;
    const link = parseCalendarDeepLink(search);
    if (!link.session && !link.create) return;
    window.history.replaceState(null, '', window.location.pathname);
    if (link.session) {
      const gymId = activeGymId;
      loadLinkedCalendarEvent(link.session, (path) => apiFetch<Record<string, any>>(path))
        .then((found) => {
          if (found) {
            // The page's own filters must not hide the event the link names.
            setOnlineOnly(false);
            setFilterMode('all');
            setFilterId('');
            setLinked({ ...found, gymId, edit: link.edit });
          } else {
            // Never the empty day of an event that is gone: say so, on today.
            calendarRef.current?.getApi().today();
            toast(t('linked_event_not_found'));
          }
        })
        .catch((err: any) => toast(err.message ?? t('error_generic')));
    } else if (canWrite) {
      // The next half hour on the gym's clock.
      const start = toWallDate(nextHalfHour(new Date()), gymZone);
      openCreate(start, new Date(start.getTime() + 60 * 60000));
    }
  }, [search, gymLoading, activeGymId]); // eslint-disable-line react-hooks/exhaustive-deps

  // #4819: the grid goes to the occurrence's own day, whatever `date` said. It
  // runs again if the gym's time zone arrives after the occurrence did.
  useEffect(() => {
    if (!linked || linked.gymId !== activeGymId) return;
    const day = linkedEventDay(linked.row, gymZone);
    if (day) calendarRef.current?.getApi().gotoDate(day);
    if (linked.kind === 'session') {
      setSessionPanelId(Number(linked.row.id));
      setSessionStartInEdit(linked.edit);
      setPanelOpen(false);
      setEditingId(null);
    } else {
      openEdit({ extendedProps: linked.row });
    }
  }, [linked, gymZone]); // eslint-disable-line react-hooks/exhaustive-deps

  // Back to All centers when the Center filter would hide the linked occurrence.
  // Once per link: a center chosen afterwards is staff's own choice.
  useEffect(() => {
    if (!linked || centersLoading || linked.gymId !== activeGymId) return;
    if (centerFilterHides(linked.row, activeCenterId)) setActiveCenterId(null);
  }, [linked, centersLoading]); // eslint-disable-line react-hooks/exhaustive-deps

  function handleEventClick(info: any) {
    const e = info.event.extendedProps;
    // #4608: a click on the Day view's thumbnail opens its details popover and
    // nothing else (FullCalendar's own click handler sees it before React would).
    if ((info.jsEvent?.target as Element | null)?.closest?.('[data-event-thumbnail]')) {
      info.jsEvent.preventDefault();
      setDayDetails(eventDayDetails(e, info.event.title));
      return;
    }
    if (e._type === 'session') {
      // Open instance management panel
      setSessionPanelId(Number(e.id));
      setPanelOpen(false);
      setEditingId(null);
    } else {
      openEdit(info.event);
    }
  }

  function openEdit(event: any) {
    const e = event.extendedProps;
    const allDay = !!e.all_day;
    setSessionPanelId(null);
    setEditingId(e.id);
    setEditingParticipation({
      id: Number(e.id),
      starts_at: e.starts_at,
      ends_at: e.ends_at,
      effective_capacity: e.effective_capacity ?? null,
      // An ad-hoc event has no Activity to inherit a Waitlist from: NULL is `disabled`.
      effective_waitlist_mode: e.effective_waitlist_mode ?? e.waitlist_mode ?? 'disabled',
      status: e.status ?? 'scheduled',
      eligible_professional_services: Array.isArray(e.eligible_professional_services) ? e.eligible_professional_services : [],
    });
    setEditingImage({
      image_url: e.image_url ?? null,
      effective_image_url: e.effective_image_url ?? e.image_url ?? null,
      modified_at: e.modified_at ?? null,
    });
    setEditingMeta({
      created_by:  e.created_by  ?? null,
      created_at:       e.created_at       ?? null,
      modified_by: e.modified_by ?? null,
      modified_at:       e.modified_at       ?? null,
      deleted_by:  e.deleted_by  ?? null,
      deleted_at:       e.deleted_at       ?? null,
    });
    setInitialForm({
      title:                 e.title,
      activity_type_id:      e.activity_type_id ? String(e.activity_type_id) : '',
      space_id:              e.space_id ? String(e.space_id) : '',
      location_type:         toEventLocationType(e.location_type),
      center_id:             e.center_id ? String(e.center_id) : '',
      trainer_membership_id: e.trainer_membership_id ? String(e.trainer_membership_id) : '',
      professional_service_id: e.professional_service_id ? String(e.professional_service_id) : '',
      // #2559: an event written before the type existed reads as Professional
      // Services Based when it names a service, else Public.
      event_type: e.event_type ?? (e.professional_service_id ? 'professional_services' : 'public'),
      capacity: e.capacity ? String(e.capacity) : '',
      eligible_professional_service_ids: (e.event_type ?? (e.professional_service_id ? 'professional_services' : 'public')) === 'professional_services'
        ? (Array.isArray(e.eligible_professional_services) && e.eligible_professional_services.length > 0
            ? e.eligible_professional_services.map((s: { id: number }) => String(s.id))
            : (e.professional_service_id ? [String(e.professional_service_id)] : []))
        : [],
      color:                 e.color ?? '',
      starts_at:             allDay ? allDayDate(e.starts_at) : gymInputValue(e.starts_at, gymZone),
      ends_at:               allDay ? allDayDate(e.ends_at)   : gymInputValue(e.ends_at, gymZone),
      all_day:               allDay,
      description:           e.description ?? '',
      status:                e.status ?? 'scheduled',
      intensity_level:       e.intensity_level ? String(e.intensity_level) : '',
      // An ad-hoc event has no Activity to inherit a Waitlist from: NULL is `disabled`.
      waitlist_mode:         e.waitlist_mode ?? 'disabled',
      tr:                    toMultilingualTexts(e.title, e.description, e.translations).tr,
    });
    setPanelOpen(true);
  }

  function closePanel() {
    setPanelOpen(false);
    setEditingId(null);
    setEditingMeta(null);
    setEditingParticipation(null);
  }

  function closeSessionPanel() {
    setSessionPanelId(null);
  }

  async function handleSave(form: CalendarEventForm, image: Blob | null) {
    const body: Record<string, any> = {
      title:                 form.title.trim(),
      activity_type_id:      form.activity_type_id ? Number(form.activity_type_id) : null,
      space_id:              form.space_id && form.location_type !== 'online' ? Number(form.space_id) : null,
      location_type:         form.location_type,
      center_id:             form.center_id && form.location_type !== 'online' ? Number(form.center_id) : null,
      trainer_membership_id: form.trainer_membership_id ? Number(form.trainer_membership_id) : null,
      // #4544: a standalone event must be given a type (the panel refuses to
      // save without one); with an Activity an unchosen type is sent as before.
      event_type:            form.event_type || 'public',
      capacity:              form.event_type === 'professional_services' ? null : (form.capacity ? Number(form.capacity) : null),
      eligible_professional_service_ids: form.event_type === 'professional_services'
        ? form.eligible_professional_service_ids.map(Number) : [],
      color:                 form.color || null,
      starts_at:             form.all_day ? `${form.starts_at}T00:00:00` : form.starts_at,
      ends_at:               form.all_day ? `${form.ends_at}T23:59:59`   : form.ends_at,
      all_day:               form.all_day,
      description:           form.description || null,
      status:                form.status,
      ...(form.tr ? { translations: toTranslationsPayload(form.tr) } : {}),
      // #4544: a standalone event's own intensity and Waitlist; an Activity-based
      // one keeps taking its Activity's, so neither is sent for it.
      ...(!form.activity_type_id ? {
        intensity_level: form.intensity_level ? Number(form.intensity_level) : null,
        waitlist_mode:   form.waitlist_mode,
      } : {}),
    };
    if (editingId) {
      // editingId is the raw numeric id from extendedProps (not prefixed)
      await apiFetch(`/calendar-events/${editingId}`, { method: 'PUT', body: JSON.stringify(body) });
    } else {
      const created = await apiFetch<any>('/calendar-events', { method: 'POST', body: JSON.stringify(body) });
      if (image && created?.id) {
        // #1765: the key needs the new id, so the staged original goes up right
        // after the create. A failure keeps the panel open on the new event, in
        // edit mode, so the control there is the retry -- the event exists.
        try {
          await uploadFetch(`/calendar-events/${created.id}/image`, image);
        } catch (err: any) {
          setEditingId(created.id);
          setEditingImage({ image_url: null, effective_image_url: null, modified_at: created.modified_at ?? null });
          setEditingMeta({
            created_by: created.created_by ?? null, created_at: created.created_at ?? null,
            modified_by: created.modified_by ?? null, modified_at: created.modified_at ?? null,
            deleted_by: null, deleted_at: null,
          });
          refetch();
          throw err;
        }
      }
    }
    closePanel();
    refetch();
  }

  async function handleImageChanged() {
    if (!editingId) return;
    const row = await apiFetch<any>(`/calendar-events/${editingId}`);
    setEditingImage({
      image_url: row.image_url ?? null,
      effective_image_url: row.effective_image_url ?? null,
      modified_at: row.modified_at ?? null,
    });
    refetch();
  }

  async function handleDelete() {
    if (!editingId) return;
    await apiFetch(`/calendar-events/${editingId}`, { method: 'DELETE' });
    closePanel();
    refetch();
  }

  async function handleDrop(info: any) {
    // Only calendar events are draggable (sessions have editable:false)
    const rawId = String(info.event.id).replace(/^ce-/, '');
    try {
      await apiFetch(`/calendar-events/${rawId}`, {
        method: 'PUT',
        body: JSON.stringify({
          // A timed event is sent as the gym-local time it was dropped on (no offset): the API
          // resolves it in the gym's zone. An all-day one is its date.
          starts_at: info.event.allDay ? info.event.startStr : wallIso(info.event.start),
          ends_at:   info.event.allDay
            ? (info.event.endStr || info.event.startStr)
            : wallIso(info.event.end ?? info.event.start),
          all_day:   info.event.allDay,
        }),
      });
      refetch();
    } catch (err: any) {
      toast(err.message);
      info.revert();
    }
  }

  function handleDateClick(info: any) {
    const api = calendarRef.current?.getApi();
    const viewType = api?.view.type;

    if (viewType === 'dayGridMonth' || viewType === 'timeGridWeek') {
      const dateStr = info.dateStr.slice(0, 10);

      if (lastClickDateStrRef.current === dateStr && dblClickTimerRef.current !== null) {
        // Double-click: navigate to Day view for the clicked date
        clearTimeout(dblClickTimerRef.current);
        dblClickTimerRef.current = null;
        lastClickDateStrRef.current = null;
        api?.changeView('timeGridDay', info.date);
      } else {
        // First click: start 300ms timer before executing single-click action
        if (dblClickTimerRef.current !== null) clearTimeout(dblClickTimerRef.current);
        lastClickDateStrRef.current = dateStr;
        const clickedDate = info.date;
        dblClickTimerRef.current = setTimeout(() => {
          dblClickTimerRef.current = null;
          lastClickDateStrRef.current = null;
          openCreate(clickedDate);
        }, 300);
      }
    } else {
      openCreate(info.date);
    }
  }

  async function handleResize(info: any) {
    const rawId = String(info.event.id).replace(/^ce-/, '');
    try {
      await apiFetch(`/calendar-events/${rawId}`, {
        method: 'PUT',
        body: JSON.stringify({ ends_at: info.event.allDay || !info.event.end ? info.event.endStr : wallIso(info.event.end) }),
      });
      refetch();
    } catch (err: any) {
      toast(err.message);
      info.revert();
    }
  }

  function startPanelDrag(e: React.MouseEvent) {
    e.preventDefault();
    dragRef.current = { startX: e.clientX, startWidth: panelWidth };

    function onMove(ev: MouseEvent) {
      if (!dragRef.current) return;
      const delta = dragRef.current.startX - ev.clientX;
      const next = Math.min(MAX_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, dragRef.current.startWidth + delta));
      setPanelWidth(next);
    }

    function onUp() {
      dragRef.current = null;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setPanelWidth((w) => {
        try { sessionStorage.setItem(STORAGE_KEY, String(w)); } catch {}
        return w;
      });
    }

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function handleResizeKey(e: React.KeyboardEvent) {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setPanelWidth((w) => {
        const next = Math.min(MAX_PANEL_WIDTH, w + 20);
        try { sessionStorage.setItem(STORAGE_KEY, String(next)); } catch {}
        return next;
      });
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setPanelWidth((w) => {
        const next = Math.max(MIN_PANEL_WIDTH, w - 20);
        try { sessionStorage.setItem(STORAGE_KEY, String(next)); } catch {}
        return next;
      });
    }
  }

  const filterOptions =
    filterMode === 'space'         ? spaces.map((s) => ({ id: String(s.id), label: s.name }))
    : filterMode === 'activity_type' ? activityTypes.map((a) => ({ id: String(a.id), label: a.name }))
    : filterMode === 'trainer'       ? trainers.map((tr) => ({ id: String(tr.gym_membership_id), label: tr.name }))
    : [];

  if (gymLoading) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: 'calc(100vh - 120px)', gap: 12 }}>
      <div style={{ flexShrink: 0 }}><CalendarSectionTabs active="calendar" /></div>
      {/* Page header */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0 }}>
        <h1 style={{ margin: 0 }}>{t('title')}</h1>
        {canWrite && (
          <button onClick={() => openCreate(toWallDate(new Date(), gymZone))} style={primaryBtnStyle()}>
            {t('new_event')}
          </button>
        )}
      </div>

      {/* Filter bar — Center and the Space / Activity / Trainer filters share
          one container (#1828). No filtering logic or state is involved. */}
      <div
        style={{
          display: 'flex', alignItems: 'flex-end', gap: 10, flexWrap: 'wrap', flexShrink: 0,
          padding: '8px 12px', borderRadius: 8,
          border: '1px solid var(--gd-input-border, #d1d5db)',
          background: 'var(--gd-card-bg, #ffffff)',
        }}
      >
        <CalendarCenterFilter onlineOnly={onlineOnly} onOnlineOnlyChange={setOnlineOnly} />
        {(['all', 'space', 'activity_type', 'trainer'] as FilterMode[]).map((mode) => (
          <button
            key={mode}
            onClick={() => { setFilterMode(mode); setFilterId(''); }}
            aria-pressed={filterMode === mode}
            style={{
              padding: '6px 14px', borderRadius: 20, fontSize: 13, cursor: 'pointer',
              minHeight: 32,
              border: '1px solid #ccc',
              background: filterMode === mode ? 'var(--gd-primary-btn, #6c63ff)' : '#f5f5f5',
              color:      filterMode === mode ? 'var(--gd-primary-btn-text, #fff)' : '#333',
              fontWeight: filterMode === mode ? 600 : 400,
            }}
          >
            {t(`filter_${mode}` as any)}
          </button>
        ))}
        {filterMode !== 'all' && filterOptions.length > 0 && (
          <select
            value={filterId}
            onChange={(e) => setFilterId(e.target.value)}
            style={filterControlStyle}
          >
            <option value="">{t('filter_select_placeholder')}</option>
            {filterOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
          </select>
        )}
      </div>

      {/* Calendar + panel split view */}
      <div style={{ display: 'flex', flex: 1, minHeight: 0, gap: 0 }}>
        {/* Calendar — `gd-calendar` scopes the theme's Calendar tokens to
            FullCalendar (#559 stage 2); see CalendarThemeStyles. */}
        <div ref={calendarHostRef} className="gd-calendar" style={{ flex: 1, minWidth: 0, overflow: 'hidden' }}>
          <CalendarThemeStyles />
          <FullCalendar
            ref={calendarRef}
            plugins={[dayGridPlugin, timeGridPlugin, interactionPlugin]}
            initialView="timeGridDay"
            initialDate={initialDateRef.current ?? undefined}
            // #3951 stage 2: the grid is in the gym's local time (see `lib/gymZoneTime.ts`).
            timeZone="UTC"
            // #4186: month and weekday labels in the Admin language.
            locale={calendarLocale(locale)}
            now={() => gymWallIso(new Date(), gymZone)}
            firstDay={gymFormat.first_day_of_week}
            slotLabelFormat={{ hour: '2-digit', minute: '2-digit', hour12: gymFormat.time_format === '12h' }}
            eventTimeFormat={{ hour: '2-digit', minute: '2-digit', hour12: gymFormat.time_format === '12h' }}
            headerToolbar={{
              left:   'prev,next today',
              center: 'title',
              right:  'timeGridDay,timeGridWeek,dayGridMonth',
            }}
            buttonText={{
              today: t('today'),
              day:   t('view_day'),
              week:  t('view_week'),
              month: t('view_month'),
            }}
            events={fetchEvents}
            businessHours={businessHours}
            datesSet={applyViewport}
            eventsSet={applyViewport}
            dayHeaderClassNames={(arg: any) => closedDayClassNames(closedDays, wallToLocalDate(arg.date))}
            dayCellClassNames={(arg: any) => closedDayClassNames(closedDays, wallToLocalDate(arg.date))}
            selectable={canWrite}
            editable={canWrite}
            eventResizableFromStart={canWrite}
            // Force block rendering (colour fill) in every view — FullCalendar's default
            // 'list-item' display for timed events in dayGridMonth only tints a small dot,
            // not the event itself, so month-view events looked uncoloured.
            eventDisplay="block"
            height="100%"
            select={(info: any) => openCreate(info.start, info.end)}
            dateClick={handleDateClick}
            eventClick={handleEventClick}
            eventDrop={handleDrop}
            eventResize={handleResize}
            eventContent={(arg: any) => {
              const e = arg.event.extendedProps;
              const viewType: string = arg.view.type;

              // #981 — who delivers this occurrence and where, read from the
              // occurrence's own columns and never from its Activity Type's
              // defaults. `calendarEventMetaLines` is also what decides that a
              // missing trainer or space produces no line at all (§6).
              const meta = calendarEventMeta(e);
              // #2849 — an occurrence offering Professional Services is booked
              // per service, so its box lists each service on its own line and
              // shows no event capacity (neither the count nor the derived
              // `Full`). Display only: no capacity or booking figure changes.
              const serviceNames = calendarEventServiceNames(e);
              const hasServices = serviceNames.length > 0;
              // #4095: a service line carries that service's own occupancy
              // (`1/1`) when the API reports its capacity views; the event-level
              // count stays off a service event's box (#2849).
              const serviceViews: any[] = Array.isArray(e.services) ? e.services : [];
              const serviceLines: string[] = serviceViews.length > 0
                ? serviceViews
                    .filter((s) => typeof s?.name === 'string' && s.name.trim())
                    .map((s) => joinMetaParts([s.name.trim(), serviceOccupancyLabel(s)]) ?? s.name.trim())
                : serviceNames;
              const capacityTotal = e.effective_capacity ?? e.capacity;
              const bookingCount: string | null = !hasServices && capacityTotal != null && capacityTotal !== ''
                ? `${Number(e.booked_count ?? 0)}/${capacityTotal}`
                : null;

              // #977 — the badge carries the event's **execution** status, as
              // the API reports it (`execution_status`): `Scheduled` while it
              // has not finished or is awaiting confirmation, `Not used` once
              // an empty slot has passed, `Completed` and `Cancelled` when a
              // human said so. It is never re-derived here. A `draft` manual
              // event has no execution status, and falls back to the stored value.
              const executionStatus = calendarEventExecutionStatus(e);
              // #4095: `full` is the one derived badge the UI adds over
              // `scheduled`, for sessions and manual events alike, decided by
              // `calendarEventBadgeStatus()` (per service for a service event).
              const badgeStatus: string = calendarEventBadgeStatus(e);
              const statusLabel = badgeStatus ? statusBadgeLabel(t, badgeStatus) : null;
              // §9: the waitlist of this one occurrence, shown while it can
              // still move — a finished or cancelled event's queue is noise.
              const waiting = Number(e.waitlist_count ?? 0);
              const waitlistLine = waiting > 0 && (executionStatus === 'scheduled')
                ? t('waitlist_count', { count: waiting })
                : null;

              if (viewType === 'dayGridMonth') {
                return (
                  <div style={{ padding: '1px 4px', fontSize: 11, overflow: 'hidden', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 4 }}>
                    {arg.timeText && (
                      <span style={{ flexShrink: 0, opacity: 0.9 }}>{arg.timeText}</span>
                    )}
                    {hasServices && <ServiceIcon label={t('event_professional_services')} />}
                    <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                      {arg.event.title}
                    </span>
                    {statusLabel && (
                      <CalendarStatusBadge status={badgeStatus} label={statusLabel} compact />
                    )}
                  </div>
                );
              }

              // #1245 — Day and Week share one two-line layout. Line 1 is
              // Time · Activity · Status · Occupancy (the waiting count rides
              // with the occupancy); line 2 is Trainer · Space, with a missing
              // value producing no separator (`calendarEventMetaLines`). The
              // member's name is never shown here.
              const timeRange = viewType === 'timeGridWeek'
                ? (!e.all_day && arg.event.start && arg.event.end
                    ? `${formatHM(arg.event.start, gymFormat)} – ${formatHM(arg.event.end, gymFormat)}`
                    : null)
                : (arg.timeText || null);
              const countsLine = joinMetaParts([bookingCount, waitlistLine]);
              // #4373: the trainer and the space each wear their My Next
              // Bookings icon; a missing one draws neither text nor icon.
              const metaItems = calendarEventMetaItems(meta);
              // #4608: the Day view's circular thumbnail, left of the event —
              // the event's own image over its Activity's (the API's
              // `effective_image_*`); none at all when neither has one.
              const thumbDetails = viewType === 'timeGridDay' ? eventDayDetails(e, arg.event.title) : null;
              const body = (
                <div style={{ padding: '2px 4px', fontSize: 12, overflow: 'hidden', cursor: 'pointer', minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, overflow: 'hidden', whiteSpace: 'nowrap' }}>
                    <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>
                      {joinMetaParts([timeRange, arg.event.title])}
                    </span>
                    {statusLabel && (
                      <CalendarStatusBadge status={badgeStatus} label={statusLabel} compact={viewType === 'timeGridWeek'} />
                    )}
                    {countsLine && (
                      <span style={{ opacity: 0.85, flexShrink: 0 }}>{`· ${countsLine}`}</span>
                    )}
                  </div>
                  {serviceLines.map((name, i) => (
                    <div key={`ps-${i}`} style={{ display: 'flex', alignItems: 'center', gap: 3, overflow: 'hidden', whiteSpace: 'nowrap' }}>
                      <ServiceIcon label={t('event_professional_services')} />
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{name}</span>
                    </div>
                  ))}
                  {metaItems.length > 0 && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 3, opacity: 0.85, overflow: 'hidden', whiteSpace: 'nowrap' }}>
                      {metaItems.map((item, i) => (
                        <span
                          key={item.icon}
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 3, minWidth: 0, flexShrink: i === metaItems.length - 1 ? 1 : 0, overflow: 'hidden', marginLeft: i > 0 ? 4 : 0 }}
                        >
                          <ActivityMetaIcon name={item.icon} size={12} />
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{item.text}</span>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
              if (!thumbDetails?.thumbnailUrl) return body;
              return (
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 4, overflow: 'hidden', height: '100%' }}>
                  <span
                    data-event-thumbnail=""
                    role="button"
                    tabIndex={0}
                    aria-label={t('details_open', { title: arg.event.title })}
                    title={t('details_open', { title: arg.event.title })}
                    onKeyDown={(ev) => {
                      if (ev.key === 'Enter' || ev.key === ' ') {
                        ev.preventDefault();
                        ev.stopPropagation();
                        setDayDetails(thumbDetails);
                      }
                    }}
                    style={{ flexShrink: 0, margin: '2px 0 0 2px', width: 28, height: 28, borderRadius: '50%', overflow: 'hidden', cursor: 'zoom-in', background: 'rgba(255,255,255,0.6)', boxShadow: '0 0 0 1px rgba(0,0,0,0.12)' }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={thumbDetails.thumbnailUrl}
                      alt=""
                      draggable={false}
                      onError={(ev) => { (ev.currentTarget.parentElement as HTMLElement).style.display = 'none'; }}
                      style={{ display: 'block', width: '100%', height: '100%', objectFit: 'cover' }}
                    />
                  </span>
                  {body}
                </div>
              );
            }}
          />
          <EventDayDetailsModal details={dayDetails} onClose={() => setDayDetails(null)} />
        </div>

        {/* Calendar event details panel */}
        {panelOpen && !sessionPanelId && (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={t('panel_resize_handle')}
              aria-valuenow={panelWidth}
              aria-valuemin={MIN_PANEL_WIDTH}
              aria-valuemax={MAX_PANEL_WIDTH}
              tabIndex={0}
              onMouseDown={startPanelDrag}
              onKeyDown={handleResizeKey}
              style={{
                width: 6, flexShrink: 0, cursor: 'col-resize',
                background: '#e5e7eb', transition: 'background 0.15s',
              }}
              onMouseEnter={(e) => { (e.currentTarget as HTMLDivElement).style.background = '#c7d2fe'; }}
              onMouseLeave={(e) => { (e.currentTarget as HTMLDivElement).style.background = '#e5e7eb'; }}
              onFocus={(e)       => { (e.currentTarget as HTMLDivElement).style.background = '#c7d2fe'; }}
              onBlur={(e)        => { (e.currentTarget as HTMLDivElement).style.background = '#e5e7eb'; }}
            />
            <div style={{ width: panelWidth, flexShrink: 0, overflow: 'hidden' }}>
              <EventDetailsPanel
                open={panelOpen}
                editing={editingId && editingMeta ? { id: editingId, meta: editingMeta, image: editingImage, participation: editingParticipation } : null}
                initialForm={initialForm}
                activityTypes={activityTypes}
                spaces={spaces}
                centers={centers}
                trainers={trainers}
                professionalServices={professionalServices}
                onSave={handleSave}
                onImageChanged={handleImageChanged}
                onDelete={handleDelete}
                onClose={closePanel}
                canWrite={canWrite}
                onParticipantsChanged={refetch}
              />
            </div>
          </>
        )}

        {/* Class session instance management panel */}
        {sessionPanelId && (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={t('panel_resize_handle')}
              aria-valuenow={panelWidth}
              aria-valuemin={MIN_PANEL_WIDTH}
              aria-valuemax={MAX_PANEL_WIDTH}
              tabIndex={0}
              onMouseDown={startPanelDrag}
              onKeyDown={handleResizeKey}
              style={{
                width: 6, flexShrink: 0, cursor: 'col-resize',
                background: '#e5e7eb', transition: 'background 0.15s',
              }}
              onMouseEnter={(e) => { (e.currentTarget as HTMLDivElement).style.background = '#c7d2fe'; }}
              onMouseLeave={(e) => { (e.currentTarget as HTMLDivElement).style.background = '#e5e7eb'; }}
              onFocus={(e)       => { (e.currentTarget as HTMLDivElement).style.background = '#c7d2fe'; }}
              onBlur={(e)        => { (e.currentTarget as HTMLDivElement).style.background = '#e5e7eb'; }}
            />
            <div style={{ width: panelWidth, flexShrink: 0, overflow: 'hidden' }}>
              <ClassSessionDetailPanel
                centers={centers}
                sessionId={sessionPanelId}
                startInEdit={sessionStartInEdit}
                onClose={closeSessionPanel}
                onMutated={refetch}
                canWrite={canWrite}
                spaces={spaces}
                trainers={trainers}
                professionalServices={professionalServices}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** #4373: the briefcase a Professional Service event carries, labelled for a screen reader. */
function ServiceIcon({ label }: { label: string }) {
  return (
    <span title={label} aria-label={label} role="img" style={{ display: 'inline-flex', flexShrink: 0 }}>
      <ActivityMetaIcon name="service" size={12} />
    </span>
  );
}
