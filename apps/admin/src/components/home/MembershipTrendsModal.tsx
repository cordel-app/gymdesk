'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { BarChart } from '@gymdesk/charts';
import { useApiClient } from '@/lib/apiClient';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDateOnly, formatGymNumber } from '@/lib/gymFormat';
import { membershipTrendChart, trendMonthLabel, type MembershipTrends } from '@/lib/homeDashboard';
import { modalStyle, overlayStyle } from '@/components/ui';
import { cardMutedTextStyle, formErrorStyle, modalActionsRowStyle, secondaryBtnStyle } from '@/components/formChrome';

/**
 * #4281 — the New members card's modal: twelve months of new registrations
 * (Theme primary) beside cancellations (Theme secondary), with the members active
 * on each month's last day as a line. Clicking a point of the line shows that
 * day's exact count in its tooltip. Every number is the API's
 * (`GET /dashboard/home/membership-trends`); nothing is counted here.
 */
export function MembershipTrendsModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useTranslations('home');
  const { apiFetch } = useApiClient();
  const gym = useGymFormatSettings();
  const [data, setData] = useState<MembershipTrends | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setFailed(false);
    (async () => {
      try {
        const res = await apiFetch<MembershipTrends>('/dashboard/home/membership-trends');
        if (!cancelled) setData(res);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => { cancelled = true; };
  }, [open, apiFetch]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const chart = data
    ? membershipTrendChart(
        data.months,
        {
          registrations: t('trends_registrations'),
          departures: t('trends_departures'),
          active: t('trends_active'),
          registrationsTip: (count) => t('trends_registrations_tip', { count }),
          departuresTip: (count) => t('trends_departures_tip', { count }),
          activeTip: (count, date) => t('trends_active_tip', { count, date }),
        },
        {
          month: (m) => trendMonthLabel(m, gym.date_format),
          number: (n) => formatGymNumber(n, gym, 0),
          date: (d) => formatGymDateOnly(d, gym),
        },
      )
    : null;

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div
        role="dialog" aria-modal="true" aria-label={t('trends_title')}
        style={{ ...modalStyle, width: 760, maxWidth: '94vw', padding: 24, boxSizing: 'border-box' }}
        onClick={(e) => e.stopPropagation()}
      >
        <h2 style={{ margin: '0 0 8px' }}>{t('trends_title')}</h2>
        <p style={{ ...cardMutedTextStyle, margin: '0 0 16px' }}>{t('trends_click_hint')}</p>
        {failed && <p style={formErrorStyle}>{t('trends_error')}</p>}
        {!failed && !chart && <p style={cardMutedTextStyle}>{t('trends_loading')}</p>}
        {chart && (
          <BarChart
            bars={[]}
            groups={chart.groups}
            line={chart.line}
            showValueLabels={false}
            valueAxisFormatter={(v) => (Number.isInteger(v) ? formatGymNumber(v, gym, 0) : '')}
            height={340}
            ariaLabel={t('trends_aria')}
          />
        )}
        <div style={{ ...modalActionsRowStyle, marginTop: 16 }}>
          <button type="button" style={secondaryBtnStyle} onClick={onClose}>{t('trends_close')}</button>
        </div>
      </div>
    </div>
  );
}
