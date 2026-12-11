'use client';

import { useEffect, useState } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { useRouter, useSearchParams } from 'next/navigation';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { useToast } from '@/components/Toast';
import { btnStyle } from '@/components/ui';
import { secondaryTextColor, mutedTextColor, cardBackgroundColor } from '@/components/formChrome';
import { FilterBar, FilterField, filterButtonStyle, filterControlStyle } from '@/components/FilterBar';
import { sortableHeaderTextStyle } from '@/components/SortableHeader';
import { LIST_DIVIDER_COLOR, LIST_HEADER_BACKGROUND, listHeaderCellStyle, listSurfaceStyle } from '@/components/listChrome';

interface AuditRow {
  id: number;
  gym_name: string | null;
  actor_user_id: string | null;
  actor_name: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  entity_name: string | null;
  previous_values: any;
  new_values: any;
  source: string | null;
  ip: string | null;
  user_agent: string | null;
  created_at: string;
}

interface AuditMeta {
  entityTypes: { value: string; label: string }[];
  actions: string[];
}

const PAGE = 50;
const SOURCES = ['admin', 'employee', 'customer', 'system', 'provider'];

/**
 * #66: one audit table, two scopes. 'gym' shows the active gym's events and is
 * open to gym admins; 'all' is the platform-wide view (Cordel section), guarded
 * to superadmins here and again in the API, with an extra Gym column.
 * #69: snapshot columns (actor_name, entity_name), dropdown filters, enriched display.
 * #642: entity_type / entity_id / entity_name can be preset from the query string,
 * so other pages can deep-link straight to one record's history.
 */
export default function AuditLogView({ scope }: { scope: 'gym' | 'all' }) {
  const t = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { apiFetch } = useApiClient();
  const { activeGymId, activeGym, loading: gymLoading, isSuperadmin } = useGym();
  const { toast } = useToast();

  const [rows, setRows]           = useState<AuditRow[]>([]);
  const [total, setTotal]         = useState(0);
  const [loading, setLoading]     = useState(true);
  const [meta, setMeta]           = useState<AuditMeta>({ entityTypes: [], actions: [] });
  const [offset, setOffset]       = useState(0);
  const [entityType, setEntityType] = useState(searchParams.get('entity_type') ?? '');
  const [entityId, setEntityId]     = useState(searchParams.get('entity_id') ?? '');
  const [entityName, setEntityName] = useState(searchParams.get('entity_name') ?? '');
  const [actor, setActor]         = useState('');
  const [action, setAction]       = useState('');
  const [source, setSource]       = useState('');
  const [from, setFrom]           = useState('');
  const [to, setTo]               = useState('');
  const [expanded, setExpanded]   = useState<number | null>(null);

  const platformScope = scope === 'all';
  const canView = platformScope ? isSuperadmin : isSuperadmin || activeGym?.role === 'admin';
  useEffect(() => { if (!gymLoading && !canView) router.replace(`/${locale}`); }, [gymLoading, canView]);

  useEffect(() => {
    if (!activeGymId || !canView) return;
    apiFetch<AuditMeta>('/audit-logs/meta').then(setMeta).catch(() => {});
  }, [activeGymId, canView]);

  async function load() {
    if (!activeGymId) { setLoading(false); return; }
    setLoading(true);
    try {
      const q = new URLSearchParams();
      if (platformScope) q.set('scope', 'all');
      if (entityType) q.set('entity_type', entityType);
      if (entityId)   q.set('entity_id', entityId);
      if (entityName) q.set('entity_name', entityName);
      if (actor)      q.set('actor', actor);
      if (action)     q.set('action', action);
      if (source)     q.set('source', source);
      if (from)       q.set('from', from);
      if (to)         q.set('to', to);
      q.set('limit', String(PAGE));
      q.set('offset', String(offset));
      const data = await apiFetch<{ items: AuditRow[]; total: number }>(`/audit-logs?${q}`);
      setRows(data.items); setTotal(data.total);
    } catch (err: any) { toast(err.message ?? t('audit.error_generic')); }
    finally { setLoading(false); }
  }

  useEffect(() => {
    if (!gymLoading && canView) load();
  }, [activeGymId, gymLoading, canView, entityType, entityId, entityName, actor, action, source, from, to, offset]);

  function resetFilters() {
    setEntityType(''); setEntityId(''); setEntityName(''); setActor('');
    setAction(''); setSource(''); setFrom(''); setTo('');
    setOffset(0);
  }

  if (gymLoading || !canView) return null;

  const cols = platformScope ? 7 : 6;

  return (
    <div>
      <h1 style={{ margin: '0 0 16px' }}>{platformScope ? t('audit.title_platform') : t('audit.title')}</h1>

      {/* #3932: the Nutrition Plan Templates filter bar — labelled filters in
          FilterBar, the controls wearing filterControlStyle. */}
      <FilterBar>
        <FilterField label={t('audit.filter_entity_type')} htmlFor="audit-entity-type">
          <select id="audit-entity-type" value={entityType} onChange={(e) => { setEntityType(e.target.value); setOffset(0); }} style={filterControlStyle}>
            <option value="">{t('audit.filter_all')}</option>
            {meta.entityTypes.map((et) => (
              <option key={et.value} value={et.value}>{et.label}</option>
            ))}
          </select>
        </FilterField>
        <FilterField label={t('audit.filter_entity_id')} htmlFor="audit-entity-id">
          <input id="audit-entity-id" value={entityId} onChange={(e) => { setEntityId(e.target.value); setOffset(0); }}
                 style={{ ...filterControlStyle, width: 120 }} placeholder={t('audit.filter_entity_id_placeholder')} />
        </FilterField>
        <FilterField label={t('audit.filter_entity_name')} htmlFor="audit-entity-name">
          <input id="audit-entity-name" value={entityName} onChange={(e) => { setEntityName(e.target.value); setOffset(0); }}
                 style={filterControlStyle} placeholder={t('audit.filter_entity_name_placeholder')} />
        </FilterField>
        <FilterField label={t('audit.filter_actor')} htmlFor="audit-actor">
          <input id="audit-actor" value={actor} onChange={(e) => { setActor(e.target.value); setOffset(0); }}
                 style={filterControlStyle} placeholder={t('audit.filter_actor_placeholder')} />
        </FilterField>
        <FilterField label={t('audit.filter_action')} htmlFor="audit-action">
          <select id="audit-action" value={action} onChange={(e) => { setAction(e.target.value); setOffset(0); }} style={filterControlStyle}>
            <option value="">{t('audit.filter_all')}</option>
            {meta.actions.map((a) => (
              <option key={a} value={a}>{t(`audit.action.${a}`, { fallback: a })}</option>
            ))}
          </select>
        </FilterField>
        <FilterField label={t('audit.filter_source')} htmlFor="audit-source">
          <select id="audit-source" value={source} onChange={(e) => { setSource(e.target.value); setOffset(0); }} style={filterControlStyle}>
            <option value="">{t('audit.filter_all')}</option>
            {SOURCES.map((s) => (
              <option key={s} value={s}>{t(`audit.source.${s}`, { fallback: s })}</option>
            ))}
          </select>
        </FilterField>
        <FilterField label={t('audit.filter_from')} htmlFor="audit-from">
          <input id="audit-from" type="date" value={from} onChange={(e) => { setFrom(e.target.value); setOffset(0); }} style={filterControlStyle} />
        </FilterField>
        <FilterField label={t('audit.filter_to')} htmlFor="audit-to">
          <input id="audit-to" type="date" value={to} onChange={(e) => { setTo(e.target.value); setOffset(0); }} style={filterControlStyle} />
        </FilterField>
        <button type="button" onClick={resetFilters} style={filterButtonStyle}>
          {t('audit.filter_reset')}
        </button>
      </FilterBar>

      {loading ? <p>{t('audit.loading')}</p> : rows.length === 0 ? <p>{t('audit.empty')}</p> : (
        <div style={listSurfaceStyle}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ textAlign: 'left', borderBottom: `1px solid ${LIST_DIVIDER_COLOR}` }}>
                <th style={th}>{t('audit.col_when')}</th>
                {platformScope && <th style={th}>{t('audit.col_gym')}</th>}
                <th style={th}>{t('audit.col_actor')}</th>
                <th style={th}>{t('audit.col_action')}</th>
                <th style={th}>{t('audit.col_entity')}</th>
                <th style={th}>{t('audit.col_source')}</th>
                <th style={{ ...th, width: 80 }}></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <>
                  <tr key={r.id} style={{ borderTop: `1px solid ${LIST_DIVIDER_COLOR}` }}>
                    <td style={td}>{r.created_at.slice(0, 19).replace('T', ' ')}</td>
                    {platformScope && <td style={td}>{r.gym_name ?? '—'}</td>}
                    <td style={td}>{r.actor_name ?? t('audit.unknown_user')}</td>
                    <td style={td}>{t(`audit.action.${r.action}`, { fallback: r.action })}</td>
                    <td style={td}>
                      <span style={{ fontSize: 11, color: mutedTextColor, fontFamily: 'monospace' }}>
                        {r.entity_type}#{r.entity_id ?? '—'}
                      </span>
                      <div style={{ fontSize: 13, marginTop: 2, color: r.entity_name ? undefined : mutedTextColor }}>
                        {r.entity_name ?? t('audit.unknown')}
                      </div>
                    </td>
                    <td style={td}>{r.source ? t(`audit.source.${r.source}`, { fallback: r.source }) : '—'}</td>
                    <td style={td}>
                      <button onClick={() => setExpanded(expanded === r.id ? null : r.id)}
                              style={{ background: 'none', border: '1px solid #ccc', borderRadius: 4, padding: '4px 10px', cursor: 'pointer', fontSize: 12 }}>
                        {expanded === r.id ? '−' : '+'}
                      </button>
                    </td>
                  </tr>
                  {expanded === r.id && (
                    <tr>
                      <td colSpan={cols} style={{ padding: 12, background: cardBackgroundColor }}>
                        <div style={{ display: 'flex', gap: 12 }}>
                          <div style={{ flex: 1 }}>
                            <div style={diffHead}>{t('audit.previous')}</div>
                            <pre style={diffCode}>{JSON.stringify(r.previous_values ?? null, null, 2)}</pre>
                          </div>
                          <div style={{ flex: 1 }}>
                            <div style={diffHead}>{t('audit.next')}</div>
                            <pre style={diffCode}>{JSON.stringify(r.new_values ?? null, null, 2)}</pre>
                          </div>
                        </div>
                        <div style={{ marginTop: 8, fontSize: 12, color: secondaryTextColor, display: 'flex', gap: 16, flexWrap: 'wrap' }}>
                          {r.ip && <span>IP: {r.ip}</span>}
                          {r.source && <span>{t('audit.col_source')}: {r.source}</span>}
                          {r.actor_user_id && <span style={{ fontFamily: 'monospace' }}>uid: {r.actor_user_id}</span>}
                        </div>
                      </td>
                    </tr>
                  )}
                </>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div style={{ marginTop: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <span style={{ fontSize: 13, color: secondaryTextColor }}>
          {t('audit.page_info', { start: offset + 1, end: Math.min(offset + PAGE, total), total })}
        </span>
        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={() => setOffset(Math.max(0, offset - PAGE))} disabled={offset === 0} style={btnStyle('#888')}>‹</button>
          <button onClick={() => setOffset(offset + PAGE)} disabled={offset + PAGE >= total} style={btnStyle('#888')}>›</button>
        </div>
      </div>
    </div>
  );
}

// #3932: the Nutrition Plan Templates header — a list header cell's padding
// with the reference type (14px bold, not uppercased) under one hairline.
const th: React.CSSProperties = { ...listHeaderCellStyle, ...sortableHeaderTextStyle };
const td: React.CSSProperties = { padding: '10px 16px', fontSize: 13, fontVariantNumeric: 'tabular-nums' };
const diffHead: React.CSSProperties = { fontSize: 11, fontWeight: 600, color: secondaryTextColor, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 4 };
// #4308: the expanded row is the card's own surface and its two JSON panels the
// Theme's app background (the list header band's tone), so neither is a white
// block on a dark Theme. Text inherits the card's colour.
const diffCode: React.CSSProperties = { background: LIST_HEADER_BACKGROUND, padding: 8, borderRadius: 4, fontSize: 11, overflow: 'auto', maxHeight: 300, margin: 0 };
