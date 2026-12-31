'use client';

import { ALL_LOCATIONS, chosenLocationLabel, locationQueryValue, locationSelectOptions } from '@/lib/memberLocationFilter';
import { useMemberLocations } from '@/lib/useMemberLocations';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { useRouter } from 'next/navigation';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import interactionPlugin from '@fullcalendar/interaction';
import esLocale from '@fullcalendar/core/locales/es';
import caLocale from '@fullcalendar/core/locales/ca';
import { useApp } from '@/context/AppContext';
import { useFeatureFlags, isFeatureEnabled } from '@/context/FeatureFlagsContext';
import { useApiClient } from '@/lib/apiClient';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { useEventFormatSettings } from '@/lib/useEventFormatSettings';
import { formatGymDateTimeRange } from '@/lib/gymFormat';
import { serviceChoices, defaultChoice, selectionMissing, bookingAction, buyServiceIds, zeroBalanceReason } from '@/lib/serviceSelection';
import { useServiceBalances } from '@/lib/useServiceBalances';
import { useFamilyMembers } from '@/lib/useFamilyMembers';
import { groupLimits, groupServiceOf, initialParticipants, isFamilyOnlyBooking, participantsValid } from '@/lib/familyParticipants';
import { FamilyParticipantsPicker } from '@/components/FamilyParticipantsPicker';
import { requiredServiceIds, requiredServiceNames, selectableServices, productsPathForServices } from '@/lib/serviceRequired';
import { durationOf, fitSlotHeight, timeGridViewport, type GridDay } from '@/lib/calendarViewport';
import { weeklyToBusinessHours, closedWeekdays, closedDayClassNames, holidayBackgroundEvents, type WeeklyShiftDTO, type HolidayDTO } from '@/lib/operatingHoursDisplay';
import { CalendarThemeStyles } from '@/components/CalendarThemeStyles';
import { parseCalendarDeepLink, CALENDAR_EVENT_PARAM, CALENDAR_DATE_PARAM } from '@/lib/alertEventLink';
import {
  memberTheme,
  primaryButtonStyle,
  secondaryButtonStyle,
  destructiveButtonStyle,
  statusPillStyle,
  noticeStyle,
} from '@/lib/memberChrome';
import { CANCELLATION_NOTICE_TITLE_KEY, cancellationNoticeKey, type CancellationBlock } from '@/lib/bookingCancellation';
import { IntensityFlames } from '@/components/IntensityFlames';
import { eventIntensityLevel } from '@/lib/eventIntensity';
import { ActivityMetaIcon } from '@/components/ActivityMetaIcon';
import { swipeWeekDelta } from '@/lib/trainingWeek';
import { EventServicesList, type EventService } from '@/components/EventServicesList';
import { CancelBookingConfirmDialog } from '@/components/CancelBookingConfirmDialog';
import {
  EVENT_STATUS_CHIP_STYLE,
  eventBackgroundColor,
  MEMBER_META_SEPARATOR,
  memberEventMetaItems,
  memberEventOccupancy,
  memberEventStatusLine,
  eventStatusChip,
  memberStatusChip,
  coloredEventTextColor,
} from '@/lib/calendarEventDisplay';

interface ActivityType { id: number; name: string; color: string | null }

interface Trainer { id: number; name: string }

type CalendarEventStatus = 'scheduled' | 'running' | 'completed' | 'cancelled';
type OccupancyStatus = 'available' | 'few_spots_left' | 'full' | 'unavailable';
type WaitlistStatus = 'disabled' | 'open' | 'closed';

interface ScheduleSession {
  id: number;
  // #4496: null for an ad-hoc event, which is named by its own title.
  activity_type_id: number | null;
  class_type_name: string;
  /** #1637 — the activity's description and image (event override, else the Activity Type's). */
  class_type_description?: string | null;
  event_description?: string | null;
  class_type_image_url?: string | null;
  starts_at: string;
  ends_at: string;
  center_id: number | null;
  center_name: string | null;
  space_name: string | null;
  /** #3742: physical (default) or online. */
  location_type?: string | null;
  trainer_name: string | null;
  /** #4879 — the event's own intensity, 1–5; null when it has none. */
  intensity_level?: number | null;
  effective_capacity: number;
  booked_count: number;
  spots_left: number;
  my_booking_id: number | null;
  /** #1162 — when the member's own booking was created, and why it cannot be cancelled when it cannot. */
  booked_on: string | null;
  cancellation_block: CancellationBlock;
  professional_service: boolean;
  /** #2500 — each accepted service with its own capacity. */
  professional_services?: EventService[];
  my_booking_status: 'booked' | 'pre_booked' | 'waitlisted' | null;
  /** #2587 — the Professional Service the member's own booking uses. */
  my_professional_service_id?: number | null;
  /** #1382 — the member's own attendance, read-only; `pending` is unconfirmed and shows nothing. */
  my_attendance_status?: 'pending' | 'present' | 'absent' | null;
  my_waitlist_position: number | null;
  my_shared_request_id: number | null;
  my_shared_request_status: 'pending' | 'approved' | null;
  access_locked: boolean;
  can_cancel: boolean;
  is_shareable: boolean;
  allows_shared_booking: boolean;
  availability_state:
    | 'UNAVAILABLE'
    | 'BOOKED_BY_MEMBER'
    | 'AVAILABLE'
    | 'WAITLISTED_BY_MEMBER'
    | 'SHARED_REQUESTED_BY_MEMBER'
    | 'SHARED_REQUEST_AVAILABLE'
    | 'WAITLIST_AVAILABLE'
    | 'FULL';
  // #503 stage 5/7: unified read model, additive next to availability_state
  // (which stays the source of truth for booking-action buttons below).
  status: CalendarEventStatus;
  occupancy_status: OccupancyStatus;
  waitlist_status: WaitlistStatus;
  waitlist_count: number;
  // #976: the event's own colour — COALESCE(calendar_events.color,
  // activity_types.color) — which is what the event box is painted with now.
  // `null` means the gym configured none, and the theme's Calendar event
  // colour paints it instead.
  color: string | null;
}

export default function MemberCalendarPage() {
  const t = useTranslations('member_calendar');
  // #1162 — the cancellation copy lives once, in `member_schedule`, for the three screens that offer the action.
  const tRoot = useTranslations();
  const locale = useLocale();
  const gymFormat = useGymFormatSettings();
  // #3951 stage 3 — the detail sheet says the hour the grid draws: the device's.
  const eventFormat = useEventFormatSettings();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const { isLinked, loading: appLoading, supportMode } = useApp();
  const { flags: featureFlags, loading: flagsLoading } = useFeatureFlags();

  const calendarRef = useRef<InstanceType<typeof FullCalendar>>(null);
  const calendarHostRef = useRef<HTMLDivElement>(null);
  // #4610 — a horizontal swipe on the grid moves to the adjacent period of
  // the current view: FullCalendar's `next()` / `prev()` step a day in Day
  // view, a week in Week view and a month in Month view, exactly as the
  // toolbar arrows do. The gesture rule is My Training's (`swipeWeekDelta`):
  // finger left is forward, and a short, vertical or diagonal drag is not a
  // swipe, so scrolling the time grid never changes the period.
  const periodSwipeStart = useRef<{ x: number; y: number } | null>(null);
  function handlePeriodSwipeStart(e: React.TouchEvent) {
    // A second finger is a pinch, never a swipe.
    periodSwipeStart.current = e.touches.length === 1
      ? { x: e.touches[0].clientX, y: e.touches[0].clientY }
      : null;
  }
  function handlePeriodSwipeEnd(e: React.TouchEvent) {
    const start = periodSwipeStart.current;
    periodSwipeStart.current = null;
    const touch = e.changedTouches[0];
    if (!start || !touch) return;
    const delta = swipeWeekDelta(touch.clientX - start.x, touch.clientY - start.y);
    const api = calendarRef.current?.getApi();
    if (delta === 1) api?.next();
    else if (delta === -1) api?.prev();
  }
  // #4602: a Staff booking alert links here with the event and its day
  // (`alertEventPath()`). The Calendar opens on that day, and the event's sheet
  // opens once the day's fetch returns it; the link is used once.
  const [deepLink] = useState(() => (typeof window === 'undefined' ? null : parseCalendarDeepLink(window.location.search)));
  const pendingEventIdRef = useRef<number | null>(deepLink?.eventId ?? null);
  const dblClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastClickDateRef = useRef<string | null>(null);

  const [activityTypes, setActivityTypes] = useState<ActivityType[]>([]);
  const [trainers, setTrainers] = useState<Trainer[]>([]);
  const [filterAtId, setFilterAtId] = useState('');

  // #503 stage 7: calendar-local center/trainer filters, independent from the
  // global active center (#478) — changing these must never affect Home,
  // Nutrition, Training Plans, My Bookings, or any other section. Default
  // center is initialized from the current global selection, if any; default
  // trainer is "all trainers". Kept in a compact panel behind a Filter button
  // rather than shown permanently, to preserve mobile header space.
  const [filterCenterId, setFilterCenterId] = useState('');
  const [filterTrainerId, setFilterTrainerId] = useState('');
  const [centerDefaultApplied, setCenterDefaultApplied] = useState(false);
  const [showFilterPanel, setShowFilterPanel] = useState(false);
  const [pendingCenterId, setPendingCenterId] = useState('');
  const [pendingTrainerId, setPendingTrainerId] = useState('');
  const [pendingAtId, setPendingAtId] = useState('');

  const [selected, setSelected] = useState<ScheduleSession | null>(null);
  // #1637 — the activity image opens uncropped in place on click.
  const [imageExpanded, setImageExpanded] = useState(false);
  // #4608: the Day view's thumbnail opens the sheet with the image already large.
  const expandImageOnOpenRef = useRef(false);
  // #1746 — a swipe up on the sheet's drag handle expands the description.
  const [sheetExpanded, setSheetExpanded] = useState(false);
  useEffect(() => {
    setImageExpanded(expandImageOnOpenRef.current);
    expandImageOnOpenRef.current = false;
    setSheetExpanded(false);
  }, [selected?.id]);
  const handleSwipeStartY = useRef<number | null>(null);
  function handleSwipeEnd(clientY: number) {
    const start = handleSwipeStartY.current;
    handleSwipeStartY.current = null;
    if (start === null) return;
    const dy = clientY - start;
    if (dy > SHEET_SWIPE_THRESHOLD) { setSelected(null); setActionMsg(null); }
    else if (dy < -SHEET_SWIPE_THRESHOLD) setSheetExpanded(true);
  }
  const [actionLoading, setActionLoading] = useState(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  // #1189 stage 4 — the services a refused booking said would unlock it.
  const [unlockServiceIds, setUnlockServiceIds] = useState<number[]>([]);
  // #1985: the service chosen, inline in the booking flow.
  const [chosenServiceId, setChosenServiceId] = useState<number | null>(null);
  const [selectionAttempted, setSelectionAttempted] = useState(false);
  const serviceBalances = useServiceBalances(true, selected?.id);
  // #2674 — the family members a family group booking may name.
  const familyRead = useFamilyMembers();
  const [participantIds, setParticipantIds] = useState<number[]>([]);
  // #2850 — whether the booker attends the family booking themselves.
  const [bookerAttends, setBookerAttends] = useState(true);
  const [weeklyHours, setWeeklyHours] = useState<WeeklyShiftDTO[]>([]);
  const [holidays, setHolidays] = useState<HolidayDTO[]>([]);

  useEffect(() => {
    if (appLoading || flagsLoading) return;
    if (!isLinked) { router.replace(`/${locale}`); return; }
    // #4580: the calendar is `calendar.calendar`'s (the key `/me/schedule` is
    // served behind), so a gym whose Calendar module is off sends it Home.
    if (!supportMode && !isFeatureEnabled(featureFlags, 'calendar.calendar')) { router.replace(`/${locale}`); return; }
    // #2 review: the staff `/activity-types` answers a member 403; the member-facing
    // list is `/me/activity-types` (id, name, colour of the active ones).
    apiFetch<ActivityType[]>('/me/activity-types')
      .then(setActivityTypes)
      .catch(() => {});
    apiFetch<Trainer[]>('/me/trainers')
      .then(setTrainers)
      .catch(() => {});
    // #418: Operating Hours & Holidays — greys out closed/out-of-hours slots.
    // Non-fatal if the feature isn't configured/enabled for this gym.
    apiFetch<{ weekly: WeeklyShiftDTO[]; holidays: HolidayDTO[] }>('/me/operating-hours')
      .then(({ weekly, holidays }) => { setWeeklyHours(weekly); setHolidays(holidays); })
      .catch(() => {});
  }, [appLoading, flagsLoading, isLinked, locale, supportMode, featureFlags]);

  // #3926: the location filter offers the member's entitled locations only and
  // starts, once, on their own one (`GET /me/locations`) — never again
  // afterward, so a later change doesn't override the member's own choice.
  const locations = useMemberLocations(!appLoading && isLinked);
  const locationDefault = locations?.default_value ?? '';
  useEffect(() => {
    if (!centerDefaultApplied && locations) {
      setFilterCenterId(locationDefault);
      setCenterDefaultApplied(true);
    }
  }, [locations, centerDefaultApplied]);

  const businessHours = weeklyToBusinessHours(weeklyHours);
  const closedDays = closedWeekdays(weeklyHours);

  // #4608 stage 2: Day and Week open on the business hours of the displayed
  // day(s) ± 1 h, widened for any event outside them (`lib/calendarViewport.ts`).
  // The grid still runs 00:00–24:00, so the member scrolls past the window
  // freely; a refetch that leaves the window unchanged does not scroll back.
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
    // This grid runs in the browser's zone: local days, of whatever length DST makes them.
    const days: GridDay[] = [];
    for (let d = new Date(view.activeStart); d < view.activeEnd;) {
      const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
      days.push({ weekday: d.getDay(), start: d.getTime(), end: next.getTime() });
      d = next;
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
  const filtersActive = (filterCenterId || ALL_LOCATIONS) !== (locationDefault || ALL_LOCATIONS) || !!filterTrainerId || !!filterAtId;

  const fetchEvents = useCallback(
    (info: any, successCb: (events: any[]) => void, failureCb: (err: Error) => void) => {
      const params = new URLSearchParams({ from: info.startStr, to: info.endStr });
      if (filterAtId) params.set('activity_type_id', filterAtId);
      // #3926: always named, so the API bounds the read by the entitled locations.
      params.set('center_id', locationQueryValue(filterCenterId));
      if (filterTrainerId) params.set('trainer_membership_id', filterTrainerId);
      apiFetch<ScheduleSession[]>(`/me/schedule?${params}`)
        .then((sessions) => {
          // #4602: the deep-linked event, once, when this range holds it.
          const pendingId = pendingEventIdRef.current;
          const linked = pendingId === null ? undefined : sessions.find((s) => Number(s.id) === pendingId);
          if (linked) {
            pendingEventIdRef.current = null;
            openSession(linked);
            try {
              const url = new URL(window.location.href);
              url.searchParams.delete(CALENDAR_EVENT_PARAM);
              url.searchParams.delete(CALENDAR_DATE_PARAM);
              window.history.replaceState(window.history.state, '', url.toString());
            } catch {}
          }
          // #4358: the calendar surface as this page resolves it (a Center's
          // own Theme included), for the composite each coloured event shows.
          const surface = calendarHostRef.current
            ? getComputedStyle(calendarHostRef.current).getPropertyValue('--gd-calendar-surface-bg')
            : null;
          successCb([
            // #976: the box takes the *event's* colour, never the member's
            // own booking state. An event with no colour configured gets no
            // inline style at all, so the theme's `calendarEventBackground`
            // /`Border`/`Text` show through (#559 stage 2) — FullCalendar
            // writes these as inline styles, which would otherwise beat it.
            ...sessions.map((s) => {
              const background = eventBackgroundColor(s);
              return {
                id: String(s.id),
                title: s.class_type_name,
                start: s.starts_at,
                end: s.ends_at,
                ...(background
                  ? {
                      backgroundColor: background,
                      borderColor: background,
                      // #4358: scored against the body the member reads it
                      // on — the calendar surface over this colour — never
                      // against the configured colour, which is only the accent.
                      textColor: coloredEventTextColor(background, surface),
                      classNames: ['gd-event-colored'],
                    }
                  : {}),
                extendedProps: s,
              };
            }),
            ...holidayBackgroundEvents(holidays, info.start, info.end),
          ]);
        })
        .catch(failureCb);
    },
    [filterAtId, filterCenterId, filterTrainerId, apiFetch, holidays],
  );

  function refetch() {
    calendarRef.current?.getApi().refetchEvents();
  }

  function openFilterPanel() {
    setPendingCenterId(filterCenterId);
    setPendingTrainerId(filterTrainerId);
    setPendingAtId(filterAtId);
    setShowFilterPanel(true);
  }

  function applyFilters() {
    setFilterCenterId(pendingCenterId);
    setFilterTrainerId(pendingTrainerId);
    setFilterAtId(pendingAtId);
    setShowFilterPanel(false);
  }

  function clearFilters() {
    setPendingCenterId(locationDefault);
    setPendingTrainerId('');
    setPendingAtId('');
    setFilterCenterId(locationDefault);
    setFilterTrainerId('');
    setFilterAtId('');
    setShowFilterPanel(false);
  }

  function handleDateClick(info: any) {
    const api = calendarRef.current?.getApi();
    const viewType = api?.view.type;
    if (viewType === 'dayGridMonth' || viewType === 'timeGridWeek') {
      const dateStr = info.dateStr.slice(0, 10);
      if (lastClickDateRef.current === dateStr && dblClickTimerRef.current !== null) {
        clearTimeout(dblClickTimerRef.current);
        dblClickTimerRef.current = null;
        lastClickDateRef.current = null;
        api?.changeView('timeGridDay', info.date);
      } else {
        if (dblClickTimerRef.current !== null) clearTimeout(dblClickTimerRef.current);
        lastClickDateRef.current = dateStr;
        dblClickTimerRef.current = setTimeout(() => {
          dblClickTimerRef.current = null;
          lastClickDateRef.current = null;
        }, 300);
      }
    }
  }

  // #2587 — the accepted services with the member's balance, shown inline.
  const serviceChoiceList = useMemo(
    () => (selected && !selected.my_booking_status ? serviceChoices(selected.professional_services, serviceBalances) : []),
    [selected, serviceBalances],
  );
  useEffect(() => {
    if (chosenServiceId == null) setChosenServiceId(defaultChoice(serviceChoiceList));
  }, [serviceChoiceList]);
  // #2674 §1/§2 — a qualifying service shows the selection, seeded again whenever
  // the event or its service changes.
  const groupService = useMemo(() => {
    if (!selected || selected.my_booking_status) return null;
    return groupServiceOf(selected.professional_services, chosenServiceId);
  }, [selected, chosenServiceId]);
  const groupLimit = groupService ? groupLimits(groupService) : null;
  useEffect(() => {
    setBookerAttends(true);
    if (!groupService || !familyRead) { setParticipantIds([]); return; }
    setParticipantIds(initialParticipants(familyRead.member_id, familyRead.members, groupLimits(groupService).max));
  }, [groupService, familyRead]);
  const groupInvalid = !!groupLimit && (!familyRead || !participantsValid(participantIds, groupLimit.min, groupLimit.max, bookerAttends));

  function openSession(session: ScheduleSession) {
    setActionMsg(null);
    setUnlockServiceIds([]);
    setChosenServiceId(null);
    setSelectionAttempted(false);
    setSelected(session);
  }

  function handleEventClick(info: any) {
    // #4608: the Day view's thumbnail opens the same sheet, its image already large.
    if ((info.jsEvent?.target as Element | null)?.closest?.('[data-event-thumbnail]')) {
      info.jsEvent.preventDefault();
      expandImageOnOpenRef.current = true;
    }
    openSession(info.event.extendedProps as ScheduleSession);
  }

  async function book() {
    if (!selected) return;
    if (selectionMissing(serviceChoiceList, chosenServiceId)) {
      // #2587 §3 — nothing is booked or spent; the line above the button says why.
      setSelectionAttempted(true);
      return;
    }
    if (groupInvalid) return; // the participant picker already says why (ticket 2674 §4)
    setActionLoading(true);
    setActionMsg(null);
    try {
      await apiFetch('/me/bookings', {
        method: 'POST',
        body: JSON.stringify({
          class_session_id: selected.id,
          // #2851: the family selection names its service, the one the picker was shown for.
          ...(chosenServiceId != null ? { professional_service_id: chosenServiceId }
            : groupService ? { professional_service_id: groupService.id } : {}),
          ...(groupService ? { participant_member_ids: participantIds, booker_attends: bookerAttends } : {}),
        }),
      });
      refetch();
      setSelected(null);
    } catch (e: any) {
      const options = selectableServices(e);
      if (options.length > 0) {
        setActionMsg(t('select_service_prompt'));
        return;
      }
      setUnlockServiceIds(requiredServiceIds(e));
      const names = requiredServiceNames(e);
      setActionMsg(names.length ? t('service_required_message', { services: names.join(', ') })
        : e?.code === 'no_available_balance' ? t('no_available_balance')
        : (e.message ?? t('error_generic')));
    } finally { setActionLoading(false); }
  }

  async function cancelBooking() {
    if (!selected?.my_booking_id) return;
    setActionLoading(true);
    setActionMsg(null);
    try {
      await apiFetch(`/me/bookings/${selected.my_booking_id}`, { method: 'DELETE' });
      refetch();
      setSelected(null);
    } catch (e: any) {
      setActionMsg(e.message ?? t('error_generic'));
    } finally { setActionLoading(false); }
  }

  async function requestSharedTraining() {
    if (!selected) return;
    setActionLoading(true);
    setActionMsg(null);
    try {
      await apiFetch('/me/shared-training-requests', {
        method: 'POST',
        body: JSON.stringify({ class_session_id: selected.id }),
      });
      refetch();
      setSelected(null);
    } catch (e: any) {
      setActionMsg(e.message ?? t('error_generic'));
    } finally { setActionLoading(false); }
  }

  async function cancelSharedRequest() {
    if (!selected?.my_shared_request_id) return;
    setActionLoading(true);
    setActionMsg(null);
    try {
      await apiFetch(`/me/shared-training-requests/${selected.my_shared_request_id}`, { method: 'DELETE' });
      refetch();
      setSelected(null);
    } catch (e: any) {
      setActionMsg(e.message ?? t('error_generic'));
    } finally { setActionLoading(false); }
  }

  if (appLoading) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100dvh', boxSizing: 'border-box' }}>
      {/* Filter bar */}
      <div style={{ padding: '8px 12px', borderBottom: `1px solid ${memberTheme.separator}`, display: 'flex', gap: 8, flexShrink: 0 }}>
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <button
            onClick={() => (showFilterPanel ? setShowFilterPanel(false) : openFilterPanel())}
            style={{
              padding: '4px 12px', borderRadius: 8, fontSize: 12, cursor: 'pointer',
              border: `1px solid ${memberTheme.inputBorder}`,
              // #983 §5 — a control in the Calendar's own filter bar takes the
              // Calendar Buttons Colour, the setting FullCalendar's navigation
              // buttons already follow. It borrowed `--gd-sidebar-selected-bg`
              // until this ticket: the *Admin sidebar's* colour, which no
              // Members App setting can move.
              background: filtersActive ? memberTheme.calendarButton : 'transparent',
              color:      filtersActive ? memberTheme.calendarButtonText : 'inherit',
              whiteSpace: 'nowrap', display: 'flex', alignItems: 'center', gap: 5,
            }}
          >
            {t('filter_button')}
            {filtersActive && (
              <span style={{
                display: 'inline-block', width: 6, height: 6, borderRadius: '50%',
                background: memberTheme.statusWarning,
              }} />
            )}
          </button>

          {showFilterPanel && (
            <div
              style={{
                position: 'absolute', top: 'calc(100% + 6px)', left: 0, zIndex: 70,
                // #833 §7 — a window layered above the Calendar takes the
                // Calendar Modal Background, never the Calendar Background.
                width: 240, background: memberTheme.calendarModalBackground, borderRadius: 10,
                border: `1px solid ${memberTheme.cardBorderColor}`, boxShadow: '0 8px 24px rgba(0,0,0,0.15)',
                padding: 14, display: 'flex', flexDirection: 'column', gap: 10,
              }}
            >
              <div>
                <div style={{ fontSize: 11, fontWeight: 700, color: memberTheme.textMuted, textTransform: 'uppercase', marginBottom: 4 }}>
                  {tRoot('member_locations.label')}
                </div>
                <select
                  value={pendingCenterId || ALL_LOCATIONS}
                  onChange={(e) => setPendingCenterId(e.target.value)}
                  style={{ ...modalInputStyle }}
                >
                  {locationSelectOptions(locations).map((o) => (
                    <option key={o.value} value={o.value}>{tRoot(`member_locations.${o.label.key}`, o.label.values)}</option>
                  ))}
                </select>
              </div>

              <div>
                <div style={{ fontSize: 11, fontWeight: 700, color: memberTheme.textMuted, textTransform: 'uppercase', marginBottom: 4 }}>
                  {t('filter_trainer_label')}
                </div>
                <select
                  value={pendingTrainerId}
                  onChange={(e) => setPendingTrainerId(e.target.value)}
                  style={{ ...modalInputStyle }}
                >
                  <option value="">{t('filter_all_trainers')}</option>
                  {trainers.map((tr) => (
                    <option key={tr.id} value={tr.id}>{tr.name}</option>
                  ))}
                </select>
              </div>

              <div>
                <div style={{ fontSize: 11, fontWeight: 700, color: memberTheme.textMuted, textTransform: 'uppercase', marginBottom: 4 }}>
                  {t('filter_activity_label')}
                </div>
                {/* #1740 — one compact dropdown; the API list (`/me/activity-types`)
                    already holds active activities only. */}
                <select
                  value={pendingAtId}
                  onChange={(e) => setPendingAtId(e.target.value)}
                  style={{ ...modalInputStyle }}
                >
                  <option value="">{t('filter_all')}</option>
                  {activityTypes.map((at) => (
                    <option key={at.id} value={String(at.id)}>{at.name}</option>
                  ))}
                </select>
              </div>

              <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                <button
                  onClick={applyFilters}
                  style={{ ...primaryButtonStyle, flex: 1, padding: '6px 10px', borderRadius: 6, background: memberTheme.calendarButton, color: memberTheme.calendarButtonText, fontSize: 12, fontWeight: 600 }}
                >
                  {t('filter_apply')}
                </button>
                <button
                  onClick={clearFilters}
                  style={{ ...secondaryButtonStyle, flex: 1, padding: '6px 10px', borderRadius: 6, fontSize: 12 }}
                >
                  {t('filter_clear')}
                </button>
              </div>
            </div>
          )}
        </div>
        {(() => {
          // #3926: the chosen location is always named — a center, Online or every location.
          const chosen = chosenLocationLabel(locations, filterCenterId || ALL_LOCATIONS);
          return chosen ? (
            <span style={{ alignSelf: 'center', fontSize: 12, color: memberTheme.textMuted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 }}>
              {tRoot('member_locations.showing', { location: tRoot(`member_locations.${chosen.key}`, chosen.values) })}
            </span>
          ) : null;
        })()}
      </div>

      {/* Calendar — `gd-calendar` scopes the theme's Calendar tokens to
          FullCalendar (#559 stage 2); see CalendarThemeStyles. */}
      <div
        ref={calendarHostRef}
        className="gd-calendar"
        style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}
        onTouchStart={handlePeriodSwipeStart}
        onTouchEnd={handlePeriodSwipeEnd}
        onTouchCancel={() => { periodSwipeStart.current = null; }}
      >
        <CalendarThemeStyles />
        <FullCalendar
          ref={calendarRef}
          plugins={[dayGridPlugin, timeGridPlugin, interactionPlugin]}
          initialView="timeGridDay"
          // #4602: an alert's link opens the Calendar on its event's day.
          initialDate={deepLink?.date ?? undefined}
          // #1622 — the page's own language (the first URL segment, which the
          // stored profile language drives, #1039) names months, weekdays and the
          // toolbar buttons; the gym's Time & Localization settings (#1246) decide
          // the first weekday and the 12h/24h clock. Display only: event
          // timestamps and the browser-zone grid are untouched.
          locales={[esLocale, caLocale]}
          locale={locale}
          firstDay={gymFormat.first_day_of_week}
          slotLabelFormat={{ hour: '2-digit', minute: '2-digit', hour12: gymFormat.time_format === '12h' }}
          eventTimeFormat={{ hour: '2-digit', minute: '2-digit', hour12: gymFormat.time_format === '12h' }}
          eventDisplay="block"
          headerToolbar={{ left: 'prev,next today', center: 'title', right: 'dayGridMonth,timeGridWeek,timeGridDay' }}
          height="100%"
          events={fetchEvents}
          businessHours={businessHours}
          datesSet={applyViewport}
          eventsSet={applyViewport}
          dayHeaderClassNames={(arg: any) => closedDayClassNames(closedDays, arg.date)}
          dayCellClassNames={(arg: any) => closedDayClassNames(closedDays, arg.date)}
          eventClick={handleEventClick}
          dateClick={handleDateClick}
          eventContent={(arg: any) => {
            const s = arg.event.extendedProps as ScheduleSession;
            // #976: the member's own relationship with the event, as text.
            // `null` is the answer for a member who never booked it — a past
            // class they skipped is just a past class, and the slot's own
            // operational state is none of their business.
            const statusLine = memberEventStatusLine(s);
            // #981 §1 — the trainer *and* the space, in the Day and Week
            // views only. Every other view keeps the trainer-alone line it
            // has always shown: a month cell is a few pixels tall and the
            // ticket's scope is the two time-grid views.
            const timeGridView = arg.view.type === 'timeGridDay' || arg.view.type === 'timeGridWeek';
            // #4373: each fact wears the My Next Bookings icon beside it, and
            // a missing one draws neither text nor icon.
            const metaItems = memberEventMetaItems(s, { trainerOnly: !timeGridView });
            const body = (
              <div style={{ padding: '1px 3px', fontSize: 11, overflow: 'hidden', cursor: 'pointer' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 3, fontWeight: 600, overflow: 'hidden', whiteSpace: 'nowrap' }}>
                  {s.professional_service && (
                    <span
                      title={tRoot('member_schedule.professional_service_required')}
                      aria-label={tRoot('member_schedule.professional_service_required')}
                      role="img"
                      style={{ display: 'inline-flex', flexShrink: 0 }}
                    >
                      <ActivityMetaIcon name="service" size={11} />
                    </span>
                  )}
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{arg.event.title}</span>
                </div>
                {metaItems.length > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 3, opacity: 0.85, overflow: 'hidden', whiteSpace: 'nowrap' }}>
                    {metaItems.map((item, i) => (
                      <span
                        key={item.icon}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 2, minWidth: 0, flexShrink: i === metaItems.length - 1 ? 1 : 0, overflow: 'hidden', marginLeft: i > 0 ? 3 : 0 }}
                      >
                        <ActivityMetaIcon name={item.icon} size={11} />
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>{item.text}</span>
                      </span>
                    ))}
                  </div>
                )}
                <div style={{ opacity: 0.85, display: 'flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap', overflow: 'hidden' }}>
                  {/* #2903: a Professional Service event reads each service's own places, never the Activity's. */}
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>
                  {memberEventOccupancy(s)
                    .map((o) => {
                      const count = t('occupancy_count', { booked: o.booked, capacity: o.capacity });
                      return o.name ? `${o.name} ${count}` : count;
                    })
                    .join(MEMBER_META_SEPARATOR)}
                  </span>
                  {/* #4879: the Day view only — a week column or a month cell is narrower than five flames. */}
                  {arg.view.type === 'timeGridDay' && eventIntensityLevel(s.intensity_level) !== null && (
                    <IntensityFlames level={s.intensity_level} label={tRoot('event_intensity.value', { level: s.intensity_level! })} size={11} />
                  )}
                </div>
                {statusLine && (
                  <div style={{ marginTop: 1, overflow: 'hidden' }}>
                    <span style={EVENT_STATUS_CHIP_STYLE}>
                      {t(statusLine.key, statusLine.values)}
                    </span>
                  </div>
                )}
              </div>
            );
            // #4608: the Day view's circular thumbnail, left of the event — the
            // event's own image over its Activity's (`class_type_image_url`, the
            // API's COALESCE); none at all when neither has one. A click on it
            // opens the event's sheet with the image large (`handleEventClick`).
            const thumbnailUrl = arg.view.type === 'timeGridDay' ? s.class_type_image_url?.trim() || null : null;
            if (!thumbnailUrl) return body;
            return (
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 4, overflow: 'hidden', height: '100%' }}>
                <span
                  data-event-thumbnail=""
                  role="img"
                  aria-label={s.class_type_name}
                  style={{ flexShrink: 0, margin: '2px 0 0 2px', width: 26, height: 26, borderRadius: '50%', overflow: 'hidden', cursor: 'zoom-in', background: memberTheme.surface, boxShadow: `0 0 0 1px ${memberTheme.separator}` }}
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={thumbnailUrl}
                    alt=""
                    draggable={false}
                    onError={(ev) => { (ev.currentTarget.parentElement as HTMLElement).style.display = 'none'; }}
                    style={{ display: 'block', width: '100%', height: '100%', objectFit: 'cover' }}
                  />
                </span>
                <div style={{ minWidth: 0, flex: 1 }}>{body}</div>
              </div>
            );
          }}
        />
      </div>

      {/* Bottom-sheet action panel */}
      {selected && (
        <div
          onClick={() => { setSelected(null); setActionMsg(null); }}
          style={{
            position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 60,
            display: 'flex', alignItems: 'flex-end',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              // #833 §7 — the event window's own surface setting. It used to
              // borrow the Admin sidebar's colour, which was never its own.
              width: '100%', background: memberTheme.calendarModalBackground,
              color: memberTheme.text,
              borderRadius: '16px 16px 0 0', padding: '20px 16px',
              maxHeight: '90vh', overflowY: 'auto',
              boxShadow: '0 -4px 20px rgba(0,0,0,0.15)',
            }}
          >
            {/* #1746 — the handle is the swipe target: down closes, up expands. */}
            <div
              data-testid="sheet-handle"
              onPointerDown={(e) => { handleSwipeStartY.current = e.clientY; e.currentTarget.setPointerCapture?.(e.pointerId); }}
              onPointerUp={(e) => handleSwipeEnd(e.clientY)}
              onPointerCancel={() => { handleSwipeStartY.current = null; }}
              style={{ padding: '4px 0 16px', margin: '-4px 0 0', touchAction: 'none', cursor: 'grab' }}
            >
              <div style={{ width: 36, height: 4, background: memberTheme.inputBorder, borderRadius: 2, margin: '0 auto' }} />
            </div>
            {selected.class_type_image_url && (
              <button
                type="button"
                onClick={() => setImageExpanded((v) => !v)}
                aria-label={selected.class_type_name}
                aria-expanded={imageExpanded}
                style={{ display: 'block', width: '100%', padding: 0, margin: '0 0 12px', border: 'none', background: 'none', cursor: 'pointer' }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={selected.class_type_image_url}
                  alt=""
                  style={{
                    display: 'block', width: '100%', borderRadius: 8,
                    ...(imageExpanded
                      ? { height: 'auto', maxHeight: '70vh', objectFit: 'contain' as const }
                      : { maxHeight: 540, aspectRatio: '1 / 1', objectFit: 'cover' as const }),
                  }}
                />
              </button>
            )}
            <h3 style={{ margin: '0 0 4px', fontSize: 16, color: memberTheme.title3, fontFamily: memberTheme.title3Font }}>{selected.class_type_name}</h3>
            <p style={{ margin: '0 0 6px', fontSize: 13, color: memberTheme.textMuted }}>
              {/* #4625 — start and end, the end being the occurrence's own `ends_at` (no buffer). */}
              {formatGymDateTimeRange(selected.starts_at, selected.ends_at, eventFormat)}
            </p>
            {([
              ['center', selected.center_name],
              // #3742: an Online event names no Space; it says where it is held instead.
              ['space', selected.location_type === 'online' ? tRoot('member_schedule.location_online') : selected.space_name],
              ['trainer', selected.trainer_name],
            ] as const).map(([icon, value]) => (value && value.trim() ? (
              <p key={icon} style={{ margin: '0 0 2px', fontSize: 13, color: memberTheme.textMuted, display: 'flex', alignItems: 'center', gap: 6 }}>
                <ActivityMetaIcon name={icon} />
                <span>{value.trim()}</span>
              </p>
            ) : null))}
            {eventIntensityLevel(selected.intensity_level) !== null && (
              <p style={{ margin: '0 0 2px', fontSize: 13, color: memberTheme.textMuted, display: 'flex', alignItems: 'center', gap: 6 }}>
                <IntensityFlames level={selected.intensity_level} label={tRoot('event_intensity.value', { level: selected.intensity_level! })} showValue />
              </p>
            )}
            {(selected.event_description ?? selected.class_type_description)?.trim() && (
              <p
                style={{
                  margin: '6px 0 0', fontSize: 13, color: memberTheme.textSecondary,
                  ...(sheetExpanded
                    ? { whiteSpace: 'pre-wrap' as const, overflowWrap: 'anywhere' as const }
                    : { display: '-webkit-box', WebkitLineClamp: 1, WebkitBoxOrient: 'vertical' as const, overflow: 'hidden' }),
                }}
              >
                {(selected.event_description ?? selected.class_type_description)?.trim()}
              </p>
            )}

            {/* #503 stage 7: the three-badge breakdown agreed on the issue thread —
                lifecycle status, occupancy status (+ aggregate count), and waitlist
                (aggregate count only; never member identities), each independent. */}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, margin: '8px 0 12px' }}>
              <span style={statusPillStyle(eventStatusChip(selected.status).tone)}>{t(eventStatusChip(selected.status).key)}</span>
              {memberStatusChip(selected) && (
                <span style={statusPillStyle(memberStatusChip(selected)!.tone)}>{t(memberStatusChip(selected)!.key)}</span>
              )}
              <span style={badgeStyle(OCCUPANCY_BADGE_COLORS[selected.occupancy_status])}>
                {t(`occupancy_${selected.occupancy_status}`)}{(selected.professional_services?.length ?? 0) === 0 && ` · ${t('occupancy_count', { booked: selected.booked_count, capacity: selected.effective_capacity })}`}
              </span>
              {selected.waitlist_status !== 'disabled' && (
                <span style={badgeStyle(memberTheme.primaryButton)}>
                  {t(`waitlist_${selected.waitlist_status}`)}
                  {selected.waitlist_count > 0 ? ` · ${t('waitlist_count', { count: selected.waitlist_count })}` : ''}
                </span>
              )}
            </div>

            {(selected.my_attendance_status === 'present' || selected.my_attendance_status === 'absent') && (
              <p style={{ fontSize: 13, color: memberTheme.textSecondary, margin: '0 0 12px' }}>
                {t('my_attendance')}: <strong>{t(`my_attendance_${selected.my_attendance_status}`)}</strong>
              </p>
            )}

            {actionMsg && (
              <p style={{ color: memberTheme.statusError, fontSize: 13, marginBottom: 12 }}>{actionMsg}</p>
            )}
            <EventServicesList
              services={selected.professional_services}
              bookedId={selected.my_booking_status ? (selected.my_professional_service_id ?? null) : null}
              choose={serviceChoiceList.length > 0 ? { choices: serviceChoiceList, chosenId: chosenServiceId, onChoose: (id) => { setChosenServiceId(id); setSelectionAttempted(false); } } : null}
            />
            {groupService && groupLimit && familyRead && (
              <FamilyParticipantsPicker
                bookerId={familyRead.member_id}
                family={familyRead.members}
                partnerIds={participantIds}
                self={bookerAttends}
                min={groupLimit.min}
                max={groupLimit.max}
                onChange={setParticipantIds}
                onSelfChange={setBookerAttends}
              />
            )}
            {unlockServiceIds.length > 0 && bookingAction(serviceChoiceList, chosenServiceId) !== 'buy' && (
              <button
                onClick={() => router.push(`/${locale}${productsPathForServices(unlockServiceIds)}`)}
                style={{ ...actionBtn(), marginBottom: 12 }}
              >
                {t('buy_sessions_cta')}
              </button>
            )}

            {selectionAttempted && selectionMissing(serviceChoiceList, chosenServiceId) && (
              <p role="alert" style={{ color: memberTheme.statusError, fontSize: 13, margin: '0 0 8px' }}>{t('select_service_validation')}</p>
            )}
            {/* #2605 §3 / #2848: no unit to book — the explanation stands where the action was. */}
            {selected.availability_state === 'AVAILABLE' && bookingAction(serviceChoiceList, chosenServiceId) === 'buy' && (
              <p role="alert" style={{ color: memberTheme.statusError, fontSize: 13, margin: '0 0 8px' }}>
                {t(zeroBalanceReason(serviceChoiceList, chosenServiceId) === 'all_booked' ? 'no_available_balance' : 'no_balance')}
              </p>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {selected.availability_state === 'AVAILABLE' && bookingAction(serviceChoiceList, chosenServiceId) === 'buy' && (
                /* #2848 §2/§3: Buy replaces Book and opens the Add Product catalogue narrowed to these services. */
                <button onClick={() => router.push(`/${locale}${productsPathForServices(buyServiceIds(serviceChoiceList, chosenServiceId))}`)} style={actionBtn()}>
                  {t('action_buy')}
                </button>
              )}
              {selected.availability_state === 'AVAILABLE' && bookingAction(serviceChoiceList, chosenServiceId) === 'book' && (
                <button onClick={book} disabled={actionLoading || groupInvalid} style={actionBtn()}>
                  {t('action_book')}
                </button>
              )}
              {(selected.availability_state === 'WAITLIST_AVAILABLE') && (
                <button onClick={book} disabled={actionLoading} style={actionBtn()}>
                  {t('action_join_waitlist')}
                </button>
              )}
              {selected.availability_state === 'BOOKED_BY_MEMBER' && selected.can_cancel && (
                <button onClick={() => setConfirmCancelOpen(true)} disabled={actionLoading} style={actionBtn(secondaryButtonStyle)}>
                  {t('action_cancel_booking')}
                </button>
              )}
              {selected.availability_state === 'BOOKED_BY_MEMBER' && cancellationNoticeKey(selected) && (
                /* #1162 §5 — the explanation stands where the action was. */
                <div style={{ ...noticeStyle('warning'), fontSize: 13 }}>
                  <strong>{tRoot(CANCELLATION_NOTICE_TITLE_KEY)}</strong> {tRoot(cancellationNoticeKey(selected)!)}
                </div>
              )}
              {selected.availability_state === 'WAITLISTED_BY_MEMBER' && selected.can_cancel && (
                <button onClick={cancelBooking} disabled={actionLoading} style={actionBtn(destructiveButtonStyle)}>
                  {t('action_leave_waitlist')}
                </button>
              )}
              {selected.availability_state === 'SHARED_REQUEST_AVAILABLE' && (
                <button onClick={requestSharedTraining} disabled={actionLoading} style={actionBtn()}>
                  {t('action_request_shared')}
                </button>
              )}
              {selected.availability_state === 'SHARED_REQUESTED_BY_MEMBER' && (
                <>
                  <p style={{ margin: 0, fontSize: 13, color: memberTheme.textMuted }}>
                    {t('shared_request_status', { status: selected.my_shared_request_status ?? '' })}
                  </p>
                  {selected.my_shared_request_status === 'pending' && (
                    <button onClick={cancelSharedRequest} disabled={actionLoading} style={actionBtn(destructiveButtonStyle)}>
                      {t('action_cancel_shared_request')}
                    </button>
                  )}
                </>
              )}
              <button
                onClick={() => { setSelected(null); setActionMsg(null); }}
                style={actionBtn(secondaryButtonStyle)}
              >
                {t('action_close')}
              </button>
            </div>
          </div>
        </div>
      )}
      {confirmCancelOpen && (
        <CancelBookingConfirmDialog
          busy={actionLoading}
          familyBooking={!!selected && isFamilyOnlyBooking(selected.professional_services, selected.my_professional_service_id)}
          onClose={() => setConfirmCancelOpen(false)}
          onConfirm={async () => {
            await cancelBooking();
            setConfirmCancelOpen(false);
          }}
        />
      )}
    </div>
  );
}

/** #1746 — minimum vertical travel (px) for a handle swipe to count. */
const SHEET_SWIPE_THRESHOLD = 40;

const OCCUPANCY_BADGE_COLORS: Record<OccupancyStatus, string> = {
  available:       memberTheme.statusInfo,
  few_spots_left:  memberTheme.statusWarning,
  full:            memberTheme.statusError,
  unavailable:     memberTheme.textMuted,
};

/**
 * #833 §7 — a text input or dropdown inside the Calendar's event window. Its
 * background is the Calendar Modal Input Background setting (inheriting from
 * the Admin Input Background), deliberately not the Calendar Background.
 */
const modalInputStyle: React.CSSProperties = {
  width: '100%', padding: '6px 8px', borderRadius: 6, fontSize: 13,
  border: `1px solid ${memberTheme.inputBorder}`,
  background: memberTheme.calendarModalInputBackground,
  color: 'inherit',
};

/**
 * A filled badge in the event window. The foreground is the calendar's own
 * button text — the token already guaranteed to read against a filled surface —
 * rather than a white nobody can theme.
 */
function badgeStyle(bg: string): React.CSSProperties {
  return {
    display: 'inline-block', padding: '3px 9px', borderRadius: 12,
    fontSize: 11.5, fontWeight: 600, background: bg, color: memberTheme.calendarButtonText,
  };
}

/**
 * #1670 — every action in the event window takes its look from the shared
 * theme styles (primary, secondary or destructive); only the geometry is local.
 */
function actionBtn(base: React.CSSProperties = primaryButtonStyle): React.CSSProperties {
  return { ...base, padding: '12px', fontWeight: 600, fontSize: 15, width: '100%' };
}
