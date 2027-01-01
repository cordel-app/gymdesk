'use client';

/**
 * #674: Payments → Dashboard. Since #4453 its cards are money: what is scheduled
 * next month, what is failed or overdue, and what was collected last month — each
 * the amount first and the Billing Event count beneath it, and each a link to the
 * Billing Events list filtered to exactly the events it adds up.
 *
 * Read-only: the page never writes, so there are no write controls to gate and
 * no Billing Event behaviour is touched. Gated by the `payments.dashboard`
 * feature flag — the sidebar hides the entry and the API 403s, and this page
 * bounces a direct URL so the Dashboard is genuinely unreachable when it is off.
 *
 * #4220: below the cards, the 18-month monthly billing chart (#3576, moved here
 * from Finance → Dashboard) with a trend line over its bars. It keeps its own read
 * and its own permission — `GET /financials/dashboard/monthly-billing`, FINANCIALS
 * read and the `financials` flag — so it is drawn only for a user who could see it
 * before the move. #4912: a bar selects that month for the analysis charts below it
 * (`PaymentsAnalytics`), whose header links to the month's Billing Events.
 *
 * #4670: a fourth card, Billed this month — the current month in the gym's time
 * zone, counted by the chart's own rule (its current bar's paid + scheduled).
 *
 * #4453: under it, the member debt ranking (`GET /payments/dashboard/member-debt`).
 */

import { formatGymAmount } from '@/lib/gymFormat';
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
import { MemberAvatar } from '@/components/MemberAvatar';
import Link from 'next/link';
import { BarChart } from '@gymdesk/charts';
import {
  type MonthlyBillingChart, euroAxisLabel, monthlyBillingBars, monthlyBillingTrendLine,
} from './monthlyBillingView';
import { PaymentsAnalytics } from './PaymentsAnalytics';
import {
  billingEventsHref, debtBarPercent, isMonthDrillable, memberDebtHref, monthDrilldownHref,
} from './dashboardDrilldown';

interface DashboardKpi { amount: number; count: number }

interface PaymentsDashboardSummary {
  next_month_start: string;
  next_month_end: string;
  previous_month_start: string;
  previous_month_end: string;
  current_month_start: string;
  current_month_end: string;
  scheduled_next_month: DashboardKpi;
  failed_overdue: DashboardKpi;
  successful_previous_month: DashboardKpi;
  billed_current_month: DashboardKpi;
  drilldown_statuses: Record<
    'scheduled_next_month' | 'failed_overdue' | 'successful_previous_month' | 'billed_current_month', string[]
  >;
}

interface MemberDebtEntry {
  member_id: number;
  member_name: string | null;
  phone: string | null;
  image_url: string | null;
  amount: number;
  event_count: number;
}

interface MemberDebtRanking {
  members: MemberDebtEntry[];
  total_members: number;
  statuses: string[];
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
  const [debt, setDebt] = useState<MemberDebtRanking | null>(null);
  const [loading, setLoading] = useState(true);
  const [billing, setBilling] = useState<MonthlyBillingChart | null>(null);
  const [month, setMonth] = useState<string | null>(null);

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
      const [counts, ranking, chart] = await Promise.all([
        apiFetch<PaymentsDashboardSummary>('/payments/dashboard/summary'),
        apiFetch<MemberDebtRanking>('/payments/dashboard/member-debt'),
        showBillingChart
          ? apiFetch<MonthlyBillingChart>('/financials/dashboard/monthly-billing')
          : Promise.resolve(null),
      ]);
      setSummary(counts);
      setDebt(ranking);
      setBilling(chart);
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setLoading(false);
    }
  }

  // "January 2027" in the active locale, from the period the API reports —
  // the card's period label must be the window the numbers were counted over,
  // never a month re-derived in the browser's own time zone.
  const monthLabel = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' });
    return (isoDate: string | undefined) => (isoDate ? fmt.format(new Date(`${isoDate}T00:00:00Z`)) : '');
  }, [locale]);

  const gymFmt = useGymFormatSettings();

  const cards = summary ? [
    {
      key: 'scheduled_next_month', kpi: summary.scheduled_next_month,
      period: monthLabel(summary.next_month_start),
      href: billingEventsHref(locale, {
        from: summary.next_month_start, to: summary.next_month_end,
        status: summary.drilldown_statuses.scheduled_next_month,
      }),
    },
    {
      key: 'failed_overdue', kpi: summary.failed_overdue,
      period: t('period_outstanding'),
      href: billingEventsHref(locale, { status: summary.drilldown_statuses.failed_overdue }),
    },
    {
      key: 'successful_previous_month', kpi: summary.successful_previous_month,
      period: monthLabel(summary.previous_month_start),
      href: billingEventsHref(locale, {
        from: summary.previous_month_start, to: summary.previous_month_end,
        status: summary.drilldown_statuses.successful_previous_month,
      }),
    },
    // #4670: the current month, beside last month's — the monthly billing chart's
    // current-month Billing Events, opening the list the way that bar does.
    {
      key: 'billed_current_month', kpi: summary.billed_current_month,
      period: monthLabel(summary.current_month_start),
      href: billingEventsHref(locale, {
        from: summary.current_month_start, to: summary.current_month_end,
        status: summary.drilldown_statuses.billed_current_month,
      }),
    },
  ] : [];

  const monthHref = (key: string) => {
    const row = billing?.months.find((m) => m.month === key);
    return row && billing && isMonthDrillable(row) ? monthDrilldownHref(locale, row, billing.today) : null;
  };

  const maxDebt = debt?.members[0]?.amount ?? 0;

  return (
    <div>
      <h1 style={{ margin: '0 0 4px' }}>{t('title')}</h1>
      <p style={{ margin: '0 0 24px', color: 'var(--gd-text-muted, #6b7280)', fontSize: 14 }}>{t('subtitle')}</p>

      <h2 style={sectionTitleStyle}>{t('billing_events')}</h2>

      {loading ? (
        <p style={mutedStyle}>{t('loading')}</p>
      ) : !summary ? (
        <p style={mutedStyle}>{t('empty')}</p>
      ) : (
        <div style={gridStyle}>
          {cards.map((card) => (
            <Link key={card.key} href={card.href} style={{ ...cardStyle, display: 'block', textDecoration: 'none' }}>
              <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--gd-text, #1a1a2e)', wordBreak: 'break-word' }}>
                {t(`card_${card.key}`)}
              </div>
              <div style={{ fontSize: 13, color: 'var(--gd-text-muted, #6b7280)', marginTop: 6, textTransform: 'capitalize' }}>
                {card.period}
              </div>
              <div style={{ fontSize: 32, fontWeight: 700, color: 'var(--gd-text, #1a1a2e)', marginTop: 16, lineHeight: 1.1, wordBreak: 'break-word' }}>
                {formatGymAmount(card.kpi.amount, gymFmt)}
              </div>
              <div style={{ fontSize: 13, color: 'var(--gd-text-muted, #6b7280)', marginTop: 4 }}>
                {t('billing_events_count', { count: card.kpi.count })}
              </div>
            </Link>
          ))}
        </div>
      )}

      {showBillingChart && (<>
        <h2 style={{ ...sectionTitleStyle, marginTop: 24 }}>{t('monthly_billing')}</h2>
        <div style={cardStyle}>
          <p style={{ margin: '0 0 12px', color: 'var(--gd-text-muted, #6b7280)', fontSize: 13 }}>{t('monthly_billing_hint')}</p>
          {loading || !billing ? (
            <p style={mutedStyle}>{t('loading')}</p>
          ) : (
            <BarChart
              bars={monthlyBillingBars(billing, gymFmt)}
              barsName={t('monthly_billing_bars')}
              line={monthlyBillingTrendLine(billing, gymFmt, t('monthly_billing_trend'))}
              height={320}
              labelPosition="insideTop"
              ariaLabel={t('monthly_billing')}
              valueAxisFormatter={(v) => euroAxisLabel(v, gymFmt)}
              onBarClick={(index) => {
                const row = billing.months[index];
                if (row) setMonth(row.month);
              }}
            />
          )}
        </div>
      </>)}

      {canRead && flagEnabled && !gymLoading && !flagsLoading && (
        <PaymentsAnalytics
          gymId={activeGymId}
          month={month}
          onMonthChange={setMonth}
          monthLabel={monthLabel}
          monthHref={monthHref}
        />
      )}

      <h2 style={{ ...sectionTitleStyle, marginTop: 24 }}>{t('member_debt')}</h2>
      <div style={cardStyle}>
        <p style={{ margin: '0 0 12px', color: 'var(--gd-text-muted, #6b7280)', fontSize: 13 }}>{t('member_debt_hint')}</p>
        {loading || !debt ? (
          <p style={mutedStyle}>{t('loading')}</p>
        ) : debt.members.length === 0 ? (
          <p style={mutedStyle}>{t('member_debt_empty')}</p>
        ) : (<>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'grid', gap: 12 }}>
            {debt.members.map((m) => {
              const name = m.member_name ?? t('member_debt_unnamed');
              return (
                <li key={m.member_id} style={debtRowStyle}>
                  <MemberAvatar name={name} imageUrl={m.image_url} size={36} />
                  <div style={{ minWidth: 0, flex: '0 1 200px' }}>
                    <div style={{ fontWeight: 600, color: 'var(--gd-text, #1a1a2e)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={name}>
                      {name}
                    </div>
                    <div style={{ fontSize: 13, color: 'var(--gd-text-muted, #6b7280)' }}>{m.phone || '—'}</div>
                  </div>
                  <Link
                    href={memberDebtHref(locale, m, debt.statuses)}
                    aria-label={t('member_debt_open', { name, amount: formatGymAmount(m.amount, gymFmt) })}
                    style={{ flex: '1 1 160px', minWidth: 120, textDecoration: 'none', color: 'inherit' }}
                  >
                    <div style={debtTrackStyle}>
                      <div style={{ ...debtBarStyle, width: `${debtBarPercent(m.amount, maxDebt)}%` }} />
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 4, fontSize: 13 }}>
                      <span style={{ fontWeight: 600, color: 'var(--gd-text, #1a1a2e)' }}>{formatGymAmount(m.amount, gymFmt)}</span>
                      <span style={{ color: 'var(--gd-text-muted, #6b7280)' }}>{t('billing_events_count', { count: m.event_count })}</span>
                    </div>
                  </Link>
                </li>
              );
            })}
          </ul>
          {debt.total_members > debt.members.length && (
            <p style={{ ...mutedStyle, margin: '12px 0 0' }}>
              {t('member_debt_more', { shown: debt.members.length, total: debt.total_members })}
            </p>
          )}
        </>)}
      </div>
    </div>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const sectionTitleStyle: React.CSSProperties = {
  margin: '0 0 12px', fontSize: 12, fontWeight: 600, color: 'var(--gd-section-heading-text, #888888)',
  textTransform: 'uppercase', letterSpacing: '0.04em',
};

const mutedStyle: React.CSSProperties = { color: 'var(--gd-text-muted, #6b7280)', fontSize: 14 };

const gridStyle: React.CSSProperties = {
  display: 'grid', gap: 16,
  gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))',
};

const cardStyle: React.CSSProperties = { ...cardSurfaceStyle, padding: '20px 22px' };

const debtRowStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
};

// The bar takes the Theme's primary colour over a neutral track, like the charts' first series.
const debtTrackStyle: React.CSSProperties = {
  height: 10, borderRadius: 5, background: 'rgba(0,0,0,0.08)', overflow: 'hidden',
};

const debtBarStyle: React.CSSProperties = {
  height: '100%', borderRadius: 5, background: 'var(--gd-primary-btn, var(--brand, #4f46e5))',
};
