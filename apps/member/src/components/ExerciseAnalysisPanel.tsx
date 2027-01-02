'use client';

import { type CSSProperties, useCallback, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { LineChart } from '@gymdesk/charts';
import {
  type ExerciseAnalysis, type ProgressView,
  VIEW_UNIT_KEYS, axisDay, defaultWeightIndex, sessionChartPoints, sessionRange, valueText, viewPoints,
} from '@/lib/exerciseAnalysis';
import { formatGymDateOnly, formatGymNumber } from '@/lib/gymFormat';
import { inputStyle, memberTheme, primaryButtonStyle, secondaryButtonStyle } from '@/lib/memberChrome';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';

const DAY_MS = 86_400_000;
/** Records by weight listed before *Show all*. */
const SHORT_LIST = 5;

/**
 * #4914 — one exercise's charts and personal records in My Progress. The sessions are drawn as
 * separate points, never joined: nothing is known of what happened between two of them.
 */
export function ExerciseAnalysisPanel({ name, analysis }: { name: string; analysis: ExerciseAnalysis }) {
  const t = useTranslations();
  const gym = useGymFormatSettings();
  const [chosen, setChosen] = useState<ProgressView | null>(null);
  const [weightIndex, setWeightIndex] = useState(() => defaultWeightIndex(analysis.reps_by_weight));
  const view = chosen ?? analysis.views[0] ?? null;
  const unit = view ? t(VIEW_UNIT_KEYS[view]) : '';
  const note = t('progress.point_incomplete');
  const points = useMemo(() => (view ? viewPoints(analysis, view, weightIndex) : []), [analysis, view, weightIndex]);
  const chartPoints = useMemo(() => sessionChartPoints(points, unit, note, gym), [points, unit, note, gym]);
  const axisLabel = useCallback((ms: number) => axisDay(ms, gym), [gym]);
  const axisValue = useCallback((value: number) => (view === 'reps' && !Number.isInteger(value) ? '' : formatGymNumber(value, gym)), [gym, view]);

  if (!view) return <p style={styles.note}>{t('progress.no_views')}</p>;

  const kg = t('progress.unit_kg');
  const weightName = (weight: number | null) => (weight === null ? t('progress.no_weight') : valueText(weight, kg, gym));
  const groups = analysis.reps_by_weight;
  const noWeights = view === 'reps' && groups.length === 1 && groups[0].weight === null;

  return (
    <>
      <div role="tablist" aria-label={t('progress.chart_aria', { name })} style={styles.tabs}>
        {analysis.views.map((v) => (
          <button
            key={v}
            type="button"
            role="tab"
            aria-selected={v === view}
            onClick={() => setChosen(v)}
            style={{ ...styles.tab, ...(v === view ? styles.tabActive : null) }}
          >
            {t(`progress.view_${v}`)}
          </button>
        ))}
      </div>
      <div role="tabpanel" aria-label={t(`progress.view_${view}`)} style={styles.panel}>
        <p style={styles.note}>{t(noWeights ? 'progress.view_reps_hint_no_weight' : `progress.view_${view}_hint`)}</p>
        {view === 'reps' && groups.length > 1 && (
          <label style={styles.field}>
            <span style={styles.label}>{t('progress.weight_used')}</span>
            <select style={inputStyle} value={weightIndex} onChange={(e) => setWeightIndex(Number(e.target.value))}>
              {groups.map((g, i) => <option key={g.weight ?? 'none'} value={i}>{weightName(g.weight)}</option>)}
            </select>
          </label>
        )}
        {view === 'reps' && groups.length === 1 && groups[0].weight !== null && (
          <p style={styles.note}>{t('progress.weight_used')}: {weightName(groups[0].weight)}</p>
        )}
        <LineChart
          points={chartPoints}
          pointsOnly
          height={200}
          ariaLabel={`${t('progress.chart_aria', { name })}: ${t(`progress.view_${view}`)}`}
          axisLabelFormatter={axisLabel}
          valueAxisFormatter={axisValue}
          xMinInterval={DAY_MS}
          xRange={sessionRange(points)}
        />
        {/* The chart is a canvas: its points, for a screen reader. */}
        <ul style={styles.srOnly}>
          {chartPoints.map((p) => <li key={p.x}>{[p.label, p.valueLabel, ...(p.detailLines ?? [])].join(', ')}</li>)}
        </ul>
        {points.length === 1 && <p style={styles.note}>{t('progress.one_session')}</p>}
        {view === 'volume' && analysis.sets_without_volume > 0 && (
          <p style={styles.note}>{t('progress.volume_incomplete', { count: analysis.sets_without_volume })}</p>
        )}
      </div>
      <PersonalRecords analysis={analysis} />
    </>
  );
}

function PersonalRecords({ analysis }: { analysis: ExerciseAnalysis }) {
  const t = useTranslations();
  const gym = useGymFormatSettings();
  const [all, setAll] = useState(false);
  const { max_weight, max_session_volume, reps_by_weight } = analysis.records;
  const kg = t('progress.unit_kg');
  const shown = all ? reps_by_weight : reps_by_weight.slice(0, SHORT_LIST);
  const rows = [
    ...(max_weight ? [{ label: t('progress.record_weight'), value: valueText(max_weight.value, kg, gym), date: max_weight.logged_date }] : []),
    ...(max_session_volume ? [{ label: t('progress.record_volume'), value: valueText(max_session_volume.value, kg, gym), date: max_session_volume.logged_date }] : []),
    ...shown.map((r) => ({
      label: r.weight === null ? t('progress.record_reps') : t('progress.record_reps_at', { weight: valueText(r.weight, kg, gym) }),
      value: valueText(r.value, t('progress.unit_reps'), gym),
      date: r.logged_date,
    })),
  ];
  if (rows.length === 0) return null;
  return (
    <section style={styles.panel}>
      <span style={styles.label}>{t('progress.records')}</span>
      <ul style={styles.records}>
        {rows.map((r) => (
          <li key={r.label} style={styles.record}>
            <span style={styles.recordLabel}>{r.label}</span>
            <span style={styles.recordValue}>
              {r.value} <span style={styles.recordDate}>{formatGymDateOnly(r.date, gym)}</span>
            </span>
          </li>
        ))}
      </ul>
      {reps_by_weight.length > SHORT_LIST && !all && (
        <button type="button" onClick={() => setAll(true)} style={styles.more}>
          {t('progress.records_show_all', { count: reps_by_weight.length })}
        </button>
      )}
    </section>
  );
}

const styles: Record<string, CSSProperties> = {
  tabs: { display: 'flex', gap: 8, flexWrap: 'wrap' },
  tab: { ...secondaryButtonStyle, padding: '6px 12px', borderRadius: 8, fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', opacity: 0.7 },
  tabActive: { ...primaryButtonStyle, opacity: 1 },
  panel: { display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 },
  note: { margin: 0, fontSize: 13, color: memberTheme.textMuted },
  field: { display: 'flex', flexDirection: 'column', gap: 4, maxWidth: 220 },
  label: { fontSize: 11, fontWeight: 700, letterSpacing: '0.05em', textTransform: 'uppercase', color: memberTheme.textSecondary },
  records: { listStyle: 'none', margin: 0, padding: 0 },
  record: { display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: '2px 12px', padding: '6px 0', borderTop: `1px solid ${memberTheme.separator}`, fontSize: 13 },
  recordLabel: { color: memberTheme.textSecondary },
  recordValue: { fontWeight: 700, color: memberTheme.text },
  recordDate: { fontWeight: 400, color: memberTheme.textMuted, marginLeft: 6 },
  more: { alignSelf: 'flex-start', background: 'none', border: 'none', padding: 0, color: memberTheme.textSecondary, textDecoration: 'underline', cursor: 'pointer', font: 'inherit', fontSize: 13 },
  srOnly: { position: 'absolute', width: 1, height: 1, margin: -1, padding: 0, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' },
};
