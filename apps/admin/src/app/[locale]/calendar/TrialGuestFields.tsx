'use client';

import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { formControlStyle, formFieldLabelStyle } from '@/components/formChrome';

/** #4877 — what staff type about a Trial Guest; `POST /bookings/trial-guests` validates it. */
export interface TrialGuestDraft { guest_name: string; guest_phone: string; guest_email: string; guest_remarks: string }
export const EMPTY_TRIAL_GUEST: TrialGuestDraft = { guest_name: '', guest_phone: '', guest_email: '', guest_remarks: '' };

/** The API's own limits (`api/src/domain/trialGuest.ts`). */
const FIELDS = [
  { key: 'guest_name', label: 'guest_name', type: 'text', max: 255, required: true },
  { key: 'guest_phone', label: 'guest_phone', type: 'tel', max: 40, required: false },
  { key: 'guest_email', label: 'guest_email', type: 'email', max: 255, required: false },
] as const;

export function TrialGuestFields({ draft, onChange, disabled }: {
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
