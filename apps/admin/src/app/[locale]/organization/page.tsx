'use client';

/**
 * #4219: Organization → General → Dashboard. Read-only; every figure is the
 * server's (`GET /organization/dashboard/summary`) and this page only lays it
 * out — members, staff and held events per center, the family count, and two
 * donuts over the last 90 days. Colours are the active Theme's only.
 */

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import {
  DonutChart, type ChartTheme, cssVariableReader, defaultChartTheme, resolveChartTheme, seriesColor,
} from '@gymdesk/charts';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDateOnly, formatGymNumber } from '@/lib/gymFormat';
import { cardSurfaceStyle } from '@/components/ui';
import { cardMutedTextStyle, formErrorStyle } from '@/components/formChrome';
import { filterControlStyle } from '@/components/FilterBar';
import {
  activityEventSlices, averageLabel, centerEventSlices, hasEvents, selectedCenter,
  type OrganizationSummary,
} from './organizationDashboardView';

const muted = 'var(--gd-text-muted, #6b7280)';
const text = 'var(--gd-text, #1a1a2e)';

export default function OrganizationDashboard() {
  const t = useTranslations('organization_dashboard');
  const locale = useLocale();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const { activeGymId, loading: gymLoading } = useGym();
  const { canRead } = useModuleAccess('ORGANIZATION');
  const gym = useGymFormatSettings();

  const [data, setData] = useState<OrganizationSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [centerId, setCenterId] = useState<number | null>(null);
  const [palette, setPalette] = useState<ChartTheme>(defaultChartTheme);
  useEffect(() => { setPalette(resolveChartTheme(cssVariableReader())); }, []);

  useEffect(() => {
    if (gymLoading) return;
    if (!canRead) router.replace(`/${locale}`);
  }, [gymLoading, canRead]);

  useEffect(() => {
    if (!gymLoading && canRead) load();
  }, [activeGymId, gymLoading]);

  async function load() {
    if (!activeGymId) { setLoading(false); return; }
    setLoading(true);
    setFailed(false);
    try {
      setData(await apiFetch<OrganizationSummary>('/organization/dashboard/summary'));
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }

  const eventLine = (events: string, average: string) => t('events_tooltip', { events, average });
  const selected = data ? selectedCenter(data.centers, centerId) : null;
  const centerSlices = data ? centerEventSlices(data.centers, gym, eventLine) : [];

  return (
    <div>
      <h1 style={{ margin: '0 0 4px' }}>{t('title')}</h1>
      <p style={{ margin: '0 0 24px', color: muted, fontSize: 14 }}>{t('subtitle')}</p>

      {loading ? (
        <p style={cardMutedTextStyle}>{t('loading')}</p>
      ) : failed || !data ? (
        <p style={formErrorStyle}>
          {t('error_generic')}{' '}
          <button type="button" onClick={load} style={linkButtonStyle}>{t('retry')}</button>
        </p>
      ) : (
        <>
          <h2 style={sectionTitleStyle}>{t('overview')}</h2>
          <div style={gridStyle}>
            <Kpi label={t('families')} value={formatGymNumber(data.families, gym, 0)} hint={t('families_hint')} />
            <Kpi label={t('centers')} value={formatGymNumber(data.centers.length, gym, 0)} />
          </div>

          <h2 style={{ ...sectionTitleStyle, marginTop: 28 }}>{t('by_center')}</h2>
          <div style={{ ...cardStyle, padding: 0, overflowX: 'auto' }}>
            {data.centers.length === 0 ? (
              <p style={{ ...cardMutedTextStyle, padding: '16px 22px' }}>{t('no_centers')}</p>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
                <thead>
                  <tr>
                    <th style={thStyle}>{t('col_center')}</th>
                    <th style={{ ...thStyle, textAlign: 'right' }}>{t('col_members')}</th>
                    <th style={{ ...thStyle, textAlign: 'right' }}>{t('col_staff')}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.centers.map((c) => (
                    <tr key={c.id} data-testid={`org-center-${c.id}`}>
                      <td style={tdStyle}>{c.name}</td>
                      <td style={{ ...tdStyle, textAlign: 'right' }}>{formatGymNumber(c.members, gym, 0)}</td>
                      <td style={{ ...tdStyle, textAlign: 'right' }}>{formatGymNumber(c.staff, gym, 0)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <p style={{ ...cardMutedTextStyle, marginTop: 8 }}>{t('by_center_hint')}</p>

          <h2 style={{ ...sectionTitleStyle, marginTop: 28 }}>
            {t('events_title', { days: data.window.days })}
          </h2>
          <p style={{ ...cardMutedTextStyle, margin: '-4px 0 12px' }}>
            {t('events_window', { from: formatGymDateOnly(data.window.from, gym), to: formatGymDateOnly(data.window.to, gym) })}
          </p>
          <div style={{ display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
            <div style={cardStyle}>
              <div style={labelStyle}>{t('events_by_center')}</div>
              {data.centers.length === 0 ? (
                <p style={{ ...cardMutedTextStyle, marginTop: 12 }}>{t('no_centers')}</p>
              ) : (
                <>
                  {hasEvents(data.centers) ? (
                    <DonutChart slices={centerSlices} height={220} ariaLabel={t('events_by_center_aria')} />
                  ) : (
                    <p style={{ ...cardMutedTextStyle, marginTop: 12 }}>{t('no_events')}</p>
                  )}
                  <ul style={legendListStyle}>
                    {data.centers.map((c) => {
                      const slice = centerSlices.findIndex((s) => s.id === `center-${c.id}`);
                      return (
                        <li key={c.id} style={legendItemStyle}>
                          <Swatch color={slice >= 0 ? seriesColor(palette, slice) : null} />
                          <span style={legendNameStyle} title={c.name}>{c.name}</span>
                          <span style={{ color: muted, whiteSpace: 'nowrap' }}>
                            {t('legend_line', { events: formatGymNumber(c.events, gym, 0), average: averageLabel(c.avg_attendees, gym) })}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </div>

            <div style={cardStyle}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <div style={labelStyle}>{t('events_for_center')}</div>
                {data.centers.length > 0 && selected && (
                  <select
                    aria-label={t('select_center')}
                    value={selected.id}
                    onChange={(e) => setCenterId(Number(e.target.value))}
                    style={{ ...filterControlStyle, minWidth: 160 }}
                  >
                    {data.centers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                )}
              </div>
              {!selected ? (
                <p style={{ ...cardMutedTextStyle, marginTop: 12 }}>{t('no_centers')}</p>
              ) : (
                <SelectedCenter
                  key={selected.id}
                  center={selected}
                  palette={palette}
                  slices={activityEventSlices(selected, gym, t('other_events'), eventLine)}
                  eventsLabel={t('events_held')}
                  averageLabelText={t('avg_attendees')}
                  events={formatGymNumber(selected.events, gym, 0)}
                  average={averageLabel(selected.avg_attendees, gym)}
                  emptyText={t('no_events_center')}
                  ariaLabel={t('events_for_center_aria', { center: selected.name })}
                />
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function SelectedCenter({
  center, palette, slices, eventsLabel, averageLabelText, events, average, emptyText, ariaLabel,
}: {
  center: { events: number };
  palette: ChartTheme;
  slices: ReturnType<typeof activityEventSlices>;
  eventsLabel: string;
  averageLabelText: string;
  events: string;
  average: string;
  emptyText: string;
  ariaLabel: string;
}) {
  return (
    <>
      <div style={{ display: 'flex', gap: 24, marginTop: 12 }}>
        <div>
          <div style={{ ...cardMutedTextStyle }}>{eventsLabel}</div>
          <div style={bigValueStyle}>{events}</div>
        </div>
        <div>
          <div style={{ ...cardMutedTextStyle }}>{averageLabelText}</div>
          <div style={bigValueStyle}>{average}</div>
        </div>
      </div>
      {center.events === 0 ? (
        <p style={{ ...cardMutedTextStyle, marginTop: 12 }}>{emptyText}</p>
      ) : (
        <>
          <DonutChart slices={slices} height={220} ariaLabel={ariaLabel} />
          <ul style={legendListStyle}>
            {slices.map((s, i) => (
              <li key={s.id} style={legendItemStyle}>
                <Swatch color={seriesColor(palette, i)} />
                <span style={legendNameStyle} title={s.name}>{s.name}</span>
                <span style={{ color: muted, whiteSpace: 'nowrap' }}>{s.valueLabel}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function Swatch({ color }: { color: string | null }) {
  return (
    <span
      aria-hidden="true"
      style={{
        width: 8, height: 8, borderRadius: 4, flex: '0 0 auto',
        background: color ?? 'var(--gd-input-border, #e5e7eb)',
      }}
    />
  );
}

function Kpi({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div style={cardStyle}>
      <div style={labelStyle}>{label}</div>
      <div style={{ fontSize: 36, fontWeight: 700, color: text, marginTop: 12, lineHeight: 1.1 }}>{value}</div>
      {hint && <div style={{ fontSize: 12, color: muted, marginTop: 6 }}>{hint}</div>}
    </div>
  );
}

const labelStyle: React.CSSProperties = { fontSize: 14, fontWeight: 600, color: text };
const bigValueStyle: React.CSSProperties = { fontSize: 28, fontWeight: 700, color: text, lineHeight: 1.2 };
const sectionTitleStyle: React.CSSProperties = {
  margin: '0 0 12px', fontSize: 12, fontWeight: 600, color: 'var(--gd-section-heading-text, #888888)',
  textTransform: 'uppercase', letterSpacing: '0.04em',
};
const gridStyle: React.CSSProperties = { display: 'grid', gap: 16, gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' };
const cardStyle: React.CSSProperties = { ...cardSurfaceStyle, padding: '20px 22px' };
const thStyle: React.CSSProperties = {
  textAlign: 'left', padding: '10px 22px', fontSize: 12, fontWeight: 600, color: muted,
  borderBottom: '1px solid var(--gd-input-border, #e5e7eb)',
};
const tdStyle: React.CSSProperties = { padding: '10px 22px', color: text, borderBottom: '1px solid var(--gd-input-border, #e5e7eb)' };
const legendListStyle: React.CSSProperties = { listStyle: 'none', margin: '12px 0 0', padding: 0, display: 'grid', gap: 6 };
const legendItemStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, minWidth: 0 };
const legendNameStyle: React.CSSProperties = { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: text };
const linkButtonStyle: React.CSSProperties = {
  background: 'none', border: 'none', padding: 0, color: 'var(--gd-link, #2563eb)', cursor: 'pointer', textDecoration: 'underline', font: 'inherit',
};
