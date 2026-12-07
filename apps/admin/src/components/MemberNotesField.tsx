'use client';

import React, { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { localeLabel } from '@/lib/localeLabels';
import { FieldTranslationsModal, GlobeButton } from '@/components/exercises/FieldTranslationsModal';
import { formControlStyle, formFieldLabelStyle } from '@/components/formChrome';
import {
  applyMemberNotesValues, memberNotesInLocale, memberNotesValues, setMemberNotesInLocale,
  type MemberNotesLocales, type MemberNotesTexts,
} from '@/lib/memberNotesTranslations';

/**
 * #4011 stage 2: the Member Notes textarea with the Base Exercises globe beside
 * it — the same field look and modal as a Workout Template's Description
 * (`WorkoutTemplateTextFields`). The label is the caller's, so the page's own
 * namespace names the field; `locales` is `null` until the page's router
 * answers, which renders the field without a globe.
 */
export function MemberNotesField({
  texts, onChange, locales, label, wide,
}: {
  texts: MemberNotesTexts;
  onChange: (next: MemberNotesTexts) => void;
  locales: MemberNotesLocales | null;
  label: string;
  /** Spans the form's grid. */
  wide?: boolean;
}) {
  const t = useTranslations('workout_templates');
  const tCommon = useTranslations();
  const viewLocale = useLocale();
  const [open, setOpen] = useState(false);
  return (
    <div style={wide ? { gridColumn: '1 / -1' } : undefined}>
      <label style={formFieldLabelStyle}>{label}</label>
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
        <textarea
          value={memberNotesInLocale(texts, viewLocale, locales)}
          onChange={(e) => onChange(setMemberNotesInLocale(texts, viewLocale, locales, e.target.value))}
          rows={3}
          style={{ ...formControlStyle, resize: 'vertical', flex: 1 }}
        />
        {locales && <GlobeButton label={t('translations_open', { field: label })} onClick={() => setOpen(true)} />}
      </div>
      {locales && (
        <FieldTranslationsModal
          open={open}
          title={t('translations_title', { field: label })}
          locales={[locales.base, ...locales.translatable].map((code) => ({
            code, label: localeLabel(code, (k) => tCommon(k as any)),
          }))}
          values={memberNotesValues(locales.base, texts)}
          multiline
          saveLabel={t('translations_save')}
          cancelLabel={t('cancel')}
          closeLabel={t('translations_close')}
          emptyLabel="—"
          onClose={() => setOpen(false)}
          onSave={(vals) => { onChange(applyMemberNotesValues(locales, texts, vals)); setOpen(false); }}
        />
      )}
    </div>
  );
}
