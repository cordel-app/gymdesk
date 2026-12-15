'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { usePathname } from 'next/navigation';
import { useApp, type MemberProfile } from '@/context/AppContext';
import { useImpersonation } from '@/context/ImpersonationContext';
import { useApiClient } from '@/lib/apiClient';
import { needsProfileCompletion, PROFILE_GENDER_OPTIONS } from '@/lib/profileCompletion';
import { inputStyle, memberTheme, primaryButtonStyle, sectionCardStyle } from '@/lib/memberChrome';

type FieldKey = 'first_name' | 'last_name' | 'phone' | 'nif_nie_passport' | 'gender' | 'emergency_contact';
type Values = Record<FieldKey, string>;

const REQUIRED: readonly FieldKey[] = ['first_name', 'phone', 'nif_nie_passport', 'gender', 'emergency_contact'];

function initialValues(member: MemberProfile): Values {
  return {
    first_name: member.first_name ?? '',
    last_name: member.last_name ?? '',
    phone: member.phone ?? '',
    nif_nie_passport: member.nif_nie_passport ?? '',
    gender: (PROFILE_GENDER_OPTIONS as readonly string[]).includes(member.gender ?? '') ? (member.gender as string) : '',
    emergency_contact: member.emergency_contact ?? '',
  };
}

/**
 * #4451 stage 4 — a Member whose profile lacks a required field (the API's
 * `profile_missing_fields`) completes it here before any page of the app is
 * shown. The form only checks presence so it can mark the empty fields; the
 * API judges every value and is what actually refuses an incomplete profile.
 * Mounted once, inside `MemberAccessGate`, so it covers every section.
 */
export function ProfileCompletionGate({ children }: { children: ReactNode }) {
  const { member, supportMode } = useApp();
  const { isImpersonating } = useImpersonation();
  const pathname = usePathname();

  if (!member || !needsProfileCompletion({ missingFields: member.profile_missing_fields, isImpersonating, supportMode, pathname })) {
    return <>{children}</>;
  }
  return <ProfileCompletionForm member={member} />;
}

function ProfileCompletionForm({ member }: { member: MemberProfile }) {
  const t = useTranslations('profile_completion');
  const tProfile = useTranslations('profile');
  const { apiFetch } = useApiClient();
  const { updateMember } = useApp();
  const [values, setValues] = useState<Values>(() => initialValues(member));
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<FieldKey, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const set = (key: FieldKey) => (value: string) => {
    setValues((v) => ({ ...v, [key]: value }));
    setFieldErrors((e) => ({ ...e, [key]: undefined }));
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    const empty = REQUIRED.filter((key) => values[key].trim().length === 0);
    if (empty.length > 0) {
      setFieldErrors(Object.fromEntries(empty.map((key) => [key, t('required')])));
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const updated = await apiFetch<MemberProfile>('/me/profile/completion', {
        method: 'PUT',
        body: JSON.stringify(values),
      });
      updateMember(updated);
    } catch (err: any) {
      const fields: FieldKey[] = Array.isArray(err?.body?.fields) ? err.body.fields : [];
      if (fields.length > 0) {
        const message = (key: FieldKey) =>
          err.body.code === 'missing' ? t('required') : key === 'nif_nie_passport' ? t('error_document_id') : t('error_invalid');
        setFieldErrors(Object.fromEntries(fields.map((key) => [key, message(key)])));
      } else {
        setFormError(t('error'));
      }
    } finally {
      setSaving(false);
    }
  }

  const label = (key: FieldKey, text: string) => `${text}${REQUIRED.includes(key) ? ' *' : ''}`;

  return (
    <main style={styles.container}>
      <form onSubmit={submit} noValidate style={styles.card}>
        <h1 style={styles.title}>{t('title')}</h1>
        <p style={styles.intro}>{t('intro')}</p>

        <TextField id="first_name" label={label('first_name', t('first_name'))} value={values.first_name} onChange={set('first_name')} error={fieldErrors.first_name} autoComplete="given-name" />
        <TextField id="last_name" label={label('last_name', t('last_name'))} value={values.last_name} onChange={set('last_name')} error={fieldErrors.last_name} autoComplete="family-name" />

        <div style={styles.row}>
          <p style={styles.label}>{`${t('email')} *`}</p>
          <p style={styles.value}>{member.email}</p>
          <p style={styles.note}>{tProfile('email_readonly')}</p>
        </div>

        <TextField id="phone" type="tel" label={label('phone', t('phone'))} value={values.phone} onChange={set('phone')} error={fieldErrors.phone} autoComplete="tel" placeholder={tProfile('phone_placeholder')} />
        <TextField id="nif_nie_passport" label={label('nif_nie_passport', t('document_id'))} value={values.nif_nie_passport} onChange={set('nif_nie_passport')} error={fieldErrors.nif_nie_passport} />

        <div style={styles.row}>
          <label htmlFor="pc-gender" style={styles.label}>{label('gender', t('gender'))}</label>
          <select
            id="pc-gender"
            value={values.gender}
            onChange={(e) => set('gender')(e.target.value)}
            style={styles.input}
            aria-invalid={!!fieldErrors.gender}
          >
            <option value="">{t('gender_choose')}</option>
            {PROFILE_GENDER_OPTIONS.map((g) => (
              <option key={g} value={g}>{tProfile(`gender_${g.toLowerCase()}`)}</option>
            ))}
          </select>
          {fieldErrors.gender && <p style={styles.fieldError}>{fieldErrors.gender}</p>}
        </div>

        <TextField id="emergency_contact" label={label('emergency_contact', t('emergency_contact'))} value={values.emergency_contact} onChange={set('emergency_contact')} error={fieldErrors.emergency_contact} note={t('emergency_contact_hint')} />

        {formError && <p role="alert" style={styles.fieldError}>{formError}</p>}
        <button type="submit" disabled={saving} style={styles.submit}>
          {saving ? t('saving') : t('save')}
        </button>
      </form>
    </main>
  );
}

function TextField({ id, label, value, onChange, error, note, type = 'text', autoComplete, placeholder }: {
  id: string; label: string; value: string; onChange: (value: string) => void;
  error?: string; note?: string; type?: string; autoComplete?: string; placeholder?: string;
}) {
  return (
    <div style={styles.row}>
      <label htmlFor={`pc-${id}`} style={styles.label}>{label}</label>
      <input
        id={`pc-${id}`}
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={autoComplete}
        placeholder={placeholder}
        aria-invalid={!!error}
        style={styles.input}
      />
      {note && <p style={styles.note}>{note}</p>}
      {error && <p style={styles.fieldError}>{error}</p>}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container:  { padding: 16, maxWidth: 520, margin: '0 auto' },
  card:       { ...sectionCardStyle, padding: '20px 18px', display: 'flex', flexDirection: 'column' },
  title:      { margin: '0 0 8px', fontSize: 22, fontWeight: 700, color: memberTheme.title1, fontFamily: memberTheme.title1Font },
  intro:      { margin: '0 0 8px', fontSize: 14, color: memberTheme.textMuted },
  row:        { padding: '10px 0' },
  label:      { display: 'block', margin: 0, fontSize: 12, color: memberTheme.textMuted, fontWeight: 500, textTransform: 'uppercase' as const, letterSpacing: '0.04em' },
  value:      { margin: '4px 0 0', fontSize: 16, color: memberTheme.text, fontWeight: 500 },
  note:       { margin: '4px 0 0', fontSize: 12, color: memberTheme.textMuted },
  input:      { ...inputStyle, display: 'block', width: '100%', padding: '10px 12px', fontSize: 16, marginTop: 6, boxSizing: 'border-box' as const },
  fieldError: { margin: '6px 0 0', fontSize: 13, color: memberTheme.statusError },
  submit:     { ...primaryButtonStyle, marginTop: 16, padding: '12px 0', fontSize: 15, fontWeight: 600 },
};
