'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { StatusBadge } from '@/components/StatusBadge';
import { METRIC_ICONS, MetricCard } from '@/components/home/HomeParts';
import { useGym } from '@/context/GymContext';
import { useApiClient } from '@/lib/apiClient';
import { formatGymNumber } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { PLATFORM_BADGE, PLATFORM_STATUS_POLL_MS, platformRows, type PlatformStatusResponse } from '@/lib/platformStatus';

/**
 * #4874: one card for both platforms: whether each answers, and how many users are connected
 * to the active gym on it. It asks again on its own while the page is visible.
 */
export function PlatformStatusCard() {
  const t = useTranslations('home');
  const fmt = useGymFormatSettings();
  const { activeGymId } = useGym();
  const { apiFetch } = useApiClient();
  // `apiFetch` changes identity with Clerk's token function; held in a ref it does not restart the polling.
  const apiFetchRef = useRef(apiFetch);
  apiFetchRef.current = apiFetch;
  const [data, setData] = useState<PlatformStatusResponse | null>(null);

  useEffect(() => {
    setData(null);
    if (!activeGymId) return;
    let cancelled = false;
    let latest = 0;
    const load = async () => {
      if (document.hidden) return;
      const request = ++latest;
      let res: PlatformStatusResponse | null = null;
      try {
        res = (await apiFetchRef.current('/dashboard/platform-status', { gymId: activeGymId })) as PlatformStatusResponse;
      } catch {
        // Shown as unknown until the next read succeeds.
      }
      if (!cancelled && request === latest) setData(res);
    };
    void load();
    const timer = setInterval(load, PLATFORM_STATUS_POLL_MS);
    document.addEventListener('visibilitychange', load);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, [activeGymId]);

  return (
    <MetricCard {...METRIC_ICONS.platforms} label={t('card_platforms')} hint={t('card_platforms_hint')} testId="home-platform-status">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {platformRows(data).map((p, i) => (
          <div key={p.key} data-testid={`home-platform-${p.key}`}
            style={{ display: 'flex', flexDirection: 'column', gap: 4, ...(i > 0 ? { borderTop: '1px solid var(--gd-card-border, #e5e7eb)', paddingTop: 10 } : {}) }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13, fontWeight: 600 }}>{t(`platform_name_${p.key}`)}</span>
              <StatusBadge status={PLATFORM_BADGE[p.status]} label={t(`platform_${p.status}`)} />
            </div>
            <span style={{ fontSize: 13, fontWeight: 700 }}>
              {p.activeUsers === null
                ? <span aria-label={t('platform_users_unknown')} title={t('platform_users_unknown')}>—</span>
                : t('platform_users', { count: p.activeUsers, value: formatGymNumber(p.activeUsers, fmt) })}
            </span>
          </div>
        ))}
      </div>
    </MetricCard>
  );
}
