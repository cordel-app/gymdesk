'use client';

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { SectionEditButton } from '@/components/SectionEditButton';
import { formActionsRowStyle, formErrorStyle, secondaryBtnStyle } from '@/components/formChrome';
import { primaryBtnStyle } from '@/components/ui';
import { useApiClient } from '@/lib/apiClient';
import { MemberProfileFieldControl } from './MemberEditForm';
import { emptyMemberEditForm, type MemberEditableFieldSpec } from './memberProfile';
import { MemberProfileFieldValue } from './PersonalDataFields';

/**
 * #4786 — the Health notes for a Personal Trainer or a Nutritionist: the rest of the
 * record is read-only for them, so this field carries its own Edit, Save and Cancel and
 * is written through its own route. A Gym Manager edits it in the Profile's form instead.
 */
export function MemberHealthNotes({ memberId, field, value, onSaved }: {
  memberId: number;
  field: MemberEditableFieldSpec;
  value: string | null | undefined;
  onSaved: (member: unknown) => void;
}) {
  const t = useTranslations('members');
  const { apiFetch } = useApiClient();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    setSaving(true);
    setError(null);
    try {
      onSaved(await apiFetch(`/members/${memberId}/health-notes`, {
        method: 'PUT',
        body: JSON.stringify({ health_notes: draft?.trim() || null }),
      }));
      setDraft(null);
    } catch (err: any) {
      setError(err.message ?? t('error_generic'));
    } finally {
      setSaving(false);
    }
  }

  if (draft === null) {
    return (
      <>
        <MemberProfileFieldValue field={field} value={value} />
        <SectionEditButton label={t('edit_health_notes')} onClick={() => { setError(null); setDraft(value ?? ''); }} />
      </>
    );
  }
  return (
    <>
      <MemberProfileFieldControl
        field={field}
        form={{ ...emptyMemberEditForm, health_notes: draft }}
        onChange={(form) => setDraft(form.health_notes)}
      />
      {error && <p style={formErrorStyle}>{error}</p>}
      <div style={formActionsRowStyle}>
        <button type="button" onClick={() => setDraft(null)} style={secondaryBtnStyle} disabled={saving}>{t('cancel')}</button>
        <button type="button" onClick={save} style={primaryBtnStyle()} disabled={saving}>
          {saving ? t('saving') : t('save_changes')}
        </button>
      </div>
    </>
  );
}
