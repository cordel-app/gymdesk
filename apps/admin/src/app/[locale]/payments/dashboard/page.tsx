'use client';

/**
 * #674: Payments → Dashboard — four counters over the gym's Billing Events.
 *
 * Read-only: the page never writes, so there are no write controls to gate and
 * no Billing Event behaviour is touched. Gated by the `payments.dashboard`
 * feature flag — the sidebar hides the entry and the API 403s, and this page
 * bounces a direct URL so the Dashboard is genuinely unreachable when it is off.
 *
 * #4220: below the counters, the 18-month monthly billing chart (#3576, moved here
 * from Finance → Dashboard) with a trend line over its bars. It keeps its own read
 * and its own permission — `GET /financials/dashboard/monthly-billing`, FINANCIALS
 * read and the `financials` flag — so it is drawn only for a user who could see it
 * before the move.
 */

import { formatGymDate } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { useFeatureFlags } from '@/context/FeatureFlagsContext';
import { useImpersonation } from '@/context/ImpersonationContext';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { useToast } from '@/components/Toast';
import { cardSurfaceStyle } from '@/components/ui';
import Link from 'next/link';
import { failedPaymentsQueueHref } from '@/lib/failedPaymentsAttention';
import { BarChart } from '@gymdesk/charts';
import {
  type MonthlyBillingChart, euroAxisLabel, monthlyBillingBars, monthlyBillingTrendLine,
} from './monthlyBillingView';

interface PaymentsDashboardSummary {
  current_month_start: string;
  current_month_end: string;
  previous_month_start: string;
  previous_month_end: string;
  scheduled_this_month: number;
  total_last_month: number;
  failed_last_month: number;
  successful_last_month: number;
  awaiting_action_count: number;
  awaiting_action_oldest_at: string | null;
}

export default function PaymentsDashboard() {
  const t = useTranslations('payments_dashboard');
  const locale = useLocale();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const { activeGymId, isSuperadmin, loading: gymLoading } = useGym();
  const { isImpersonating } = useImpersonation();
  const { flags, loading: flagsLoading } = useFeatureFlags();
  const { canRead } = useModuleAccess('PAYMENTS');
  const { canRead: canReadFinancials } = useModuleAccess('FINANCIALS');
  const { toast } = useToast();

  const [summary, setSummary] = useState<PaymentsDashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [billing, setBilling] = useState<MonthlyBillingChart | null>(null);

  // Same rule the sidebar applies (#439): the superadmin flag bypass only holds
  // in native capacity — while impersonating, the impersonated user's flags win.
  const flagEnabled = (isSuperadmin && !isImpersonating)
    || (flags['payments'] !== false && flags['payments.dashboard'] !== false);
  // #4220: the chart's own gate, unchanged by the move (`/financials/dashboard` is
  // mounted behind FINANCIALS and the `financials` group flag).
  const showBillingChart = canReadFinancials
    && ((isSuperadmin && !isImpersonating) || flags['financials'] !== false);

  useEffect(() => {
    if (gymLoading || flagsLoading) return;
    if (!canRead || !flagEnabled) router.replace(`/${locale}`);
  }, [gymLoading, flagsLoading, canRead, flagEnabled]);

  useEffect(() => {
    if (!gymLoading && !flagsLoading && canRead && flagEnabled) load();
  }, [activeGymId, gymLoading, flagsLoading]);

  async function load() {
    if (!activeGymId) { setLoading(false); return; }
    setLoading(true);
    try {
      const [counts, chart] = await Promise.all([
        apiFetch<PaymentsDashboardSummary>('/payments/dashboard/summary'),
        showBillingChart
          ? apiFetch<MonthlyBillingChart>('/financials/dashboard/monthly-billing')
          : Promise.resolve(null),
      ]);
      setSummary(counts);
      setBilling(chart);
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setLoading(false);
    }
  }

  // "September 2026" in the active locale, from the period the API reports —
  // the card's period label must be the window the numbers were counted over,
  // never a month re-derived in the browser's own time zone.
  const monthLabel = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
    return (isoDate: string | undefined) => (isoDate ? fmt.format(new Date(`${isoDate}T00:00:00Z`)) : '');
  }, [locale]);

  // #779: the one card that is a to-do rather than a monthly statistic — its
  // period line is the age of the oldest unresolved failure, and it opens the
  // failed list oldest first, like the sidebar badge.
  const gymFmt = useGymFormatSettings();
  const oldestLabel = useMemo(() => {
    return (iso: string | null) => (iso ? t('awaiting_action_oldest', { date: formatGymDate(iso, gymFmt) }) : t('awaiting_action_none'));
  }, [gymFmt, t]);

  const cards = summary ? [
    { key: 'scheduled_this_month', value: summary.scheduled_this_month, period: monthLabel(summary.current_month_start) },
    { key: 'total_last_month', value: summary.total_last_month, period: monthLabel(summary.previous_month_start) },
    { key: 'failed_last_month', value: summary.failed_last_month, period: monthLabel(summary.previous_month_start) },
    { key: 'successful_last_month', value: summary.successful_last_month, period: monthLabel(summary.previous_month_start) },
    {
      key: 'awaiting_action', value: summary.awaiting_action_count,
      period: oldestLabel(summary.awaiting_action_oldest_at),
      href: failedPaymentsQueueHref(locale), unit: t('awaiting_action_unit'),
    },
  ] as { key: string; value: number; period: string; href?: string; unit?: string }[] : [];

  return (
    <div>
      <h1 style={{ margin: '0 0 4px' }}>{t('title')}</h1>
      <p style={{ margin: '0 0 24px', color: 'var(--gd-text-muted, #6b7280)', fontSize: 14 }}>{t('subtitle')}</p>

      <h2 style={sectionTitleStyle}>{t('billing_events')}</h2>

      {loading ? (
        <p style={{ color: 'var(--gd-text-muted, #6b7280)', fontSize: 14 }}>{t('loading')}</p>
      ) : !summary ? (
        <p style={{ color: 'var(--gd-text-muted, #6b7280)', fontSize: 14 }}>{t('empty')}</p>
      ) : (
        <div style={gridStyle}>
          {cards.map((card) => {
            const body = (<>
              <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--gd-text, #1a1a2e)', wordBreak: 'break-word' }}>
                {t(`card_${card.key}`)}
              </div>
              <div style={{ fontSize: 13, color: 'var(--gd-text-muted, #6b7280)', marginTop: 6, textTransform: card.href ? 'none' : 'capitalize' }}>
                {card.period}
              </div>
              <div style={{ fontSize: 36, fontWeight: 700, color: 'var(--gd-text, #1a1a2e)', marginTop: 16, lineHeight: 1.1 }}>
                {card.value}
              </div>
              <div style={{ fontSize: 13, color: 'var(--gd-text-muted, #6b7280)', marginTop: 4 }}>{card.unit ?? t('billing_events_unit')}</div>
            </>);
            return card.href ? (
              <Link key={card.key} href={card.href} style={{ ...cardStyle, display: 'block', textDecoration: 'none' }}>{body}</Link>
            ) : (
              <div key={card.key} style={cardStyle}>{body}</div>
            );
          })}
        </div>
      )}

      {showBillingChart && (<>
        <h2 style={{ ...sectionTitleStyle, marginTop: 24 }}>{t('monthly_billing')}</h2>
        <div style={cardStyle}>
          <p style={{ margin: '0 0 12px', color: 'var(--gd-text-muted, #6b7280)', fontSize: 13 }}>{t('monthly_billing_hint')}</p>
          {loading || !billing ? (
            <p style={{ color: 'var(--gd-text-muted, #6b7280)', fontSize: 14 }}>{t('loading')}</p>
          ) : (
            <BarChart
              bars={monthlyBillingBars(billing, gymFmt)}
              barsName={t('monthly_billing_bars')}
              line={monthlyBillingTrendLine(billing, gymFmt, t('monthly_billing_trend'))}
              height={320}
              labelPosition="insideTop"
              ariaLabel={t('monthly_billing')}
              valueAxisFormatter={(v) => euroAxisLabel(v, gymFmt)}
            />
          )}
        </div>
      </>)}
    </div>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const sectionTitleStyle: React.CSSProperties = {
  margin: '0 0 12px', fontSize: 12, fontWeight: 600, color: 'var(--gd-section-heading-text, #888888)',
  textTransform: 'uppercase', letterSpacing: '0.04em',
};

const gridStyle: React.CSSProperties = {
  display: 'grid', gap: 16,
  gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
};

const cardStyle: React.CSSProperties = { ...cardSurfaceStyle, padding: '20px 22px' };
