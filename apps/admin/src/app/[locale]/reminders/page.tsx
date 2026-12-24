'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymDateTime } from '@/lib/gymFormat';
import type { StaffReminder } from '@/lib/staffReminders';
import { cardSurfaceStyle, primaryBtnStyle } from '@/components/ui';
import { cardMutedTextStyle } from '@/components/formChrome';
import { CardGrid } from '@/components/CardGrid';
import { CommunicationIcon } from '@/components/communicationIcons';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ContextMenu, type ContextMenuItem } from '@/components/ContextMenu';
import { StatusBadge } from '@/components/StatusBadge';
import { useToast } from '@/components/Toast';
import {
  ReminderDetailsModal, ReminderDueWarning, ReminderFormModal, useReminderDueText, useReminderRecipientsText,
} from '@/components/home/ReminderModals';

// #4746 — Home → View Pending Reminders. The API decides which reminders the
// caller may read (`GET /staff-reminders`) and which they may edit (`can_edit`).
export default function RemindersPage() {
  const t = useTranslations('reminders');
  const { apiFetch } = useApiClient();
  const { activeGymId } = useGym();
  const { toast } = useToast();
  const fmt = useGymFormatSettings();
  const dueText = useReminderDueText();
  const recipientsText = useReminderRecipientsText();
  const [reminders, setReminders] = useState<StaffReminder[] | null>(null);
  const [error, setError] = useState(false);
  const [form, setForm] = useState<{ reminder: StaffReminder | null } | null>(null);
  const [details, setDetails] = useState<StaffReminder | null>(null);
  const [deleting, setDeleting] = useState<StaffReminder | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!activeGymId) return;
    try {
      setReminders(await apiFetch<StaffReminder[]>('/staff-reminders'));
      setError(false);
    } catch {
      setError(true);
    }
  }, [activeGymId, apiFetch]);
  useEffect(() => { load(); }, [activeGymId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function confirmDelete() {
    if (!deleting || busy) return;
    setBusy(true);
    try {
      await apiFetch(`/staff-reminders/${deleting.id}`, { method: 'DELETE' });
    } catch {
      toast(t('error_action'));
    } finally {
      setBusy(false);
      setDeleting(null);
      load();
    }
  }

  const menuItems = (r: StaffReminder): ContextMenuItem[] => [
    ...(r.can_edit ? [{ kind: 'edit' as const, label: t('edit'), onClick: () => setForm({ reminder: r }) }] : []),
    { kind: 'delete' as const, label: t('delete'), danger: true, onClick: () => setDeleting(r) },
    { kind: 'details' as const, label: t('details'), onClick: () => setDetails(r) },
  ];

  return (
    <div style={{ padding: 24 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 6 }}>
        <h1 style={{ margin: 0 }}>{t('title')}</h1>
        <button type="button" style={primaryBtnStyle()} onClick={() => setForm({ reminder: null })}>{t('form_new')}</button>
      </div>
      <p style={{ ...cardMutedTextStyle, margin: '0 0 20px' }}>{t('intro')}</p>

      {error && <p style={cardMutedTextStyle}>{t('load_error')}</p>}
      {!reminders && !error && <p style={cardMutedTextStyle}>{t('loading')}</p>}
      {reminders?.length === 0 && <p style={cardMutedTextStyle}>{t('empty')}</p>}
      {reminders && reminders.length > 0 && (
        <CardGrid>
          {reminders.map((r) => (
            <div key={r.id} data-testid={`reminder-${r.id}`} style={{ ...cardSurfaceStyle, padding: 16, display: 'flex', alignItems: 'flex-start', gap: 8 }}>
              <button type="button" onClick={() => setDetails(r)}
                style={{ flex: 1, minWidth: 0, padding: 0, border: 0, background: 'none', color: 'inherit', font: 'inherit', textAlign: 'left', cursor: 'pointer' }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                  {r.icon && <CommunicationIcon id={r.icon} size={20} />}
                  <strong style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{r.summary}</strong>
                  {r.is_due && <ReminderDueWarning />}
                </span>
                {([
                  ['label_recipients', recipientsText(r)],
                  ['label_due', dueText(r)],
                  ['label_created_at', formatGymDateTime(r.created_at, fmt)],
                  ['label_created_by', r.created_by ?? '—'],
                ] as const).map(([key, value]) => (
                  <span key={key} style={{ display: 'block', fontSize: 13, marginBottom: 4, overflowWrap: 'anywhere' }}>
                    <span style={cardMutedTextStyle}>{t(key)}: </span>{value}
                  </span>
                ))}
                <StatusBadge status={r.status} label={t('status_pending')} />
              </button>
              <ContextMenu items={menuItems(r)} ariaLabel={t('menu')} />
            </div>
          ))}
        </CardGrid>
      )}

      {form && (
        <ReminderFormModal reminder={form.reminder} onClose={() => setForm(null)}
          onSaved={() => { setForm(null); toast(t('saved'), 'success'); load(); }} />
      )}
      {details && <ReminderDetailsModal reminder={details} onClose={() => setDetails(null)} />}
      <ConfirmDialog
        open={deleting !== null}
        message={t('confirm_delete', { summary: deleting?.summary ?? '' })}
        confirmLabel={t('delete')}
        cancelLabel={t('cancel')}
        busy={busy}
        onCancel={() => { if (!busy) setDeleting(null); }}
        onConfirm={confirmDelete}
      />
    </div>
  );
}
