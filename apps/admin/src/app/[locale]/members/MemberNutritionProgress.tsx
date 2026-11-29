'use client';

// #3574 — the **Progress** sub-tab of a Member's Nutrition tab: daily compliance for
// the current and previous week, the current week's and month's compliance, each
// meal's compliance over the last 30 days and the weekly trend by meal. It reads
// `GET /members/:id/nutrition-progress` (which decides every figure) and writes
// nothing; `nutritionProgressView.ts` only shapes the answer for the charts.

import React, { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { BarChart, LineChart } from '@gymdesk/charts';
import { useApiClient } from '@/lib/apiClient';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDateOnly, formatGymDayMonth, formatGymNumber } from '@/lib/gymFormat';
import { monthTickLabel } from '@/lib/monthAxis';
import { CardSection } from '@/components/CardSection';
import {
  cardMutedTextStyle, cardSubLabelStyle, formCheckboxLabelStyle, formErrorStyle, innerCardStyle,
} from '@/components/formChrome';
import {
  type ComplianceBucket, type ComplianceDay, type NutritionComplianceDashboard,
  mealBars, percentText, trendAxisLabel, trendSeries, trendYRange,
} from './nutritionProgressView';

const WEEKDAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

export function MemberNutritionProgress({ memberId }: { memberId: number | string }) {
  const t = useTranslations('members');
  const { apiFetch } = useApiClient();
  const gym = useGymFormatSettings();
  const [data, setData] = useState<NutritionComplianceDashboard | null>(null);
  const [failed, setFailed] = useState(false);
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  useEffect(() => {
    apiFetch<NutritionComplianceDashboard>(`/members/${memberId}/nutrition-progress`)
      .then((r) => { setData(r); setFailed(false); })
      .catch(() => setFailed(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberId]);

  const number = (n: number) => formatGymNumber(n, gym, 0);
  const pct = (v: number | null) => percentText(v, number);
  const month = (yyyyMm: string) => {
    const [y, m] = yyyyMm.split('-').map(Number);
    return monthTickLabel(Date.UTC(y, m - 1, 1), gym);
  };
  const weekLabel = (b: ComplianceBucket) => t('nutrition_progress_week_of', { month: month(b.month), week: b.week });

  const visible = useMemo(
    () => new Set((data?.trend.series ?? []).map((s) => s.key).filter((k) => !hidden.has(k))),
    [data, hidden],
  );
  const series = useMemo(
    () => (data ? trendSeries(data, visible, { average: t('nutrition_progress_average'), week: weekLabel, number }) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, visible, gym],
  );

  if (failed) return <p style={formErrorStyle}>{t('nutrition_progress_error')}</p>;
  if (!data) return <p style={cardMutedTextStyle}>{t('nutrition_progress_loading')}</p>;

  const toggle = (key: string) => setHidden((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const weekRow = (label: string, days: ComplianceDay[]) => (
    <tr>
      <th scope="row" style={rowHead}>{label}</th>
      {days.map((d) => (
        <td key={d.date} style={cell} title={formatGymDayMonth(d.date, gym)}>
          <span style={d.future ? cardMutedTextStyle : undefined}>{d.future ? '' : pct(d.percent)}</span>
        </td>
      ))}
    </tr>
  );

  return (
    <div>
      <CardSection label={t('nutrition_progress_daily')} first>
        <div style={{ overflowX: 'auto' }}>
          <table style={table}>
            <thead>
              <tr>
                <th style={rowHead} />
                {WEEKDAY_KEYS.map((k) => <th key={k} scope="col" style={colHead}>{t(`nutrition_progress_day_${k}`)}</th>)}
              </tr>
            </thead>
            <tbody>
              {weekRow(t('nutrition_progress_current_week'), data.current_week_days)}
              {weekRow(t('nutrition_progress_previous_week'), data.previous_week_days)}
            </tbody>
          </table>
        </div>
      </CardSection>

      <CardSection label={t('nutrition_progress_summary')}>
        <div style={tiles}>
          {([['nutrition_progress_this_week', data.week], ['nutrition_progress_this_month', data.month]] as const).map(([key, v]) => (
            <div key={key} style={tile}>
              <p style={cardSubLabelStyle}>{t(key)}</p>
              <p style={tileValue}>{pct(v.percent)}</p>
              <p style={cardMutedTextStyle}>{t('nutrition_progress_meals_done', { done: number(v.completed), total: number(v.total) })}</p>
            </div>
          ))}
        </div>
      </CardSection>

      <CardSection label={t('nutrition_progress_by_meal')}>
        <p style={cardMutedTextStyle}>{t('nutrition_progress_since', { date: formatGymDateOnly(data.meals_from, gym) })}</p>
        {data.meals.length === 0
          ? <p style={cardMutedTextStyle}>{t('nutrition_progress_empty')}</p>
          : <BarChart bars={mealBars(data, number)} height={240} yRange={{ min: 0, max: 100 }} ariaLabel={t('nutrition_progress_by_meal')} valueAxisFormatter={(v) => `${number(v)} %`} />}
      </CardSection>

      <CardSection label={t('nutrition_progress_trend')}>
        {data.trend.series.length === 0 ? <p style={cardMutedTextStyle}>{t('nutrition_progress_empty')}</p> : (
          <>
            <div style={legend} role="group" aria-label={t('nutrition_progress_trend_legend')}>
              {data.trend.series.map((s) => (
                <label key={s.key} style={formCheckboxLabelStyle}>
                  <input type="checkbox" checked={!hidden.has(s.key)} onChange={() => toggle(s.key)} /> {s.name}
                </label>
              ))}
              <span style={cardMutedTextStyle}>{t('nutrition_progress_average_legend')}</span>
            </div>
            <LineChart
              series={series}
              height={280}
              ariaLabel={t('nutrition_progress_trend')}
              xAxisType="value"
              zoom={false}
              xRange={{ min: 0, max: data.trend.buckets.length - 1, interval: 1 }}
              yRange={trendYRange(series)}
              axisLabelFormatter={(x) => trendAxisLabel(data, x, month)}
              legendPosition="bottom"
            />
          </>
        )}
      </CardSection>
    </div>
  );
}

const table: React.CSSProperties = { borderCollapse: 'collapse', width: '100%', fontSize: 13 };
const colHead: React.CSSProperties = { ...cardSubLabelStyle, textAlign: 'center', padding: '4px 6px' };
const rowHead: React.CSSProperties = { ...cardSubLabelStyle, textAlign: 'left', padding: '4px 6px', whiteSpace: 'nowrap' };
const cell: React.CSSProperties = { textAlign: 'center', padding: '6px', borderTop: '1px solid var(--gd-border, #e5e7eb)' };
const tiles: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 12 };
const tile: React.CSSProperties = { ...innerCardStyle, flex: '1 1 160px', padding: 12 };
const tileValue: React.CSSProperties = { margin: '4px 0', fontSize: 28, fontWeight: 700 };
const legend: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', marginBottom: 8 };
