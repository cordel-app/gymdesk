'use client';

import { useTranslations } from 'next-intl';
import { FilterField, filterControlStyle } from '@/components/FilterBar';
import { useCenter } from '@/context/CenterContext';
import { ONLINE_LOCATION_OPTION, locationFilterChoice, locationFilterValue } from './calendarLocationFilter';

/**
 * #930 — the Center filter, which belongs to the Calendar and to nothing else.
 *
 * It replaces the dropdown `TopHeader` used to carry on every page: a gym-wide
 * header control read as a selection the whole application obeyed, which the
 * Members section never did. The *state* is still the app's one center context
 * (`CenterContext`), because that is what `x-center-id` carries and what
 * `resolveCenterId()` defaults a write's center from — moving the control does
 * not fork the context. What is new is that choosing a center now also narrows
 * the calendar itself, through each list route's own `center_id` query param.
 *
 * #3893 — it is a *location* filter now: All centers, each Center, and Online.
 * Online is not a Center (#3742: an Online event belongs to none), so it never
 * reaches the center context — choosing it clears the center and the page
 * sends `location_type=online` instead (`onlineOnly`, the page's own state).
 * A gym with a single center gets All centers and Online only: its one Center
 * would list exactly what All centers lists (Online events appear under every
 * Center), so offering it would be a choice that changes nothing.
 */
export function CalendarCenterFilter({
  onlineOnly,
  onOnlineOnlyChange,
}: {
  onlineOnly: boolean;
  onOnlineOnlyChange: (online: boolean) => void;
}) {
  const t = useTranslations('calendar');
  const { centers, activeCenterId, setActiveCenterId, loading } = useCenter();

  if (loading) return null;
  const listedCenters = centers.length > 1 ? centers : [];

  return (
    <FilterField label={t('filter_center')} htmlFor="calendar-center-filter">
      <select
        id="calendar-center-filter"
        value={locationFilterValue(onlineOnly, listedCenters.length > 0 ? activeCenterId : null)}
        onChange={(e) => {
          const choice = locationFilterChoice(e.target.value);
          onOnlineOnlyChange(choice.onlineOnly);
          setActiveCenterId(choice.centerId);
        }}
        style={filterControlStyle}
      >
        <option value="">{t('filter_center_all')}</option>
        {listedCenters.map((c) => (
          <option key={c.id} value={c.id}>{c.name}</option>
        ))}
        <option value={ONLINE_LOCATION_OPTION}>{t('filter_location_online')}</option>
      </select>
    </FilterField>
  );
}
