'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDate, formatGymTime } from '@/lib/gymFormat';
import { gymWallIso } from '@/lib/gymZoneTime';
import { calendarEventOnDateHref } from '@/lib/homeDashboard';
import type { ListSort } from '@/lib/listSort';
import { DataTable, type Column } from '@/components/DataTable';
import { StatusBadge } from '@/components/StatusBadge';
import { CalendarIcon } from '@/components/icons/NavIcons';
import { cardMutedTextStyle, cardSectionLabelStyle, formErrorStyle, secondaryBtnSmall } from '@/components/formChrome';
import { FilterBar, FilterField, filterButtonStyle, filterControlStyle } from '@/components/FilterBar';
import {
  DEFAULT_PAST_SORT, DEFAULT_UPCOMING_SORT, EMPTY_PAST_BOOKING_FILTERS, bookingLocation, bookingStatusKey,
  bookingStatusTone, defaultPastRange, eventCancelled, hasPastBookingFilters, nextBookingSort,
  pastBookingsPageCount, pastBookingsQuery, pastRangeInvalid, pastStatusFilterKey, upcomingBookingsQuery,
  bookingBeneficiaryNames, type MemberBooking, type MemberBookingSortKey, type MemberUpcomingBookingsResponse, type PastBookingFilters,
  type PastBookingOption, type PastBookingRange, type PastBookingsPage,
} from './bookingsTabView';
import { MemberBookingsOverview } from './MemberBookingsOverview';

/**
 * #2720 — the Member card's **Bookings** tab. Read-only: the member's bookings
 * as `GET /members/:id/bookings` splits them, Upcoming (nearest first) above
 * Past (most recent first). Nothing is decided here.
 *
 * #2731 — Past is a collapsed *Past Events* section, read from
 * `GET /members/:id/bookings/past` only once it is first opened, filtered and
 * paginated (100 per page) by the API; collapsing it keeps the page loaded.
 *
 * #4217 stage 1 — both tables show the same columns (Event, Date, Time,
 * Status as a chip, Location, Trainer, Professional Service) under the
 * standard sortable headers (the API orders the rows); a row of either table
 * (#4818) opens its own occurrence in the Calendar; Past Events adds a From / To date range,
 * the last 60 days on the gym's clock until Staff change it.
 *
 * #4217 stage 2 — the tab opens with `MemberBookingsOverview`: the weekly
 * booked / attended chart and the Top 10 activities by attendance.
 *
 * #4598 — `schedule` (the card's Professional Services Schedule section) renders
 * between that overview and Upcoming Bookings, and Upcoming adds a Beneficiaries
 * column: the API's `beneficiaries` of each booking, one name per line.
 */
export function MemberBookings({ memberId, schedule }: { memberId: number | string; schedule?: ReactNode }) {
  const t = useTranslations();
  const { apiFetch } = useApiClient();
  const gym = useGymFormatSettings();
  const [data, setData] = useState<MemberUpcomingBookingsResponse | null>(null);
  const [failed, setFailed] = useState(false);

  // #2731 — Past Events: collapsed and not fetched until first opened.
  const [pastOpen, setPastOpen] = useState(false);
  const [filters, setFilters] = useState<PastBookingFilters>(EMPTY_PAST_BOOKING_FILTERS);
  const [page, setPage] = useState(1);
  const locale = useLocale();
  // #4217 — today on the gym's clock, so the default range is the gym's last 60 days.
  const todayInGym = () => gymWallIso(new Date(), gym.time_zone).slice(0, 10) || new Date().toISOString().slice(0, 10);
  const [range, setRange] = useState<PastBookingRange>(() => defaultPastRange(todayInGym()));
  // Whether Staff changed the range in this view; until then a late gym time zone re-seeds the default.
  const rangeTouched = useRef(false);
  const [upcomingSort, setUpcomingSort] = useState<ListSort<MemberBookingSortKey>>(DEFAULT_UPCOMING_SORT);
  const [pastSort, setPastSort] = useState<ListSort<MemberBookingSortKey>>(DEFAULT_PAST_SORT);
  const [past, setPast] = useState<PastBookingsPage | null>(null);
  const [pastLoading, setPastLoading] = useState(false);
  const [pastFailed, setPastFailed] = useState(false);
  const pastRequest = useRef(0);

  useEffect(() => {
    let live = true;
    apiFetch<MemberUpcomingBookingsResponse>(`/members/${memberId}/bookings?${upcomingBookingsQuery(upcomingSort)}`)
      .then((r) => { if (live) { setData(r); setFailed(false); } })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberId, upcomingSort]);

  useEffect(() => {
    setPastOpen(false);
    setPast(null);
    setFilters(EMPTY_PAST_BOOKING_FILTERS);
    setPage(1);
    setPastSort(DEFAULT_PAST_SORT);
    rangeTouched.current = false;
    setRange(defaultPastRange(todayInGym()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberId]);

  // The gym's settings arrive after the first render: re-seed the default on its
  // zone unless Staff already chose a range or the history is already loaded.
  useEffect(() => {
    if (rangeTouched.current || past !== null || pastLoading) return;
    setRange(defaultPastRange(todayInGym()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gym.time_zone]);

  function loadPast(
    nextFilters: PastBookingFilters,
    nextPage: number,
    nextRange: PastBookingRange = range,
    nextSort: ListSort<MemberBookingSortKey> = pastSort,
  ) {
    if (pastRangeInvalid(nextRange)) return;
    const seq = ++pastRequest.current;
    setPastLoading(true);
    apiFetch<PastBookingsPage>(`/members/${memberId}/bookings/past?${pastBookingsQuery(nextFilters, nextPage, nextRange, nextSort)}`)
      .then((r) => { if (seq === pastRequest.current) { setPast(r); setPastFailed(false); } })
      .catch(() => { if (seq === pastRequest.current) setPastFailed(true); })
      .finally(() => { if (seq === pastRequest.current) setPastLoading(false); });
  }

  function togglePast() {
    const opening = !pastOpen;
    setPastOpen(opening);
    if (opening && past === null && !pastLoading) loadPast(filters, page);
  }

  function changeFilter(key: keyof PastBookingFilters, value: string) {
    const next = { ...filters, [key]: value };
    setFilters(next);
    setPage(1);
    loadPast(next, 1);
  }

  function clearFilters() {
    setFilters(EMPTY_PAST_BOOKING_FILTERS);
    setPage(1);
    loadPast(EMPTY_PAST_BOOKING_FILTERS, 1);
  }

  function goToPage(next: number) {
    setPage(next);
    loadPast(filters, next);
  }

  function changeRange(key: keyof PastBookingRange, value: string) {
    rangeTouched.current = true;
    const next = { ...range, [key]: value };
    setRange(next);
    setPage(1);
    loadPast(filters, 1, next);
  }

  function sortPast(key: string) {
    const next = nextBookingSort(pastSort, key);
    setPastSort(next);
    setPage(1);
    loadPast(filters, 1, range, next);
  }

  function sortUpcoming(key: string) {
    setUpcomingSort((current) => nextBookingSort(current, key));
  }

  const columns: Column<MemberBooking>[] = [
    {
      header: t('members.bookings_col_event'),
      sortKey: 'event',
      mobile: 'name',
      render: (b) => b.event_name || '—',
      title: (b) => b.event_name ?? undefined,
    },
    { header: t('members.bookings_col_date'), sortKey: 'date', mobile: 'secondary', render: (b) => formatGymDate(b.starts_at, gym) },
    {
      header: t('members.bookings_col_time'),
      sortKey: 'time',
      mobile: 'secondary',
      render: (b) => b.ends_at
        ? `${formatGymTime(b.starts_at, gym)} – ${formatGymTime(b.ends_at, gym)}`
        : formatGymTime(b.starts_at, gym),
    },
    {
      header: t('members.bookings_col_status'),
      sortKey: 'status',
      mobile: 'keep',
      render: (b) => (
        <span>
          <StatusBadge
            status={bookingStatusTone(b)}
            label={`${t(bookingStatusKey(b))}${b.status === 'waitlisted' && b.waitlist_position != null ? ` #${b.waitlist_position}` : ''}`}
          />
          {eventCancelled(b) && <span style={cardMutedTextStyle}> · {t('members.booking_event_cancelled')}</span>}
        </span>
      ),
    },
    { header: t('members.bookings_col_location'), sortKey: 'location', mobile: 'secondary', render: (b) => bookingLocation(b) ?? '—' },
    { header: t('members.bookings_col_trainer'), sortKey: 'trainer', mobile: 'secondary', render: (b) => b.trainer_name || '—' },
    // #2731 §4 / #4217 §4 — both tables show the booking's own Professional Service.
    {
      header: t('members.bookings_col_professional_service'),
      sortKey: 'professional_service',
      mobile: 'secondary',
      render: (b) => b.professional_service_name || '—',
    },
  ];
  // #4217 §4 / #4818 — a row of either table opens its own occurrence in the Calendar (`?session=<id>&date=<gym-local day>`, #4209's link).
  const calendarColumn: Column<MemberBooking> = {
    key: 'actions',
    header: '',
    width: 48,
    mobile: 'actions',
    render: (b) => (b.calendar_event_id ? (
      <Link
        href={calendarEventOnDateHref(b.calendar_event_id, gymWallIso(b.starts_at, gym.time_zone).slice(0, 10), locale)}
        style={{ ...secondaryBtnSmall, display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}
        title={t('members.bookings_open_calendar')}
        aria-label={t('members.bookings_open_calendar')}
        data-testid={`member-booking-calendar-${b.id}`}
      >
        <CalendarIcon size={16} />
      </Link>
    ) : null),
  };
  // #4598 — Upcoming only: who each booking is for, one name per line, as the API lists them.
  const beneficiariesColumn: Column<MemberBooking> = {
    key: 'beneficiaries',
    header: t('members.bookings_col_beneficiaries'),
    mobile: 'secondary',
    render: (b) => {
      const names = bookingBeneficiaryNames(b);
      if (names.length === 0) return '—';
      return (
        <span style={{ display: 'flex', flexDirection: 'column' }} data-testid={`member-booking-beneficiaries-${b.id}`}>
          {names.map((name, i) => <span key={i}>{name}</span>)}
        </span>
      );
    },
  };
  const upcomingColumns = [...columns, beneficiariesColumn, calendarColumn];
  const pastColumns = [...columns, calendarColumn];

  const optionSelect = (key: keyof PastBookingFilters, label: string, options: PastBookingOption[]) => (
    <FilterField label={label} htmlFor={`past-${key}-${memberId}`}>
      <select
        id={`past-${key}-${memberId}`}
        style={filterControlStyle}
        value={filters[key]}
        onChange={(e) => changeFilter(key, e.target.value)}
      >
        <option value="">{t('members.bookings_filter_all')}</option>
        {options.map((o) => <option key={o.id} value={String(o.id)}>{o.name || `#${o.id}`}</option>)}
      </select>
    </FilterField>
  );
  const pageCount = past ? pastBookingsPageCount(past.total, past.page_size) : 1;

  // #4598 — a failed read still shows the Professional Services Schedule, which loads on its own.
  if (failed) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {schedule}
        <p style={formErrorStyle}>{t('members.bookings_error')}</p>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <MemberBookingsOverview memberId={memberId} />
      {schedule}
      <div>
        <div style={cardSectionLabelStyle}>{t('members.bookings_upcoming')}</div>
        <DataTable
          columns={upcomingColumns}
          rows={data?.upcoming ?? []}
          sort={upcomingSort}
          onSort={sortUpcoming}
          rowKey={(b) => b.id}
          loading={data === null}
          loadingText={t('members.bookings_loading')}
          emptyText={t('members.bookings_upcoming_empty')}
        />
      </div>
      <div>
        <button
          type="button"
          onClick={togglePast}
          aria-expanded={pastOpen}
          style={{
            ...cardSectionLabelStyle, background: 'none', border: 'none', padding: 0, cursor: 'pointer',
            display: 'flex', alignItems: 'center', gap: 6,
          }}
        >
          <span aria-hidden="true">{pastOpen ? '▾' : '▸'}</span>
          {t('members.bookings_past_events')}
          {past && <span style={cardMutedTextStyle}>({past.total})</span>}
        </button>
        {pastOpen && (
          <div style={{ marginTop: 8 }}>
            {past && (
              <FilterBar>
                <FilterField label={t('members.bookings_filter_from')} htmlFor={`past-from-${memberId}`}>
                  <input
                    id={`past-from-${memberId}`}
                    type="date"
                    style={filterControlStyle}
                    value={range.from}
                    max={range.to || undefined}
                    onChange={(e) => changeRange('from', e.target.value)}
                  />
                </FilterField>
                <FilterField label={t('members.bookings_filter_to')} htmlFor={`past-to-${memberId}`}>
                  <input
                    id={`past-to-${memberId}`}
                    type="date"
                    style={filterControlStyle}
                    value={range.to}
                    min={range.from || undefined}
                    onChange={(e) => changeRange('to', e.target.value)}
                  />
                </FilterField>
                {optionSelect('activity_type_id', t('members.bookings_filter_activity'), past.options.activities)}
                {optionSelect('center_id', t('members.bookings_filter_center'), past.options.centers)}
                {optionSelect('trainer_membership_id', t('members.bookings_filter_trainer'), past.options.trainers)}
                <FilterField label={t('members.bookings_filter_status')} htmlFor={`past-status-${memberId}`}>
                  <select
                    id={`past-status-${memberId}`}
                    style={filterControlStyle}
                    value={filters.status}
                    onChange={(e) => changeFilter('status', e.target.value)}
                  >
                    <option value="">{t('members.bookings_filter_all')}</option>
                    {past.options.statuses.map((s) => <option key={s} value={s}>{t(pastStatusFilterKey(s))}</option>)}
                  </select>
                </FilterField>
                {optionSelect('professional_service_id', t('members.bookings_filter_professional_service'), past.options.professional_services)}
                {hasPastBookingFilters(filters) && (
                  <button type="button" style={filterButtonStyle} onClick={clearFilters}>
                    {t('members.bookings_filter_clear')}
                  </button>
                )}
              </FilterBar>
            )}
            {pastRangeInvalid(range) && <p style={formErrorStyle}>{t('members.bookings_range_invalid')}</p>}
            {pastFailed ? (
              <p style={formErrorStyle}>{t('members.bookings_error')}</p>
            ) : (
              <DataTable
                columns={pastColumns}
                rows={past?.rows ?? []}
                sort={pastSort}
                onSort={sortPast}
                rowKey={(b) => b.id}
                loading={pastLoading && past === null}
                loadingText={t('members.bookings_loading')}
                emptyText={t('members.bookings_past_empty')}
              />
            )}
            {past && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 12, fontSize: 13, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  style={filterButtonStyle}
                  onClick={() => goToPage(page - 1)}
                  disabled={page <= 1 || pastLoading}
                >
                  ← {t('members.bookings_page_previous')}
                </button>
                <span style={cardMutedTextStyle}>
                  {t('members.bookings_page_of', { page: past.page, pages: pageCount, total: past.total })}
                </span>
                <button
                  type="button"
                  style={filterButtonStyle}
                  onClick={() => goToPage(page + 1)}
                  disabled={page >= pageCount || pastLoading}
                >
                  {t('members.bookings_page_next')} →
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
