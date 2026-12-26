'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { apiErrorMessage, useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { useToast } from '@/components/Toast';
import { CrudModal } from '@/components/CrudModal';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { StatusBadge } from '@/components/StatusBadge';
import { canWriteModule, gymRoles } from '@/config/permissions';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDateTime } from '@/lib/gymFormat';
import { dangerBtnStyle, primaryBtnSmall, primaryBtnStyle } from '@/components/ui';
import { LIST_DIVIDER_COLOR, listNameBadgeStyle } from '@/components/listChrome';
import { FilterBar, FilterField, filterButtonStyle, filterControlStyle } from '@/components/FilterBar';
import { SortableHeaderLabel, headerAriaSort, sortableHeaderTextStyle } from '@/components/SortableHeader';
import type { ListSort } from '@/lib/listSort';

// ─── Types ────────────────────────────────────────────────────────────────────

type EntityType =
  | 'member'
  | 'staff'
  | 'membership_plan'
  | 'promotion'
  | 'center'
  | 'space'
  | 'product'
  | 'exercise'
  | 'workout_template'
  | 'training_plan_template'
  | 'nutrition_plan_template'
  | 'theme';

const ENTITY_TYPES: EntityType[] = [
  'member',
  'staff',
  'membership_plan',
  'promotion',
  'center',
  'space',
  'product',
  'exercise',
  'workout_template',
  'training_plan_template',
  'nutrition_plan_template',
  'theme',
];

interface RecycleBinItem {
  entity_type: EntityType;
  id: number;
  name: string;
  description: string | null;
  created_at: string;
  created_by: string | null;
  deleted_by: string | null;
  deleted_at: string;
  /** #4783: until when a deleted person can be restored; null when no limit applies. */
  restorable_until: string | null;
  /** #4783: set once their personal data was erased; the record can no longer be restored. */
  personal_data_erased_at: string | null;
}

/** #4783: the records whose personal data can be erased on request. */
const isPerson = (type: EntityType): type is 'member' | 'staff' => type === 'member' || type === 'staff';

interface RecycleBinList {
  items: RecycleBinItem[];
  total: number;
  limit: number;
  offset: number;
  anonymize_after_years: number;
}

interface EntityDetail extends Record<string, unknown> {
  id: number;
  name: string;
  description?: string | null;
  status?: string | null;
  lifecycle_status?: string | null;
  enrollment_status?: string | null;
  starts_at?: string | null;
  ends_at?: string | null;
  stackable?: boolean | number | null;
  capacity?: number | null;
  notes?: string | null;
  opening_time?: string | null;
  closing_time?: string | null;
  number_of_sessions?: number | null;
  price?: string | null;
  validity_days?: number | null;
  phone?: string | null;
  email?: string | null;
  address_line_1?: string | null;
  address_line_2?: string | null;
  city?: string | null;
  country?: string | null;
  video_url?: string | null;
  image_url?: string | null;
  created_at: string;
  created_by?: string | null;
  modified_at?: string | null;
  modified_by?: string | null;
  deleted_at: string;
  deleted_by?: string | null;
}

type SortKey = 'entity_type' | 'name' | 'deleted_at';
const LIMIT = 25;

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function RecycleBinPage() {
  const t = useTranslations('recycle_bin');
  const tStatus = useTranslations('status');
  const { activeGym, isSuperadmin, loading: gymLoading } = useGym();
  const { apiFetch } = useApiClient();
  const fmt = useGymFormatSettings();
  const { toast } = useToast();

  const activeGymId = activeGym?.id;
  const canWrite = isSuperadmin || (activeGym?.role != null && canWriteModule(gymRoles(activeGym), 'SYSTEM'));

  // ─── Filter / sort state ───────────────────────────────────────────────────
  const [entityTypeFilter, setEntityTypeFilter] = useState<EntityType | ''>('');
  const [q, setQ] = useState('');
  const [deletedByFilter, setDeletedByFilter] = useState('');
  const [fromFilter, setFromFilter] = useState('');
  const [toFilter, setToFilter] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('deleted_at');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [offset, setOffset] = useState(0);

  // ─── Data state ────────────────────────────────────────────────────────────
  const [items, setItems] = useState<RecycleBinItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);

  // ─── Details ───────────────────────────────────────────────────────────────
  const [detailItem, setDetailItem] = useState<RecycleBinItem | null>(null);
  const [detail, setDetail] = useState<EntityDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // ─── Recovery ──────────────────────────────────────────────────────────────
  const [recovering, setRecovering] = useState<RecycleBinItem | null>(null);
  const [recoverSaving, setRecoverSaving] = useState(false);

  // ─── Erasure (#4783) ───────────────────────────────────────────────────────
  const [erasing, setErasing] = useState<RecycleBinItem | null>(null);
  const [eraseSaving, setEraseSaving] = useState(false);
  const [keptYears, setKeptYears] = useState(0);

  // ─── Load ──────────────────────────────────────────────────────────────────
  const load = useCallback(async () => {
    if (!activeGymId) { setLoading(false); return; }
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (entityTypeFilter) params.set('entity_type', entityTypeFilter);
      if (q.trim()) params.set('q', q.trim());
      if (deletedByFilter.trim()) params.set('deleted_by', deletedByFilter.trim());
      if (fromFilter) params.set('from', fromFilter);
      if (toFilter) params.set('to', toFilter);
      params.set('sort', sortKey);
      params.set('dir', sortDir);
      params.set('limit', String(LIMIT));
      params.set('offset', String(offset));
      const res = await apiFetch<RecycleBinList>(`/recycle-bin?${params.toString()}`);
      setItems(res.items);
      setTotal(res.total);
      setKeptYears(res.anonymize_after_years);
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setLoading(false);
    }
  }, [activeGymId, entityTypeFilter, q, deletedByFilter, fromFilter, toFilter, sortKey, sortDir, offset]);

  useEffect(() => { if (!gymLoading) load(); }, [gymLoading, load]);
  useEffect(() => { setOffset(0); }, [entityTypeFilter, q, deletedByFilter, fromFilter, toFilter, sortKey, sortDir]);

  // ─── Open details ──────────────────────────────────────────────────────────
  async function openDetail(item: RecycleBinItem) {
    setDetailItem(item);
    setDetail(null);
    setDetailLoading(true);
    try {
      const d = await apiFetch<EntityDetail>(`/recycle-bin/${item.entity_type}/${item.id}`);
      setDetail(d);
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
      setDetailItem(null);
    } finally {
      setDetailLoading(false);
    }
  }

  // ─── Recover ───────────────────────────────────────────────────────────────
  async function handleRecover() {
    if (!recovering) return;
    setRecoverSaving(true);
    try {
      await apiFetch(`/recycle-bin/${recovering.entity_type}/${recovering.id}/recover`, { method: 'POST' });
      toast(t('recover_success'), 'success');
      setRecovering(null);
      setDetailItem(null);
      setDetail(null);
      load();
    } catch (err: any) {
      toast(refusalMessage(err));
    } finally {
      setRecoverSaving(false);
    }
  }

  // ─── Erase personal data ───────────────────────────────────────────────────
  async function handleErase() {
    if (!erasing) return;
    setEraseSaving(true);
    try {
      await apiFetch(`/recycle-bin/${erasing.entity_type}/${erasing.id}/erase`, { method: 'POST' });
      toast(t('erase_success'), 'success');
      load();
    } catch (err: any) {
      toast(refusalMessage(err));
    } finally {
      setErasing(null);
      setEraseSaving(false);
    }
  }

  /** A refusal the API names by code is worded here; anything else keeps the API's sentence. */
  function refusalMessage(err: any): string {
    const key = `error_${err?.body?.error}`;
    return t.has(key) ? t(key) : apiErrorMessage(err) ?? t('error_generic');
  }

  // ─── Sort toggle ───────────────────────────────────────────────────────────
  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir('desc');
    }
  }

  // ─── Helpers ───────────────────────────────────────────────────────────────
  function fmtDate(iso: string | null | undefined): string {
    if (!iso) return '—';
    const d = new Date(iso);
    return isNaN(d.getTime()) ? '—' : formatGymDateTime(d, fmt);
  }

  const totalPages = Math.ceil(total / LIMIT);
  const currentPage = Math.floor(offset / LIMIT) + 1;

  return (
    // #3924: the page fills the content area beside the sidebar; AppShell's <main> already
    // carries the app's page padding, so the page adds neither a padding nor a max width.
    <div>
      <h1 style={{ fontSize: 22, fontWeight: 700, marginBottom: 20 }}>{t('title')}</h1>

      {/* ─── Filters ─────────────────────────────────────────────────────────
          #3932: the Nutrition Plan Templates filter bar — every filter is a
          labelled FilterField, the controls wear filterControlStyle. */}
      <FilterBar>
        <FilterField label={t('col_entity_type')} htmlFor="recycle-type">
          <select
            id="recycle-type"
            value={entityTypeFilter}
            onChange={(e) => setEntityTypeFilter(e.target.value as EntityType | '')}
            style={filterControlStyle}
          >
            <option value="">{t('filter_all_types')}</option>
            {ENTITY_TYPES.map((et) => (
              <option key={et} value={et}>{t(`entity_${et}`)}</option>
            ))}
          </select>
        </FilterField>

        <FilterField label={t('filter_search_label')} htmlFor="recycle-search">
          <input
            id="recycle-search"
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t('filter_search')}
            style={{ ...filterControlStyle, minWidth: 200 }}
          />
        </FilterField>

        <FilterField label={t('col_deleted_by')} htmlFor="recycle-deleted-by">
          <input
            id="recycle-deleted-by"
            type="text"
            value={deletedByFilter}
            onChange={(e) => setDeletedByFilter(e.target.value)}
            placeholder={t('filter_deleted_by')}
            style={{ ...filterControlStyle, width: 160 }}
          />
        </FilterField>

        <FilterField label={t('filter_from')} htmlFor="recycle-from">
          <input
            id="recycle-from"
            type="date"
            value={fromFilter}
            onChange={(e) => setFromFilter(e.target.value)}
            style={filterControlStyle}
          />
        </FilterField>
        <FilterField label={t('filter_to')} htmlFor="recycle-to">
          <input
            id="recycle-to"
            type="date"
            value={toFilter}
            onChange={(e) => setToFilter(e.target.value)}
            style={filterControlStyle}
          />
        </FilterField>

        {(entityTypeFilter || q || deletedByFilter || fromFilter || toFilter) && (
          <button
            type="button"
            onClick={() => { setEntityTypeFilter(''); setQ(''); setDeletedByFilter(''); setFromFilter(''); setToFilter(''); }}
            style={filterButtonStyle}
          >
            {t('filter_clear')}
          </button>
        )}
      </FilterBar>

      {/* ─── Table ─────────────────────────────────────────────────────────── */}
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead>
            <tr style={{ borderBottom: `1px solid ${LIST_DIVIDER_COLOR}` }}>
              <SortHeader label={t('col_entity_type')} sortKey="entity_type" current={sortKey} dir={sortDir} onToggle={toggleSort} />
              <SortHeader label={t('col_name')} sortKey="name" current={sortKey} dir={sortDir} onToggle={toggleSort} />
              <th style={thStyle}>{t('col_description')}</th>
              <th style={thStyle}>{t('col_deleted_by')}</th>
              <SortHeader label={t('col_deleted_at')} sortKey="deleted_at" current={sortKey} dir={sortDir} onToggle={toggleSort} />
              <th style={thStyle}>{t('col_restorable_until')}</th>
              <th style={{ ...thStyle, width: 100 }}></th>
            </tr>
          </thead>
          <tbody>
            {loading && (
              <tr><td colSpan={7} style={{ padding: '24px 16px', color: '#888', textAlign: 'center' }}>{t('loading')}</td></tr>
            )}
            {!loading && items.length === 0 && (
              <tr><td colSpan={7} style={{ padding: '24px 16px', color: '#888', textAlign: 'center' }}>{t('empty')}</td></tr>
            )}
            {!loading && items.map((item) => (
              <tr
                key={`${item.entity_type}-${item.id}`}
                style={{ borderBottom: '1px solid var(--gd-card-border, #f0f0f0)', cursor: 'pointer' }}
                onClick={() => openDetail(item)}
              >
                <td style={tdStyle}>
                  <EntityTypeBadge entityType={item.entity_type} label={t(`entity_${item.entity_type}`)} />
                </td>
                <td style={{ ...tdStyle, maxWidth: 240 }}>
                  <div style={{ fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.name}</div>
                  <div style={{ fontSize: 11, color: '#aaa', marginTop: 2, whiteSpace: 'nowrap' }}>
                    {t('details_created_by')}: {item.created_by ?? '—'} · {fmtDate(item.created_at)}
                  </div>
                </td>
                {/* #3924: the description takes the width the other columns leave (width 100% +
                    maxWidth 0 makes an auto-layout cell absorb the spare width and truncate). */}
                <td
                  style={{ ...tdStyle, color: '#888', width: '100%', maxWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                  title={item.description ?? undefined}
                >
                  {item.description ?? '—'}
                </td>
                <td style={{ ...tdStyle, color: '#666' }}>{item.deleted_by ?? '—'}</td>
                <td style={{ ...tdStyle, color: '#666', whiteSpace: 'nowrap' }}>{fmtDate(item.deleted_at)}</td>
                <td style={{ ...tdStyle, color: '#666', whiteSpace: 'nowrap' }}>
                  {item.personal_data_erased_at ? t('restore_erased') : fmtDate(item.restorable_until)}
                </td>
                <td style={tdStyle} onClick={(e) => e.stopPropagation()}>
                  {canWrite && !item.personal_data_erased_at && (
                    <button
                      onClick={() => setRecovering(item)}
                      style={primaryBtnSmall()}
                    >
                      {t('action_recover')}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* ─── Pagination ────────────────────────────────────────────────────── */}
      {total > LIMIT && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 16, justifyContent: 'flex-end', fontSize: 13, color: '#666' }}>
          <span>{currentPage} / {totalPages}</span>
          <button
            onClick={() => setOffset(Math.max(0, offset - LIMIT))}
            disabled={offset === 0}
            style={pagerStyle(offset === 0)}
          >←</button>
          <button
            onClick={() => setOffset(offset + LIMIT)}
            disabled={offset + LIMIT >= total}
            style={pagerStyle(offset + LIMIT >= total)}
          >→</button>
        </div>
      )}

      {/* ─── Details modal ─────────────────────────────────────────────────── */}
      <CrudModal
        open={detailItem !== null}
        title={detailItem ? `${t(`entity_${detailItem.entity_type}`)}: ${detailItem.name}` : ''}
        error={null}
        saving={false}
        hideSave
        cancelLabel={t('details_close')}
        saveLabel=""
        onCancel={() => { setDetailItem(null); setDetail(null); }}
        onSave={() => { setDetailItem(null); setDetail(null); }}
        extraFooter={
          canWrite && detailItem && !detailItem.personal_data_erased_at ? (
            <>
              {isPerson(detailItem.entity_type) && (
                <button
                  onClick={() => { setErasing(detailItem); setDetailItem(null); setDetail(null); }}
                  style={dangerBtnStyle()}
                >
                  {t('action_erase')}
                </button>
              )}
              <button
                onClick={() => { setRecovering(detailItem); setDetailItem(null); setDetail(null); }}
                style={primaryBtnStyle()}
              >
                {t('action_recover')}
              </button>
            </>
          ) : undefined
        }
      >
        {detailLoading && <p style={{ color: '#888', fontSize: 14 }}>{t('loading')}</p>}
        {!detailLoading && detail && detailItem && (
          <EntityDetailContent entityType={detailItem.entity_type} detail={detail} t={t} tStatus={tStatus} fmtDate={fmtDate} />
        )}
      </CrudModal>

      {/* ─── Recovery confirm ──────────────────────────────────────────────── */}
      <ConfirmDialog
        open={recovering !== null}
        message={`${t('confirm_recover_title')}\n\n${t('confirm_recover_body')}`}
        confirmLabel={recoverSaving ? '…' : t('confirm_recover')}
        cancelLabel={t('cancel')}
        onConfirm={handleRecover}
        onCancel={() => setRecovering(null)}
      />

      {/* ─── Erase confirm (#4783) ─────────────────────────────────────────── */}
      <ConfirmDialog
        open={erasing !== null}
        title={erasing ? t('confirm_erase_title', { name: erasing.name }) : undefined}
        message={t('confirm_erase_body')}
        details={
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 14, lineHeight: 1.5 }}>
            <p style={{ margin: 0 }}>{t(erasing?.entity_type === 'staff' ? 'confirm_erase_staff_removed' : 'confirm_erase_member_removed')}</p>
            <p style={{ margin: 0 }}>{t('confirm_erase_kept', { years: keptYears })}</p>
          </div>
        }
        confirmLabel={eraseSaving ? '…' : t('confirm_erase')}
        cancelLabel={t('cancel')}
        busy={eraseSaving}
        onConfirm={handleErase}
        onCancel={() => setErasing(null)}
      />
    </div>
  );
}

// ─── EntityDetailContent ──────────────────────────────────────────────────────

function EntityDetailContent({
  entityType, detail, t, tStatus, fmtDate,
}: {
  entityType: EntityType;
  detail: EntityDetail;
  t: ReturnType<typeof useTranslations>;
  tStatus: ReturnType<typeof useTranslations>;
  fmtDate: (iso: string | null | undefined) => string;
}) {
  const rows: { label: string; value: React.ReactNode }[] = [];

  rows.push({ label: t('details_name'), value: detail.name });

  if (detail.description !== undefined) {
    rows.push({ label: t('details_description'), value: detail.description ?? '—' });
  }

  switch (entityType) {
    case 'member':
    case 'staff':
      if (detail.email) rows.push({ label: t('details_email'), value: detail.email as string });
      if (detail.phone) rows.push({ label: t('details_phone'), value: detail.phone as string });
      break;
    case 'membership_plan':
      if (detail.lifecycle_status) rows.push({ label: t('details_lifecycle_status'), value: <StatusBadge status={detail.lifecycle_status as string} label={tStatus(detail.lifecycle_status as string)} /> });
      if (detail.enrollment_status) rows.push({ label: t('details_enrollment_status'), value: tStatus(detail.enrollment_status as string) });
      break;

    case 'promotion':
      if (detail.lifecycle_status) rows.push({ label: t('details_lifecycle_status'), value: <StatusBadge status={detail.lifecycle_status as string} label={tStatus(detail.lifecycle_status as string)} /> });
      rows.push({ label: t('details_starts_at'), value: fmtDate(detail.starts_at as string) });
      rows.push({ label: t('details_ends_at'), value: fmtDate(detail.ends_at as string) });
      rows.push({ label: t('details_stackable'), value: detail.stackable ? t('details_yes') : t('details_no') });
      break;

    case 'center':
      if (detail.phone) rows.push({ label: t('details_phone'), value: detail.phone as string });
      if (detail.email) rows.push({ label: t('details_email'), value: detail.email as string });
      {
        const addrParts = [detail.address_line_1, detail.address_line_2, detail.city, detail.country].filter(Boolean);
        if (addrParts.length) rows.push({ label: t('details_address'), value: addrParts.join(', ') });
      }
      if (detail.status) rows.push({ label: t('details_status'), value: <StatusBadge status={detail.status as string} label={tStatus(detail.status as string)} /> });
      break;

    case 'space':
      if (detail.capacity != null) rows.push({ label: t('details_capacity'), value: String(detail.capacity) });
      if (detail.status) rows.push({ label: t('details_status'), value: <StatusBadge status={detail.status as string} label={tStatus(detail.status as string)} /> });
      if (detail.opening_time) rows.push({ label: t('details_opening_time'), value: detail.opening_time as string });
      if (detail.closing_time) rows.push({ label: t('details_closing_time'), value: detail.closing_time as string });
      if (detail.notes) rows.push({ label: t('details_notes'), value: detail.notes as string });
      break;

    // #949 stage 3: the API calls this entity type `product`. It carried the
    // entity's previous name through two renames, and this branch still said
    // `class_package` — the name before both — which is why filtering by it
    // 400d and no detail row ever matched. The fields are the Product's own:
    // `units` is the sessions a Session-type package contains, `amount` its
    // price.
    case 'product':
      if (detail.units != null) rows.push({ label: t('details_sessions'), value: String(detail.units) });
      if (detail.amount != null) rows.push({ label: t('details_price'), value: String(detail.amount) });
      if (detail.validity_days != null) rows.push({ label: t('details_validity_days'), value: String(detail.validity_days) });
      if (detail.status) rows.push({ label: t('details_status'), value: <StatusBadge status={detail.status as string} label={tStatus(detail.status as string)} /> });
      if (detail.notes) rows.push({ label: t('details_notes'), value: detail.notes as string });
      break;

    case 'exercise':
      if (detail.status) rows.push({ label: t('details_status'), value: <StatusBadge status={detail.status as string} label={tStatus(detail.status as string)} /> });
      if (detail.video_url) rows.push({ label: t('details_video_url'), value: detail.video_url as string });
      if (detail.image_url) rows.push({ label: t('details_image_url'), value: detail.image_url as string });
      break;

    case 'workout_template':
      if (detail.status) rows.push({ label: t('details_status'), value: <StatusBadge status={detail.status as string} label={tStatus(detail.status as string)} /> });
      if (detail.notes) rows.push({ label: t('details_notes'), value: detail.notes as string });
      break;

    case 'training_plan_template':
    case 'nutrition_plan_template':
      if (detail.status) rows.push({ label: t('details_status'), value: <StatusBadge status={detail.status as string} label={tStatus(detail.status as string)} /> });
      break;

    case 'theme':
      if (detail.status) rows.push({ label: t('details_status'), value: <StatusBadge status={detail.status as string} label={tStatus(detail.status as string)} /> });
      break;
  }

  rows.push({ label: '__divider__', value: null });
  rows.push({ label: t('details_created_at'), value: fmtDate(detail.created_at) });
  if (detail.created_by !== undefined) rows.push({ label: t('details_created_by'), value: detail.created_by ?? '—' });
  if (detail.modified_at) rows.push({ label: t('details_modified_at'), value: fmtDate(detail.modified_at) });
  if (detail.modified_by) rows.push({ label: t('details_modified_by'), value: detail.modified_by as string });
  rows.push({ label: t('details_deleted_at'), value: fmtDate(detail.deleted_at) });
  if (detail.deleted_by !== undefined) rows.push({ label: t('details_deleted_by'), value: detail.deleted_by ?? '—' });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      {rows.map((row, i) =>
        row.label === '__divider__' ? (
          <hr key={i} style={{ border: 'none', borderTop: '1px solid var(--gd-card-border, #eee)', margin: '4px 0' }} />
        ) : (
          <DetailRow key={i} label={row.label} value={row.value} />
        )
      )}
    </div>
  );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function SortHeader({
  label, sortKey: key, current, dir, onToggle,
}: {
  label: string;
  sortKey: SortKey;
  current: SortKey;
  dir: 'asc' | 'desc';
  onToggle: (k: SortKey) => void;
}) {
  // #3932: the Nutrition Plan Templates header — the shared sortable label
  // (▲/▼ on the active column, aria-sort); the click keeps this page's order.
  const sort: ListSort<SortKey> = { key: current, direction: dir };
  return (
    <th style={thStyle} aria-sort={headerAriaSort(sort, key)}>
      <SortableHeaderLabel label={label} sortKey={key} sort={sort} onSort={onToggle} />
    </th>
  );
}



function EntityTypeBadge({ entityType: _entityType, label }: { entityType: EntityType; label: string }) {
  // #2267: one neutral badge look shared with the lists; no per-type hues.
  return (
    <span style={{ ...listNameBadgeStyle, marginLeft: 0, display: 'inline-block', padding: '2px 8px', fontWeight: 600 }}>
      {label}
    </span>
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', gap: 12 }}>
      <span style={{ color: '#888', fontSize: 13, width: 150, flexShrink: 0, paddingTop: 1 }}>{label}</span>
      <span style={{ fontSize: 13, flex: 1, wordBreak: 'break-word' }}>{value ?? '—'}</span>
    </div>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

// #3932: the Nutrition Plan Templates header type (14px bold, not uppercased).
const thStyle: React.CSSProperties = {
  padding: '8px 12px', textAlign: 'left', whiteSpace: 'nowrap', ...sortableHeaderTextStyle,
};
const tdStyle: React.CSSProperties = {
  padding: '10px 12px', verticalAlign: 'middle',
};
const pagerStyle = (disabled: boolean): React.CSSProperties => ({
  background: '#fff', border: '1px solid #ccc', borderRadius: 6, padding: '4px 12px',
  cursor: disabled ? 'default' : 'pointer', color: disabled ? '#bbb' : '#333', fontSize: 16,
});
