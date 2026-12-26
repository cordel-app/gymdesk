'use client';

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { secondaryBtnStyle } from '@/components/formChrome';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatProfileDate, memberGenderLabelKey, type MemberEditableFieldSpec } from './memberProfile';
import { profileValueStyle } from './MemberProfileLayout';

/** One Profile field as a value: the read-only Profile's cell, and a closed field's in the Edit form (#4788). */
export function MemberProfileFieldValue({ field, value }: { field: MemberEditableFieldSpec; value: string | null | undefined }) {
  const t = useTranslations('members');
  const gymFmt = useGymFormatSettings();
  const genderKey = field.kind === 'gender' ? memberGenderLabelKey(value) : null;
  const text = field.kind === 'date' ? formatProfileDate(value, gymFmt) : genderKey ? t(genderKey) : value?.trim();
  return <p style={profileValueStyle}>{text || '—'}</p>;
}

/** #4788 — the button that opens the personal data fields, once its notice is accepted. */
export function AddPersonalDataButton({ onOpen, disabled }: { onOpen: () => void; disabled?: boolean }) {
  const t = useTranslations('members');
  const [asking, setAsking] = useState(false);
  return (
    <>
      <button type="button" style={secondaryBtnStyle} disabled={disabled} onClick={() => setAsking(true)}>
        {t('personal_data_add')}
      </button>
      <ConfirmDialog
        open={asking}
        tone="primary"
        title={t('personal_data_add')}
        message={t('personal_data_notice')}
        confirmLabel={t('personal_data_accept')}
        cancelLabel={t('cancel')}
        onConfirm={() => { setAsking(false); onOpen(); }}
        onCancel={() => setAsking(false)}
      />
    </>
  );
}
