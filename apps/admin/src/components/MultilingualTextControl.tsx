'use client';

import React, { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FieldTranslationsModal, GlobeButton } from '@/components/exercises/FieldTranslationsModal';
import { localeLabel } from '@/lib/localeLabels';
import {
  MULTILINGUAL_LOCALES, applyTextValues, setTextValue, textValues,
  type MultilingualField, type MultilingualLocale, type MultilingualTexts,
} from '@/lib/multilingualText';

/**
 * #4062: one multilingual Name or Description control — an input (Name) or a
 * textarea (Description) showing the language `textLocale` (the one
 * `pickTextLocale()` chose when the form opened: the staff member's, else
 * English, else the first with text), and the globe that opens every language
 * in the shared `FieldTranslationsModal`. The Products / Membership Plans
 * pattern (#3983), as a component so Activities and Calendar Events render the
 * same control rather than a copy each.
 *
 * Presentational: the caller holds the texts and resolves the labels.
 */
export function MultilingualTextControl({
  id, field, texts, textLocale, onChange, labels, autoFocus, inputRef, inputStyle, rows = 3, onKeyDown, placeholder,
}: {
  id: string;
  field: MultilingualField;
  texts: MultilingualTexts;
  textLocale: MultilingualLocale;
  onChange: (next: MultilingualTexts) => void;
  labels: { field: string; open: string; title: string; save: string; cancel: string; close: string };
  autoFocus?: boolean;
  inputRef?: React.Ref<HTMLInputElement>;
  inputStyle: React.CSSProperties;
  rows?: number;
  onKeyDown?: (e: React.KeyboardEvent) => void;
  /** #4395: shown while the edited language is empty (the text a reader would fall back to). */
  placeholder?: string;
}) {
  const tCommon = useTranslations();
  const [open, setOpen] = useState(false);
  const value = textValues(texts, field)[textLocale];
  const set = (v: string) => onChange(setTextValue(texts, field, textLocale, v));
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 4 }}>
      {field === 'name' ? (
        <input id={id} ref={inputRef} value={value} onChange={(e) => set(e.target.value)} autoFocus={autoFocus}
          onKeyDown={onKeyDown} lang={textLocale} aria-label={labels.field} placeholder={placeholder} style={{ ...inputStyle, flex: 1 }} />
      ) : (
        <textarea id={id} rows={rows} value={value} onChange={(e) => set(e.target.value)}
          lang={textLocale} aria-label={labels.field} placeholder={placeholder} style={{ ...inputStyle, flex: 1, resize: 'vertical', fontFamily: 'inherit' }} />
      )}
      <GlobeButton label={labels.open} onClick={() => setOpen(true)} />
      <FieldTranslationsModal
        open={open}
        title={labels.title}
        locales={MULTILINGUAL_LOCALES.map((code) => ({ code, label: localeLabel(code, (key) => tCommon(key as any)) }))}
        values={textValues(texts, field)}
        multiline={field === 'description'}
        saveLabel={labels.save}
        cancelLabel={labels.cancel}
        closeLabel={labels.close}
        emptyLabel="—"
        onClose={() => setOpen(false)}
        onSave={(vals) => { onChange(applyTextValues(texts, field, vals)); setOpen(false); }}
      />
    </div>
  );
}
