'use client';

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { primaryBtnSmall } from '@/components/ui';
import {
  formControlStyle, formErrorStyle, formFieldLabelStyle, formValueStyle, inlineActionsRowStyle, secondaryBtnSmall,
} from '@/components/formChrome';
import { CardSection } from '@/components/CardSection';

const OPTIONS = ['all', 'assigned'] as const;
export type StaffMemberAccess = (typeof OPTIONS)[number];

/**
 * #4787: Settings → Gym Settings → which Members a Personal Trainer or Nutritionist sees.
 * What counts as theirs is the API's (`infra/memberScope.ts`); the hint only says it.
 */
export function StaffMemberAccessSection({ saved, canWrite, onSaved }: {
  saved: StaffMemberAccess;
  canWrite: boolean;
  onSaved: (next: StaffMemberAccess) => void;
}) {
  const t = useTranslations('gym_settings');
  const { apiFetch } = useApiClient();
  const { activeGym, patchGym } = useGym();
  const id = useId();
  const [form, setForm] = useState<StaffMemberAccess | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const editing = form !== null;

  async function save() {
    // The gym the request names, kept in case another one is selected before it answers.
    const gymId = activeGym?.id;
    setSaving(true);
    setError(null);
    try {
      const res = (await apiFetch('/system/gym-settings/staff-member-access', {
        method: 'PUT', body: JSON.stringify({ staff_member_access: form }),
      })) as { staff_member_access: StaffMemberAccess };
      onSaved(res.staff_member_access);
      // #4840: the Assigned Staff and Assigned Members tabs follow the gym the app holds.
      if (gymId) patchGym(gymId, { staff_member_access: res.staff_member_access });
      setForm(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <CardSection
      label={t('staff_access_section')}
      action={canWrite && !editing
        ? <button type="button" style={primaryBtnSmall()} onClick={() => { setError(null); setForm(saved); }}>{t('edit')}</button>
        : undefined}
    >
      <p style={{ margin: '0 0 12px', fontSize: 13, color: '#6b7280' }}>{t('staff_access_hint')}</p>
      <label style={formFieldLabelStyle} htmlFor={id}>{t('staff_access_label')}</label>
      {editing ? (
        <select id={id} style={formControlStyle} value={form} disabled={saving} onChange={(e) => setForm(e.target.value as StaffMemberAccess)}>
          {OPTIONS.map((o) => <option key={o} value={o}>{t(`staff_access_${o}`)}</option>)}
        </select>
      ) : (
        <div style={formValueStyle}>{t(`staff_access_${saved}`)}</div>
      )}
      {error && <p style={formErrorStyle}>{error}</p>}
      {editing && (
        <div style={inlineActionsRowStyle}>
          <button type="button" style={primaryBtnSmall()} disabled={saving} onClick={save}>{saving ? t('saving') : t('save')}</button>
          <button type="button" style={secondaryBtnSmall} disabled={saving} onClick={() => { setForm(null); setError(null); }}>{t('cancel')}</button>
        </div>
      )}
    </CardSection>
  );
}
