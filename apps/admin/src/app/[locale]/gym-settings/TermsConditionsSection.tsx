'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { primaryBtnSmall } from '@/components/ui';
import {
  formControlStyle, formErrorStyle, formFieldErrorStyle, formFieldLabelStyle, formValueStyle,
  inlineActionsRowStyle, secondaryBtnSmall,
} from '@/components/formChrome';
import { CardSection } from '@/components/CardSection';
import { termsConditionsUrlError } from '@/lib/termsConditionsUrl';

/**
 * #4192: Settings → Gym Settings → Terms & Conditions — the gym's Terms &
 * Conditions URL, the page the Members App's payment consent links to (#4191).
 * Read-only until `Edit`; Save writes `PUT /system/gym-settings/terms-conditions-url`,
 * which refuses a blank or non-HTTP(S) value (a URL is replaced, never cleared).
 * This is how a gym created before #4192 gets one on file.
 */
export function TermsConditionsSection({
  saved, canWrite, onSaved,
}: {
  saved: string | null;
  canWrite: boolean;
  onSaved: (next: string | null) => void;
}) {
  const t = useTranslations('gym_settings');
  const { apiFetch } = useApiClient();
  const [form, setForm] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const editing = form !== null;

  async function save() {
    if (form === null) return;
    const invalid = termsConditionsUrlError(form, true);
    setFieldError(invalid ? t(invalid) : null);
    if (invalid) return;
    setSaving(true);
    setError(null);
    try {
      const res = (await apiFetch('/system/gym-settings/terms-conditions-url', {
        method: 'PUT', body: JSON.stringify({ terms_conditions_url: form.trim() }),
      })) as { terms_conditions_url: string | null };
      onSaved(res.terms_conditions_url);
      setForm(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  function cancel() { setForm(null); setError(null); setFieldError(null); }

  return (
    <CardSection
      label={t('terms_section')}
      action={canWrite && !editing
        ? <button type="button" style={primaryBtnSmall()} onClick={() => { setError(null); setFieldError(null); setForm(saved ?? ''); }}>{t('edit')}</button>
        : undefined}
    >
      <p style={{ margin: '0 0 12px', fontSize: 13, color: '#6b7280' }}>{t('terms_hint')}</p>
      <label style={formFieldLabelStyle} htmlFor="gym-terms-url">{t('terms_url')}{editing ? ' *' : ''}</label>
      {editing ? (
        <>
          <input
            id="gym-terms-url"
            type="url"
            inputMode="url"
            placeholder="https://"
            value={form}
            onChange={(e) => setForm(e.target.value)}
            style={formControlStyle}
          />
          {fieldError && <p style={formFieldErrorStyle} role="alert">{fieldError}</p>}
        </>
      ) : saved ? (
        <div style={formValueStyle}>
          <a href={saved} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--gd-link, inherit)', wordBreak: 'break-all' }}>{saved}</a>
        </div>
      ) : (
        <div style={formValueStyle}>{t('terms_not_configured')}</div>
      )}
      {error && <p style={formErrorStyle}>{error}</p>}
      {editing && (
        <div style={inlineActionsRowStyle}>
          <button type="button" style={primaryBtnSmall()} disabled={saving} onClick={save}>{saving ? t('saving') : t('save')}</button>
          <button type="button" style={secondaryBtnSmall} disabled={saving} onClick={cancel}>{t('cancel')}</button>
        </div>
      )}
    </CardSection>
  );
}
