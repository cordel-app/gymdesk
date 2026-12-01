'use client';

// #1227 stage 1 — the Member's Professional Services section.
//
// One row per Professional Service the gym has switched on, with the balance
// the booking gate itself reads (`GET /members/:id/professional-services/wallet`
// — the existing derived balance, never a second one) and a per-row ⋮ menu:
// `Edit` opens an inline form where staff enter the desired final balance
// (the API stores the signed delta with the balance before and after) and
// expanding the card lists the history: adjustments and spent / returned sessions.
//
// Everything is decided by the API; this file formats. A read-only role sees
// the balances and the history, with `Edit` disabled and explained.
// #2666: the per-card actions are a `⋮` menu — Details (a read-only modal in
// the purchased Product's Details shape: `CrudModal` + `CardDetailRow`) and
// Edit (the same inline balance editor) — and the section spans the full
// width of the tab.
// #2605 stage 3: the balance reads `5 items (0 available + 5 booked)` — the
// wallet's `total_items`, `available_items` and `booked_items`, never a figure
// summed here; Edit sets the total.

import React, { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { useModuleAccess } from '@/lib/useModuleAccess';
import { primaryBtnSmall } from '@/components/ui';
import {
  cardMutedTextStyle,
  formControlStyle,
  formErrorStyle,
  formFieldLabelStyle,
  inlineActionsRowStyle,
  innerCardStyle,
  secondaryBtnSmall,
} from '@/components/formChrome';
import { ProfessionalServiceImageModal } from '@/components/professionalServices/ProfessionalServiceImageModal';
import { ContextMenu } from '@/components/ContextMenu';
import { CrudModal } from '@/components/CrudModal';
import { CardDetailRow } from '@/components/CardDetailRow';
import { formatGymDateTime } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { historyEntryMemberName } from './professionalServiceHistoryView';

interface WalletRow {
  professional_service_id: number;
  name: string;
  image_thumbnail_url?: string | null;
  image_url?: string | null;
  display_description?: string | null;
  total_items: number;
  booked_items: number;
  available_items: number;
}

interface HistoryEntry {
  kind: 'adjustment' | 'consumption' | 'grant';
  at: string;
  quantity: number;
  reason: string | null;
  balance_before: number | null;
  balance_after: number | null;
  actor: string | null;
  // #3734: a grant's source (the Product, Membership Plan or Promotion).
  source_name?: string | null;
  // #2670 stage 3: the family member the entry was recorded for (who booked).
  member_id?: number | null;
  member_name?: string | null;
}

const CONSUMPTION_REASONS = ['attendance', 'late_cancel', 'no_show', 'event_start', 'returned'];
// #3734: the API's `GRANT_HISTORY_REASONS` (domain/professionalServiceAdjustments.ts).
const GRANT_REASONS = ['class_package', 'product_purchase', 'recurring_product', 'plan_allowance', 'promotion', 'plan_renewal'];

export function MemberProfessionalServices({ memberId }: { memberId: number }) {
  const t = useTranslations('members');
  const gymFmt = useGymFormatSettings();
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  const { canWrite, readOnlyTitle } = useModuleAccess('MEMBERS');
  const [rows, setRows] = useState<WalletRow[] | null>(null);
  const [imageRow, setImageRow] = useState<WalletRow | null>(null);
  const [detailRow, setDetailRow] = useState<WalletRow | null>(null);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [historyId, setHistoryId] = useState<number | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [balance, setBalance] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      setRows(await apiFetch<WalletRow[]>(`/members/${memberId}/professional-services/wallet`));
    } catch {
      setRows([]);
    }
  }, [apiFetch, memberId]);

  useEffect(() => { void load(); }, [load]);

  async function openHistory(serviceId: number) {
    if (historyId === serviceId) { setHistoryId(null); return; }
    setHistoryId(serviceId);
    try {
      setHistory(await apiFetch<HistoryEntry[]>(`/members/${memberId}/professional-services/${serviceId}/history`));
    } catch {
      setHistory([]);
    }
  }

  function startEdit(row: WalletRow) {
    setEditingId(row.professional_service_id);
    setBalance(String(row.total_items));
    setReason('');
    setError(null);
  }

  async function save(serviceId: number) {
    const value = Number(balance);
    if (balance.trim() === '' || !Number.isInteger(value) || value < 0) {
      setError(t('prof_services_balance_invalid'));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await apiFetch(`/members/${memberId}/professional-services/${serviceId}/adjust`, {
        method: 'POST',
        body: JSON.stringify({ new_balance: value, reason: reason.trim() || null }),
      });
      toast(t('prof_services_saved'), 'success');
      setEditingId(null);
      await load();
      if (historyId === serviceId) {
        setHistory(await apiFetch<HistoryEntry[]>(`/members/${memberId}/professional-services/${serviceId}/history`));
      }
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : t('prof_services_save_failed'));
    } finally {
      setSaving(false);
    }
  }

  function historyLabel(h: HistoryEntry): string {
    if (h.kind === 'adjustment') return t('prof_services_history_adjustment');
    if (h.kind === 'grant') {
      return GRANT_REASONS.includes(h.reason ?? '')
        ? t(`prof_services_history_${h.reason}`)
        : t('prof_services_history_grant');
    }
    return CONSUMPTION_REASONS.includes(h.reason ?? '')
      ? t(`prof_services_history_${h.reason}`)
      : t('prof_services_history_consumption');
  }

  if (rows === null) return <p style={cardMutedTextStyle}>{t('prof_services_loading')}</p>;
  if (rows.length === 0) return <p style={cardMutedTextStyle}>{t('prof_services_empty')}</p>;

  return (
    <div style={{ width: '100%' }}>
      <CrudModal
        open={detailRow !== null}
        title={detailRow?.name ?? ''}
        hideSave
        cancelLabel={t('close')}
        saveLabel=""
        onCancel={() => setDetailRow(null)}
        onSave={() => setDetailRow(null)}
      >
        {detailRow && (
          <div style={{ padding: '8px 0' }}>
            <CardDetailRow label={t('prof_services_detail_name')} value={detailRow.name} />
            <CardDetailRow
              label={t('prof_services_detail_description')}
              value={detailRow.display_description || t('prof_services_no_description')}
            />
            <CardDetailRow label={t('prof_services_detail_total')} value={String(detailRow.total_items)} />
            <CardDetailRow label={t('prof_services_detail_available')} value={String(detailRow.available_items)} />
            <CardDetailRow label={t('prof_services_detail_booked')} value={String(detailRow.booked_items)} />
          </div>
        )}
      </CrudModal>
      <ProfessionalServiceImageModal
        target={imageRow ? { name: imageRow.name, imageUrl: imageRow.image_url ?? imageRow.image_thumbnail_url, description: imageRow.display_description } : null}
        onClose={() => setImageRow(null)}
        closeLabel={t('prof_services_close')}
        noImageLabel={t('prof_services_no_image')}
        noDescriptionLabel={t('prof_services_no_description')}
      />
      {rows.map((row) => {
        const id = row.professional_service_id;
        return (
          <div key={id} style={innerCardStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              {/* #1780: the header is the expand/collapse control; the history
                  is read from the card itself, no menu item needed. */}
              <button
                type="button"
                aria-expanded={historyId === id}
                aria-label={`${row.name} – ${t('prof_services_history')}`}
                onClick={() => void openHistory(id)}
                style={{
                  display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1,
                  background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                  textAlign: 'left', color: 'inherit', font: 'inherit',
                }}
              >
                <span aria-hidden="true" style={{ width: 12 }}>{historyId === id ? '▾' : '▸'}</span>
                {row.image_thumbnail_url && (
                  <span
                    role="button" tabIndex={0} aria-label={row.name} style={{ cursor: 'zoom-in', display: 'inline-flex' }}
                    onClick={(e) => { e.stopPropagation(); e.preventDefault(); setImageRow(row); }}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); setImageRow(row); } }}
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={row.image_thumbnail_url}
                      alt=""
                      style={{ width: 36, height: 36, borderRadius: '50%', objectFit: 'cover', flexShrink: 0 }}
                    />
                  </span>
                )}
                <span style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 500, fontSize: 14 }}>{row.name}</div>
                  <div style={cardMutedTextStyle}>
                    {t('prof_services_balance_line', { total: row.total_items, available: row.available_items, booked: row.booked_items })}
                  </div>
                </span>
              </button>
              {/* #2666: Details and Edit live in the card's ⋮ menu; Edit is
                  disabled and explained for a read-only role (#613). */}
              <ContextMenu
                ariaLabel={t('prof_services_actions_for', { service: row.name })}
                items={[
                  { kind: 'details' as const, label: t('action_details'), onClick: () => setDetailRow(row) },
                  {
                    kind: 'edit' as const, label: t('prof_services_edit'),
                    onClick: () => startEdit(row),
                    disabled: !canWrite || editingId === id,
                    title: canWrite ? undefined : readOnlyTitle,
                  },
                ]}
              />
            </div>

            {editingId === id && (
              <div style={{ marginTop: 10 }}>
                <label style={formFieldLabelStyle}>
                  {t('prof_services_new_balance')}
                  <input
                    type="number"
                    min={0}
                    step={1}
                    value={balance}
                    onChange={(e) => setBalance(e.target.value)}
                    style={formControlStyle}
                    disabled={saving}
                  />
                </label>
                <label style={{ ...formFieldLabelStyle, marginTop: 8 }}>
                  {t('prof_services_reason')}
                  <input
                    type="text"
                    maxLength={255}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    style={formControlStyle}
                    disabled={saving}
                  />
                </label>
                {error && <div style={formErrorStyle}>{error}</div>}
                <div style={inlineActionsRowStyle}>
                  <button type="button" style={primaryBtnSmall()} disabled={saving} onClick={() => void save(id)}>
                    {t('prof_services_save')}
                  </button>
                  <button type="button" style={secondaryBtnSmall} disabled={saving} onClick={() => setEditingId(null)}>
                    {t('prof_services_cancel')}
                  </button>
                </div>
              </div>
            )}

            {historyId === id && (
              <div style={{ marginTop: 10 }}>
                {history.length === 0 ? (
                  <p style={cardMutedTextStyle}>{t('prof_services_history_empty')}</p>
                ) : (
                  history.map((h, i) => {
                    const familyMember = historyEntryMemberName(h, memberId);
                    return (
                    <div key={i} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 13, padding: '3px 0' }}>
                      <span>{formatGymDateTime(h.at, gymFmt)}</span>
                      <strong>{h.quantity > 0 ? `+${h.quantity}` : h.quantity}</strong>
                      <span>{historyLabel(h)}</span>
                      {h.balance_before !== null && h.balance_after !== null && (
                        <span style={cardMutedTextStyle}>{h.balance_before} → {h.balance_after}</span>
                      )}
                      {h.kind === 'adjustment' && h.reason && <span style={cardMutedTextStyle}>{h.reason}</span>}
                      {h.kind === 'grant' && h.source_name && <span style={cardMutedTextStyle}>{h.source_name}</span>}
                      {familyMember && (
                        <span style={cardMutedTextStyle}>{t('prof_services_history_member', { name: familyMember })}</span>
                      )}
                      {h.actor && <span style={cardMutedTextStyle}>{h.actor}</span>}
                    </div>
                    );
                  })
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
