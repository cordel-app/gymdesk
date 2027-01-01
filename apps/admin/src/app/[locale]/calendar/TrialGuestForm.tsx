'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { formControlStyle, formFieldLabelStyle } from '@/components/formChrome';
import { primaryActionColors, secondaryActionColors } from '@/components/ui';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { useToast } from '@/components/Toast';
import { useApiClient } from '@/lib/apiClient';

/** #4877 — what staff type about a Trial Guest; `POST /bookings/trial-guests` validates it. */
interface TrialGuestDraft { guest_name: string; guest_phone: string; guest_email: string; guest_remarks: string }
const EMPTY_TRIAL_GUEST: TrialGuestDraft = { guest_name: '', guest_phone: '', guest_email: '', guest_remarks: '' };

/** The API's own limits (`api/src/domain/trialGuest.ts`). */
const FIELDS = [
  { key: 'guest_name', label: 'guest_name', type: 'text', max: 255, required: true },
  { key: 'guest_phone', label: 'guest_phone', type: 'tel', max: 40, required: false },
  { key: 'guest_email', label: 'guest_email', type: 'email', max: 255, required: false },
] as const;

function TrialGuestFields({ draft, onChange, disabled }: {
  draft: TrialGuestDraft; onChange: (draft: TrialGuestDraft) => void; disabled: boolean;
}) {
  const t = useTranslations('calendar');
  const id = useId();
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }} data-testid="trial-guest-fields">
      {FIELDS.map((f) => (
        <div key={f.key}>
          <label style={formFieldLabelStyle} htmlFor={`${id}-${f.key}`}>{t(f.label)}{f.required ? ' *' : ''}</label>
          <input
            id={`${id}-${f.key}`} type={f.type} maxLength={f.max} required={f.required} autoFocus={f.required}
            style={formControlStyle} value={draft[f.key]} disabled={disabled}
            onChange={(e) => onChange({ ...draft, [f.key]: e.target.value })}
          />
        </div>
      ))}
      <div>
        <label style={formFieldLabelStyle} htmlFor={`${id}-remarks`}>{t('guest_remarks')}</label>
        <textarea
          id={`${id}-remarks`} rows={3} maxLength={1000} style={{ ...formControlStyle, resize: 'vertical' }}
          value={draft.guest_remarks} disabled={disabled}
          onChange={(e) => onChange({ ...draft, guest_remarks: e.target.value })}
        />
      </div>
    </div>
  );
}

const btn: React.CSSProperties = {
  padding: '7px 14px', borderRadius: 6, fontSize: 13, fontWeight: 600, cursor: 'pointer',
  border: '1px solid transparent',
};

/** **+ Add trial guest**, right below the member search of either booking flow. */
export function AddTrialGuestButton({ onClick, disabled }: { onClick: () => void; disabled: boolean }) {
  const t = useTranslations('calendar');
  return (
    <button
      type="button" onClick={onClick} disabled={disabled} data-testid="add-trial-guest"
      style={{ ...btn, ...secondaryActionColors, alignSelf: 'flex-start', opacity: disabled ? 0.6 : 1, cursor: disabled ? 'not-allowed' : 'pointer' }}
    >
      {t('guest_add')}
    </button>
  );
}

/**
 * The guest's details and their own Save. `serviceId` is the service chosen for the
 * event, `null` on an event that offers none. A refusal keeps what staff typed.
 */
export function TrialGuestForm({ sessionId, serviceId, saveLabel, onSaved, onCancel }: {
  sessionId: number; serviceId: number | null; saveLabel: string; onSaved: () => void; onCancel: () => void;
}) {
  const t = useTranslations('calendar');
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  const [draft, setDraft] = useState<TrialGuestDraft>(EMPTY_TRIAL_GUEST);
  const [saving, setSaving] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    try {
      await apiFetch('/bookings/trial-guests', {
        method: 'POST',
        body: JSON.stringify({ class_session_id: sessionId, professional_service_id: serviceId, ...draft }),
      });
      toast(t('guest_saved'), 'success');
      onSaved();
    } catch (err: any) {
      const code = err?.body?.code;
      setRefusal(
        code === 'service_full' ? t('guest_no_places')
          : code === 'session_full' ? t('guest_event_full')
            : (err?.message ?? t('guest_save_error')));
    } finally {
      setSaving(false);
    }
  }

  const canSave = !saving && draft.guest_name.trim() !== '';
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <TrialGuestFields draft={draft} onChange={setDraft} disabled={saving} />
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" onClick={save} disabled={!canSave} style={{ ...btn, ...primaryActionColors, flex: 1, opacity: canSave ? 1 : 0.6 }}>
          {saving ? t('ps_saving') : saveLabel}
        </button>
        <button type="button" onClick={onCancel} disabled={saving} style={{ ...btn, ...secondaryActionColors }}>{t('ps_cancel')}</button>
      </div>
      <ConfirmDialog
        open={refusal !== null} tone="primary" title={t('ps_refused_title')} message={refusal ?? ''}
        cancelLabel={t('ps_ok')} onCancel={() => setRefusal(null)}
      />
    </div>
  );
}
