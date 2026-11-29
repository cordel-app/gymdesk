'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useToast } from '@/components/Toast';
import { CrudModal } from '@/components/CrudModal';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { formFieldLabelStyle, formControlStyle } from '@/components/formChrome';
import { CommunicationIconPicker } from '@/components/CommunicationIconPicker';
import type { CommunicationIconId } from '@/components/communicationIcons';
import {
  EMPTY_MASS_SELECTION, canSend, disabledControls, hasAnyScope, missingSpecificCenter, newSendKey, scopeBullets,
  selectionKey, toRequestScopes, toggleAllCenters, toggleAllMembers, toggleCenter, toggleOnline,
  toggleSpecificCenters, type MassScopeSelection,
} from '@/lib/massCommunication';

// Mirrors `COMMUNICATION_TITLE_MAX` / `COMMUNICATION_MESSAGE_MAX` in
// api/src/domain/staffCommunication.ts; the API enforces them again.
const TITLE_MAX = 120;
const MESSAGE_MAX = 2000;

type Center = { id: number; name: string };

/**
 * #3562: Home → Send Mass Communication. #1390's alert, addressed to the Members a
 * selection of scopes reaches. The count is the API's (`/mass-communications/audience`),
 * re-checked at send time; this component decides no audience and names no permission.
 */
export function MassCommunicationModal({ onClose }: { onClose: () => void }) {
  const t = useTranslations('home');
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  const [centers, setCenters] = useState<Center[]>([]);
  const [selection, setSelection] = useState<MassScopeSelection>(EMPTY_MASS_SELECTION);
  const [count, setCount] = useState<number | null>(null);
  const [countFor, setCountFor] = useState<string | null>(null);
  const [counting, setCounting] = useState(false);
  const [countError, setCountError] = useState(false);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  // #3563 stage 2: kept in this component, so it survives the confirmation step and Cancel back.
  const [icon, setIcon] = useState<CommunicationIconId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [audienceChanged, setAudienceChanged] = useState(false);
  const [sending, setSending] = useState(false);
  const sendKey = useRef(newSendKey());
  const latest = useRef('');

  useEffect(() => {
    apiFetch<Center[]>('/centers?status=active')
      .then((rows) => setCenters((rows ?? []).map((c) => ({ id: Number(c.id), name: c.name }))))
      .catch(() => setCenters([]));
  }, [apiFetch]);

  async function refreshCount(sel: MassScopeSelection): Promise<number | null> {
    const key = selectionKey(sel);
    latest.current = key;
    if (!hasAnyScope(sel) || missingSpecificCenter(sel)) { setCount(null); setCountFor(null); setCountError(false); return null; }
    setCounting(true);
    setCountError(false);
    try {
      const res = await apiFetch<{ count: number }>('/mass-communications/audience', {
        method: 'POST', body: JSON.stringify({ scopes: toRequestScopes(sel) }),
      });
      if (latest.current !== key) return null;
      setCount(res.count);
      setCountFor(key);
      return res.count;
    } catch {
      if (latest.current === key) { setCount(null); setCountFor(null); setCountError(true); }
      return null;
    } finally {
      if (latest.current === key) setCounting(false);
    }
  }

  useEffect(() => { refreshCount(selection); }, [selection]); // eslint-disable-line react-hooks/exhaustive-deps

  function openConfirmation() {
    if (!title.trim()) { setError(t('mass_subject_required')); return; }
    if (!message.trim()) { setError(t('mass_message_required')); return; }
    if (missingSpecificCenter(selection)) { setError(t('mass_specific_centers_required')); return; }
    if (!hasAnyScope(selection)) { setError(t('mass_no_scope')); return; }
    if (!canSend({ selection, count, countFor, title, message })) {
      setError(count === 0 ? t('mass_no_recipients') : t('mass_count_error'));
      return;
    }
    setError(null);
    setAudienceChanged(false);
    setConfirming(true);
  }

  async function send() {
    if (sending || count == null) return;
    setSending(true);
    try {
      const res = await apiFetch<{ recipients: number }>('/mass-communications', {
        method: 'POST',
        body: JSON.stringify({
          scopes: toRequestScopes(selection), title: title.trim(), message: message.trim(), icon,
          send_key: sendKey.current, expected_recipients: count,
        }),
      });
      toast(t('mass_sent', { count: res.recipients }), 'success');
      onClose();
    } catch (err: any) {
      setSending(false);
      const code = err?.body?.code ?? err?.code;
      if (code === 'audience_changed' || code === 'no_recipients') {
        // Never send to an unreviewed audience: show the current number and ask again.
        setCount(Number(err?.body?.count ?? 0));
        setCountFor(selectionKey(selection));
        setAudienceChanged(true);
        if (Number(err?.body?.count ?? 0) === 0) { setConfirming(false); setError(t('mass_no_recipients')); }
        return;
      }
      setConfirming(false);
      setError(code === 'send_in_progress' ? t('mass_in_progress') : (err?.message || t('mass_error')));
    }
  }

  const checkbox = (checked: boolean, onChange: () => void, label: string, testId: string, disabled = false) => (
    <label
      key={testId}
      style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 14, cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.5 : 1 }}
    >
      <input type="checkbox" checked={checked} disabled={disabled} onChange={onChange} data-testid={testId} />
      {label}
    </label>
  );
  const disabled = disabledControls(selection);

  const bullets = scopeBullets(selection, centers);

  return (
    <>
      <CrudModal
        open
        title={t('mass_heading')}
        error={error}
        saving={sending}
        saveDisabled={!canSend({ selection, count, countFor, title, message }) || counting}
        cancelLabel={t('mass_cancel')}
        saveLabel={t('mass_send')}
        onCancel={onClose}
        onSave={openConfirmation}
      >
        <p style={{ margin: '0 0 12px', fontSize: 13, color: '#6b7280' }}>{t('mass_hint')}</p>
        <fieldset style={{ border: 'none', padding: 0, margin: '0 0 12px' }}>
          <legend style={formFieldLabelStyle}>{t('mass_recipients')}</legend>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {checkbox(selection.all_members, () => setSelection(toggleAllMembers), t('mass_all_members'), 'mass-scope-all-members')}
            {checkbox(selection.all_centers, () => setSelection(toggleAllCenters), t('mass_all_centers'), 'mass-scope-all-centers', disabled.others)}
            {checkbox(selection.specific_centers, () => setSelection(toggleSpecificCenters), t('mass_specific_centers'), 'mass-scope-specific-centers', disabled.others)}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(160px, 1fr))', gap: 8, paddingLeft: 24 }}>
              {centers.map((c) => checkbox(selection.center_ids.includes(c.id), () => setSelection((s) => toggleCenter(s, c.id)), c.name, `mass-scope-center-${c.id}`, disabled.centers))}
            </div>
            {checkbox(selection.online, () => setSelection(toggleOnline), t('mass_online'), 'mass-scope-online', disabled.others)}
          </div>
        </fieldset>
        <p aria-live="polite" data-testid="mass-recipient-count" style={{ margin: '0 0 14px', fontSize: 14, fontWeight: 600 }}>
          {missingSpecificCenter(selection) ? t('mass_specific_centers_required')
            : !hasAnyScope(selection) ? t('mass_no_scope')
            : counting ? t('mass_count_loading')
              : countError ? t('mass_count_error')
                : count != null ? t('mass_count', { count }) : t('mass_count_loading')}
        </p>
        <label style={formFieldLabelStyle} htmlFor="mass-comm-title">{t('mass_subject')}</label>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
          <CommunicationIconPicker value={icon} onChange={setIcon} disabled={sending} />
          <input
            id="mass-comm-title"
            value={title}
            maxLength={TITLE_MAX}
            onChange={(e) => setTitle(e.target.value)}
            style={formControlStyle}
          />
        </div>
        <label style={formFieldLabelStyle} htmlFor="mass-comm-message">{t('mass_message')}</label>
        <textarea
          id="mass-comm-message"
          value={message}
          maxLength={MESSAGE_MAX}
          rows={5}
          onChange={(e) => setMessage(e.target.value)}
          style={{ ...formControlStyle, resize: 'vertical' }}
        />
      </CrudModal>
      <ConfirmDialog
        open={confirming}
        tone="primary"
        title={t('mass_confirm_heading')}
        message={t('mass_confirm_count', { count: count ?? 0 })}
        details={(
          <div style={{ fontSize: 14 }}>
            {audienceChanged && <p style={{ margin: '0 0 10px', color: '#b45309' }}>{t('mass_audience_changed')}</p>}
            <p style={{ margin: '0 0 6px', color: '#6b7280' }}>{t('mass_confirm_unique')}</p>
            <p style={{ margin: '0 0 4px', fontWeight: 600 }}>{t('mass_confirm_scopes')}</p>
            <ul style={{ margin: 0, paddingLeft: 20 }} data-testid="mass-confirm-scopes">
              {bullets.map((b) => (
                <li key={b.key === 'center' ? `c-${b.name}` : b.key}>{b.key === 'center' ? b.name : t(`mass_${b.key}`)}</li>
              ))}
            </ul>
          </div>
        )}
        confirmLabel={sending ? t('mass_sending') : t('mass_send')}
        cancelLabel={t('mass_cancel')}
        busy={sending}
        onConfirm={send}
        onCancel={() => { if (!sending) setConfirming(false); }}
      />
    </>
  );
}
