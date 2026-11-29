'use client';

// #3574 / #3575 — the **Progress** sub-tab of a Member's Nutrition tab and of their
// Training Plan tab, one dashboard over two measures: daily compliance for the
// current and previous week as a two-series bar chart (#3600), today's, the current
// week's and month's compliance, each
// item's (meal's, workout's) compliance over the last 30 days and the weekly trend
// by item. It reads `GET /members/:id/nutrition-progress` or `…/training-progress`
// (which decide every figure) and writes nothing; `nutritionProgressView.ts` and
// `trainingProgressView.ts` only shape the answer for the charts.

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
  type ComplianceBucket, type ComplianceDashboard, type ComplianceItem, type NutritionComplianceDashboard,
  complianceBars, dailyBarGroups, percentText, percentTick, trendAxisLabel, trendMonthGroups, trendSeries, trendYRange,
} from './nutritionProgressView';
import { WORKOUT_SERIES_PREFIX, type TrainingComplianceDashboard } from './trainingProgressView';

const WEEKDAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

/** What differs between the two dashboards: the route, the locale-key prefix and the per-item list. */
interface ComplianceKind {
  path: string;
  /** Every label is `members.<prefix>_<name>`. */
  prefix: 'nutrition_progress' | 'training_progress';
  /** The series id prefix of an item's trend line. */
  seriesPrefix: string;
  items: (d: ComplianceDashboard) => ComplianceItem[];
  itemsFrom: (d: ComplianceDashboard) => string;
}

const KINDS: Record<'nutrition' | 'training', ComplianceKind> = {
  nutrition: {
    path: 'nutrition-progress', prefix: 'nutrition_progress', seriesPrefix: 'meal',
    items: (d) => (d as NutritionComplianceDashboard).meals,
    itemsFrom: (d) => (d as NutritionComplianceDashboard).meals_from,
  },
  training: {
    path: 'training-progress', prefix: 'training_progress', seriesPrefix: WORKOUT_SERIES_PREFIX,
    items: (d) => (d as TrainingComplianceDashboard).workouts,
    itemsFrom: (d) => (d as TrainingComplianceDashboard).workouts_from,
  },
};

export function MemberNutritionProgress({ memberId }: { memberId: number | string }) {
  return <MemberComplianceProgress memberId={memberId} kind="nutrition" />;
}

export function MemberTrainingProgress({ memberId }: { memberId: number | string }) {
  return <MemberComplianceProgress memberId={memberId} kind="training" />;
}

function MemberComplianceProgress({ memberId, kind: kindId }: { memberId: number | string; kind: 'nutrition' | 'training' }) {
  const kind = KINDS[kindId];
  const tm = useTranslations('members');
  const t = (key: string, values?: Record<string, string | number>) => tm(`${kind.prefix}_${key}`, values);
  const { apiFetch } = useApiClient();
  const gym = useGymFormatSettings();
  const [data, setData] = useState<ComplianceDashboard | null>(null);
  const [failed, setFailed] = useState(false);
  const [hidden, setHidden] = useState<Set<string>>(new Set());

  useEffect(() => {
    apiFetch<ComplianceDashboard>(`/members/${memberId}/${kind.path}`)
      .then((r) => { setData(r); setFailed(false); })
      .catch(() => setFailed(true));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [memberId, kind.path]);

  const number = (n: number) => formatGymNumber(n, gym, 0);
  const pct = (v: number | null) => percentText(v, number);
  const month = (yyyyMm: string) => {
    const [y, m] = yyyyMm.split('-').map(Number);
    return monthTickLabel(Date.UTC(y, m - 1, 1), gym);
  };
  const dayMonth = (iso: string) => formatGymDayMonth(iso, gym);
  const tick = (v: number) => percentTick(v, number);
  const weekLabel = (b: ComplianceBucket) => t('week_of', { date: formatGymDateOnly(b.from, gym) });

  const visible = useMemo(
    () => new Set((data?.trend.series ?? []).map((s) => s.key).filter((k) => !hidden.has(k))),
    [data, hidden],
  );
  const series = useMemo(
    () => (data ? trendSeries(data, visible, { average: t('average'), week: weekLabel, number }, kind.seriesPrefix) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, visible, gym],
  );

  if (failed) return <p style={formErrorStyle}>{t('error')}</p>;
  if (!data) return <p style={cardMutedTextStyle}>{t('loading')}</p>;

  const toggle = (key: string) => setHidden((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  return (
    <div>
      <CardSection label={t('daily')} first>
        <BarChart
          bars={[]}
          groups={dailyBarGroups(data, {
            previous: t('previous_week'), current: t('current_week'),
            weekday: (i) => t(`day_${WEEKDAY_KEYS[i]}`), date: dayMonth, number,
          })}
          height={240}
          yRange={{ min: 0, max: 100 }}
          ariaLabel={t('daily')}
          valueAxisFormatter={tick}
        />
      </CardSection>

      <CardSection label={t('summary')}>
        <div style={tiles}>
          {([['today', data.day], ['this_week', data.week], ['this_month', data.month]] as const).map(([key, v]) => (
            <div key={key} style={tile}>
              <p style={cardSubLabelStyle}>{t(key)}</p>
              <p style={tileValue}>{pct(v.percent)}</p>
              <p style={cardMutedTextStyle}>{t('items_done', { done: number(v.completed), total: number(v.total) })}</p>
            </div>
          ))}
        </div>
      </CardSection>

      <CardSection label={t('by_item')}>
        <p style={cardMutedTextStyle}>{t('since', { date: formatGymDateOnly(kind.itemsFrom(data), gym) })}</p>
        {kind.items(data).length === 0
          ? <p style={cardMutedTextStyle}>{t('empty')}</p>
          : (
            <div style={halfWidth}>
              <BarChart bars={complianceBars(kind.items(data), number)} height={240} yRange={{ min: 0, max: 100 }} ariaLabel={t('by_item')} valueAxisFormatter={tick} />
            </div>
          )}
      </CardSection>

      <CardSection label={t('trend')}>
        {data.trend.series.length === 0 ? <p style={cardMutedTextStyle}>{t('empty')}</p> : (
          <>
            <div style={legend} role="group" aria-label={t('trend_legend')}>
              {data.trend.series.map((s) => (
                <label key={s.key} style={formCheckboxLabelStyle}>
                  <input type="checkbox" checked={!hidden.has(s.key)} onChange={() => toggle(s.key)} /> {s.name}
                </label>
              ))}
              <span style={cardMutedTextStyle}>{t('average_legend')}</span>
            </div>
            <LineChart
              series={series}
              height={280}
              ariaLabel={t('trend')}
              xAxisType="value"
              zoom={false}
              xRange={{ min: 0, max: data.trend.buckets.length - 1, interval: 1 }}
              yRange={trendYRange(series)}
              axisLabelFormatter={(x) => trendAxisLabel(data, x, dayMonth)}
              xAxisGroups={trendMonthGroups(data, month)}
              valueAxisFormatter={tick}
              legendPosition="bottom"
            />
          </>
        )}
      </CardSection>
    </div>
  );
}

/**
 * #3600 — half the dashboard's width on a wide screen, the whole of it below 840px
 * (the clamp switches between the two with no media query, which inline styles lack).
 */
const halfWidth: React.CSSProperties = { width: 'clamp(50%, calc((840px - 100%) * 999), 100%)' };
const tiles: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 12 };
const tile: React.CSSProperties = { ...innerCardStyle, flex: '1 1 160px', padding: 12 };
const tileValue: React.CSSProperties = { margin: '4px 0', fontSize: 28, fontWeight: 700 };
const legend: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', marginBottom: 8 };
