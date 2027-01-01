'use client';

/**
 * #4912 — the analysis charts under the monthly billing chart. Three groups, each naming its dates:
 * the selected month (Billing Events by status, money collected by method and by type), the current
 * calendar year, and what is owed today. The month is picked in the chart above or in the selector
 * here, which also reaches a month with no bar to click. Read-only; every figure is the API's.
 */

import { type ReactNode, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import {
  BarChart, type ChartTheme, DonutChart, cssVariableReader, defaultChartTheme, resolveChartTheme, sliceColor,
} from '@gymdesk/charts';
import { useApiClient } from '@/lib/apiClient';
import { formatGymAmount, formatGymDateOnly } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formControlStyle, formErrorStyle } from '@/components/formChrome';
import { cardSurfaceStyle } from '@/components/ui';
import {
  type DebtAging, type MonthlyStatus, type Revenue, type ShareRow, debtAgingBars, drawnSlices, shareRows,
} from './analyticsView';
import { euroAxisLabel } from './monthlyBillingView';

/** `undefined` while loading, `null` when the read failed. */
type Loaded<T> = T | null | undefined;

/** Reads `path` again whenever it changes; an answer that arrives late is dropped. */
function useRead<T>(path: string | null, gymId: unknown): Loaded<T> {
  const { apiFetch } = useApiClient();
  const [state, setState] = useState<{ path: string | null; gymId: unknown; data: Loaded<T> }>();
  useEffect(() => {
    if (!path || !gymId) return undefined;
    let live = true;
    const settle = (data: Loaded<T>) => { if (live) setState({ path, gymId, data }); };
    apiFetch<T>(path).then(settle, () => settle(null));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, gymId]);
  // What is on screen always belongs to the month and gym asked for, never to the previous ones.
  return state && state.path === path && state.gymId === gymId ? state.data : undefined;
}

export function PaymentsAnalytics({ gymId, month, onMonthChange, monthLabel, monthHref }: {
  gymId: string | number | null;
  /** `YYYY-MM`; `null` is the current month. */
  month: string | null;
  onMonthChange: (month: string) => void;
  /** "January 2027", from a `YYYY-MM-DD`. */
  monthLabel: (isoDate: string) => string;
  /** The Billing Events list of a month, `null` when it has nothing to show there. */
  monthHref: (month: string) => string | null;
}) {
  const t = useTranslations('payments_dashboard');
  const gym = useGymFormatSettings();
  const status = useRead<MonthlyStatus>('/payments/dashboard/monthly-status', gymId);
  const aging = useRead<DebtAging>('/payments/dashboard/debt-aging', gymId);
  const selected = status?.months.find((m) => m.month === month) ?? status?.months[0];
  const monthRevenue = useRead<Revenue>(selected ? `/payments/dashboard/revenue?month=${selected.month}` : null, gymId);
  const yearRevenue = useRead<Revenue>('/payments/dashboard/revenue?period=year', gymId);

  const period = selected ? monthLabel(selected.start) : '';
  const href = selected ? monthHref(selected.month) : null;
  const amount = (n: number) => formatGymAmount(n, gym);
  const methodName = (key: string) => t(`method_${key}`);
  const categoryName = (key: string) => t(`category_${key}`);

  return (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 12, margin: '24px 0 12px' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, color: 'var(--gd-text, #1a1a2e)' }}>
          {t('selected_month')}
          <select
            value={selected?.month ?? ''}
            disabled={!selected}
            onChange={(e) => onMonthChange(e.target.value)}
            style={{ ...formControlStyle, width: 'auto', textTransform: 'capitalize' }}
          >
            {status?.months.map((m) => <option key={m.month} value={m.month}>{monthLabel(m.start)}</option>)}
          </select>
        </label>
        {href && <Link href={href} style={{ fontSize: 14, color: 'var(--gd-link, var(--brand, #4f46e5))' }}>{t('open_month_events')}</Link>}
      </div>

      <div style={gridStyle}>
        <ChartCard title={t('status_title')} period={period} hint={t('status_hint')} data={status && selected}>
          {(m) => (<>
            <ShareChart
              rows={shareRows(m.statuses, (key) => t(`status_${key}`), gym)}
              total={amount(m.total)} totalLabel={t('month_total')} ariaLabel={`${t('status_title')} — ${period}`}
            />
            {m.excluded.length > 0 && (
              <p style={noteStyle}>
                {t('status_excluded', { list: m.excluded.map((e) => `${t(`status_${e.status}`)} ${amount(e.amount)}`).join(' · ') })}
              </p>
            )}
          </>)}
        </ChartCard>

        <ChartCard title={t('revenue_method_title')} period={period} hint={t('revenue_hint')} data={monthRevenue}>
          {(r) => (
            <ShareChart
              rows={shareRows(r.by_method, methodName, gym)} total={amount(r.total)} totalLabel={t('collected')}
              ariaLabel={`${t('revenue_method_title')} — ${period}`} empty={r.total === 0 ? t('revenue_empty') : undefined}
            />
          )}
        </ChartCard>

        <ChartCard title={t('revenue_category_title')} period={period} hint={t('revenue_category_hint')} data={monthRevenue}>
          {(r) => (
            <ShareChart
              rows={shareRows(r.by_category, categoryName, gym)} total={amount(r.total)} totalLabel={t('collected')}
              ariaLabel={`${t('revenue_category_title')} — ${period}`} empty={r.total === 0 ? t('revenue_empty') : undefined}
            />
          )}
        </ChartCard>

        <ChartCard
          title={yearRevenue ? t('revenue_year_title', { year: String(yearRevenue.year) }) : t('revenue_category_title')}
          period={yearRevenue ? `${formatGymDateOnly(yearRevenue.start, gym)} – ${formatGymDateOnly(yearRevenue.end, gym)}` : ''}
          hint={t('revenue_year_hint')}
          data={yearRevenue}
        >
          {(r) => (
            <ShareChart
              rows={shareRows(r.by_category, categoryName, gym)} total={amount(r.total)} totalLabel={t('collected')}
              ariaLabel={t('revenue_year_title', { year: String(r.year) })} empty={r.total === 0 ? t('revenue_empty') : undefined}
            />
          )}
        </ChartCard>

        <ChartCard
          title={t('aging_title')}
          period={aging ? t('aging_period', { date: formatGymDateOnly(aging.today, gym) }) : ''}
          hint={t('aging_hint')}
          data={aging}
        >
          {(a) => (<>
            <p style={{ margin: '0 0 8px', fontSize: 14, color: 'var(--gd-text, #1a1a2e)' }}>
              {a.total > 0 ? t('aging_total', { amount: amount(a.total) }) : t('aging_empty')}
            </p>
            <BarChart
              bars={debtAgingBars(a, (key) => t(`aging_${key}`), gym)}
              height={240}
              ariaLabel={`${t('aging_title')}: ${a.buckets.map((b) => `${t(`aging_${b.key}`)} ${amount(b.amount)}`).join(', ')}`}
              valueAxisFormatter={(v) => euroAxisLabel(v, gym)}
              yRange={a.total > 0 ? null : AXIS_WITH_NO_DEBT}
            />
            {a.not_overdue > 0 && <p style={noteStyle}>{t('aging_not_overdue', { amount: amount(a.not_overdue) })}</p>}
          </>)}
        </ChartCard>
      </div>
    </>
  );
}

const AXIS_WITH_NO_DEBT = { min: 0, max: 100 };

/** A chart's card: its title, the dates it covers, and its loading and error states. */
function ChartCard<T>({ title, period, hint, data, children }: {
  title: string; period: string; hint: string; data: Loaded<T>; children: (data: T) => ReactNode;
}) {
  const t = useTranslations('payments_dashboard');
  return (
    <section style={{ ...cardSurfaceStyle, padding: '20px 22px', minWidth: 0 }}>
      <h2 style={{ margin: 0, fontSize: 16, fontWeight: 600, color: 'var(--gd-text, #1a1a2e)' }}>{title}</h2>
      <div style={{ minHeight: 18, fontSize: 14, fontWeight: 600, color: 'var(--gd-text, #1a1a2e)', marginTop: 4, textTransform: 'capitalize' }}>{period}</div>
      <p style={{ ...noteStyle, margin: '4px 0 16px' }}>{hint}</p>
      {data === undefined ? <p style={noteStyle}>{t('loading')}</p>
        : data === null ? <p style={formErrorStyle}>{t('error_generic')}</p>
          : children(data)}
    </section>
  );
}

/** A ring with the total in its centre, beside a legend that always lists every part. */
function ShareChart({ rows, total, totalLabel, ariaLabel, empty }: {
  rows: ShareRow[]; total: string; totalLabel: string; ariaLabel: string; empty?: string;
}) {
  // The legend's swatches are the slices' own colours, resolved off the document once mounted.
  const [palette, setPalette] = useState<ChartTheme>(defaultChartTheme);
  useEffect(() => { setPalette(resolveChartTheme(cssVariableReader())); }, []);
  return (
    <>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'center' }}>
        <div style={{ position: 'relative', flex: '1 1 200px', minWidth: 0 }}>
          <DonutChart slices={drawnSlices(rows)} height={220} ariaLabel={`${ariaLabel}: ${total}`} />
          <div style={centreStyle}>
            <span style={{ fontSize: 17, fontWeight: 700, color: 'var(--gd-text, #1a1a2e)' }}>{total}</span>
            <span style={{ fontSize: 12, color: 'var(--gd-text-muted, #6b7280)' }}>{totalLabel}</span>
          </div>
        </div>
        <ul style={{ listStyle: 'none', margin: 0, padding: 0, flex: '1 1 200px', minWidth: 0, display: 'grid', gap: 8, fontSize: 13 }}>
          {rows.map((r) => (
            <li key={r.slice.id} style={{ display: 'flex', alignItems: 'baseline', gap: 8, color: 'var(--gd-text, #1a1a2e)' }}>
              <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 5, flex: '0 0 auto', background: sliceColor(palette, r.slice) }} />
              <span style={{ flex: '1 1 auto', minWidth: 0, overflowWrap: 'anywhere' }}>{r.slice.name}</span>
              <span style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>{r.amountLabel}</span>
              <span style={{ width: 52, textAlign: 'right', whiteSpace: 'nowrap', color: 'var(--gd-text-muted, #6b7280)' }}>{r.percentLabel}</span>
            </li>
          ))}
        </ul>
      </div>
      {empty && <p style={noteStyle}>{empty}</p>}
    </>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const gridStyle: React.CSSProperties = {
  display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 420px), 1fr))',
};

const noteStyle: React.CSSProperties = { margin: '12px 0 0', fontSize: 13, color: 'var(--gd-text-muted, #6b7280)' };

const centreStyle: React.CSSProperties = {
  position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center',
  justifyContent: 'center', pointerEvents: 'none',
};
