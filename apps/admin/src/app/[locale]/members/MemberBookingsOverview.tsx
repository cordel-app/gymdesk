'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  BarChart, DonutChart, type ChartTheme, cssVariableReader, defaultChartTheme, resolveChartTheme, seriesColor,
} from '@gymdesk/charts';
import { useApiClient } from '@/lib/apiClient';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymNumber } from '@/lib/gymFormat';
import {
  cardMutedTextStyle, cardSectionLabelStyle, formErrorStyle, innerCardStyle,
} from '@/components/formChrome';
import {
  hasWeeklyBookings, shareLabel, todayWeekIndex, topActivitySlices, weeklyAttendedLine, weeklyBookedBars,
  type MemberBookingAnalytics,
} from './bookingsOverviewView';

/**
 * #4217 stage 2 — the overview at the top of the Member card's Bookings tab:
 * booked per gym-local week as bars with the attended line over them and a
 * *Today* marker, then the Top 10 activities by attendance as cards beside a
 * donut of their shares. Read-only and decided by the API
 * (`GET /members/:id/bookings/analytics`); nothing is counted here.
 */
export function MemberBookingsOverview({ memberId }: { memberId: number | string }) {
  const t = useTranslations();
  const { apiFetch } = useApiClient();
  const gym = useGymFormatSettings();
  const [data, setData] = useState<MemberBookingAnalytics | null>(null);
  const [failed, setFailed] = useState(false);
  // Each card's swatch is its donut slice's colour: the Theme's series palette,
  // resolved off the document once mounted (the fallbacks until then).
  const [palette, setPalette] = useState<ChartTheme>(defaultChartTheme);
  useEffect(() => { setPalette(resolveChartTheme(cssVariableReader())); }, []);

  useEffect(() => {
    let live = true;
    setData(null);
    apiFetch<MemberBookingAnalytics>(`/members/${memberId}/bookings/analytics`)
      .then((r) => { if (live) { setData(r); setFailed(false); } })
      .catch(() => { if (live) setFailed(true); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberId]);

  if (failed) return <p style={formErrorStyle}>{t('members.bookings_overview_error')}</p>;
  if (!data) return <p style={cardMutedTextStyle}>{t('members.bookings_loading')}</p>;

  const markerIndex = todayWeekIndex(data.weeks, data.today);
  const hasTop = data.top_activities.length > 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }} data-testid="member-bookings-overview">
      <div>
        <div style={cardSectionLabelStyle}>{t('members.bookings_weekly_title')}</div>
        {hasWeeklyBookings(data.weeks) ? null : (
          <p style={cardMutedTextStyle}>{t('members.bookings_weekly_empty')}</p>
        )}
        <BarChart
          bars={weeklyBookedBars(data.weeks, gym)}
          barsName={t('members.bookings_weekly_booked')}
          line={weeklyAttendedLine(data.weeks, gym, t('members.bookings_weekly_attended'))}
          xMarker={markerIndex >= 0 ? { index: markerIndex, label: t('members.bookings_weekly_today') } : null}
          showValueLabels={false}
          valueAxisFormatter={(v) => (Number.isInteger(v) ? formatGymNumber(v, gym, 0) : '')}
          yRange={hasWeeklyBookings(data.weeks) ? null : { min: 0, max: 1 }}
          height={240}
          ariaLabel={t('members.bookings_weekly_aria')}
        />
      </div>
      <div>
        <div style={cardSectionLabelStyle}>{t('members.bookings_top_activities_title')}</div>
        {hasTop ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
            <div
              style={{
                flex: '1 1 320px', minWidth: 0, display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8,
              }}
            >
              {data.top_activities.map((a, i) => (
                <div
                  key={a.activity_type_id}
                  style={{ ...innerCardStyle, marginBottom: 0, display: 'flex', flexDirection: 'column', gap: 4 }}
                  data-testid={`member-top-activity-${a.activity_type_id}`}
                >
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, fontWeight: 600, minWidth: 0 }}>
                    <span
                      aria-hidden="true"
                      style={{ width: 8, height: 8, borderRadius: 4, flex: '0 0 auto', background: seriesColor(palette, i) }}
                    />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={a.name}>
                      {i + 1}. {a.name}
                    </span>
                  </span>
                  <span style={{ fontSize: 20, fontWeight: 700 }}>{formatGymNumber(a.attended, gym)}</span>
                  <span style={cardMutedTextStyle}>
                    {t('members.bookings_top_activities_share', { share: shareLabel(a.share, gym) })}
                  </span>
                </div>
              ))}
            </div>
            <div style={{ flex: '0 1 260px', minWidth: 200 }}>
              <DonutChart
                slices={topActivitySlices(data.top_activities, gym)}
                height={220}
                ariaLabel={t('members.bookings_top_activities_aria')}
              />
            </div>
          </div>
        ) : (
          <p style={cardMutedTextStyle}>{t('members.bookings_top_activities_empty')}</p>
        )}
      </div>
    </div>
  );
}
