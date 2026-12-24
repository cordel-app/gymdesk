'use client';

import React, { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { localeLabel } from '@/lib/localeLabels';
import { FieldTranslationsModal, GlobeButton } from '@/components/exercises/FieldTranslationsModal';
import { formControlStyle, formFieldLabelStyle } from '@/components/formChrome';
import {
  applyFieldValues, descriptionInLocale, fieldValues, setDescriptionInLocale,
  type WorkoutTemplateLocales, type WorkoutTemplateTextField, type WorkoutTemplateTexts,
} from './workoutTemplateTranslations';

/**
 * #3604 stage 3: the languages a Workout Template is written in, from the
 * router the page already talks to (`/workout-templates/locales` for a gym,
 * `/platform/workout-templates/locales` for Cordel). `null` until it resolves,
 * which renders the fields without a globe, as Base Exercises does. It waits for
 * the gyms: on a page reload the session is not ready before them, and a request
 * sent then has no token.
 */
export function useWorkoutTemplateLocales(path: string): WorkoutTemplateLocales | null {
  const { apiFetch } = useApiClient();
  const { loading } = useGym();
  const [locales, setLocales] = useState<WorkoutTemplateLocales | null>(null);
  useEffect(() => {
    if (loading) return;
    let live = true;
    apiFetch<{ base_locale: string; translatable: string[] }>(path)
      .then((r) => { if (live) setLocales({ base: r.base_locale, translatable: r.translatable ?? [] }); })
      .catch(() => {});
    return () => { live = false; };
  }, [path, loading]); // eslint-disable-line react-hooks/exhaustive-deps
  return locales;
}

/** The translations modal of one field, editable or (from the read-only view) not. */
export function WorkoutTemplateTranslationsModal({
  field, texts, locales, readOnly, onSave, onClose,
}: {
  field: WorkoutTemplateTextField | null;
  texts: WorkoutTemplateTexts;
  locales: WorkoutTemplateLocales | null;
  readOnly?: boolean;
  onSave?: (next: WorkoutTemplateTexts) => void;
  onClose: () => void;
}) {
  const t = useTranslations('workout_templates');
  const tCommon = useTranslations();
  if (!locales) return null;
  const codes = [locales.base, ...locales.translatable];
  return (
    <FieldTranslationsModal
      open={field !== null}
      title={field ? t('translations_title', { field: t(field === 'name' ? 'label_name' : 'label_description') }) : ''}
      locales={codes.map((code) => ({ code, label: localeLabel(code, (k) => tCommon(k as any)) }))}
      values={field ? fieldValues(field, locales.base, texts) : {}}
      multiline={field === 'description'}
      readOnly={readOnly}
      saveLabel={t('translations_save')}
      cancelLabel={t('cancel')}
      closeLabel={t('translations_close')}
      emptyLabel="—"
      onClose={onClose}
      onSave={(vals) => {
        if (field && onSave) onSave(applyFieldValues(field, locales, texts, vals));
        onClose();
      }}
    />
  );
}

/**
 * The Name and Description inputs of a Workout Template form, each with the
 * Base Exercises globe beside it. The create row and both Edit forms render
 * this, so the fields, their language rules and their modal are one.
 */
export function WorkoutTemplateTextFields({
  texts, onChange, locales, nameRef, autoFocus, multilineDescription, onKeyDown, wideDescription,
}: {
  texts: WorkoutTemplateTexts;
  onChange: (next: WorkoutTemplateTexts) => void;
  locales: WorkoutTemplateLocales | null;
  nameRef?: React.Ref<HTMLInputElement>;
  autoFocus?: boolean;
  /** The Edit forms' description is a textarea; the create row's is one line. */
  multilineDescription?: boolean;
  onKeyDown?: (e: React.KeyboardEvent) => void;
  /** Description spans the form's grid (the Edit forms). */
  wideDescription?: boolean;
}) {
  const t = useTranslations('workout_templates');
  const viewLocale = useLocale();
  const [openField, setOpenField] = useState<WorkoutTemplateTextField | null>(null);
  const globe = (field: WorkoutTemplateTextField) => locales && (
    <GlobeButton
      label={t('translations_open', { field: t(field === 'name' ? 'label_name' : 'label_description') })}
      onClick={() => setOpenField(field)}
    />
  );
  const description = descriptionInLocale(texts, viewLocale, locales);
  const setDescription = (v: string) => onChange(setDescriptionInLocale(texts, viewLocale, locales, v));
  return (
    <>
      <div>
        <label style={formFieldLabelStyle}>{t('label_name')} *</label>
        <div style={globeRowStyle}>
          <input
            ref={nameRef}
            value={texts.name}
            onChange={(e) => onChange({ ...texts, name: e.target.value })}
            onKeyDown={onKeyDown}
            autoFocus={autoFocus}
            style={{ ...formControlStyle, flex: 1 }}
          />
          {globe('name')}
        </div>
      </div>
      <div style={wideDescription ? { gridColumn: '1 / -1' } : undefined}>
        <label style={formFieldLabelStyle}>{t('label_description')}</label>
        <div style={globeRowStyle}>
          {multilineDescription ? (
            <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} style={{ ...formControlStyle, resize: 'vertical', flex: 1 }} />
          ) : (
            <input value={description} onChange={(e) => setDescription(e.target.value)} onKeyDown={onKeyDown} style={{ ...formControlStyle, flex: 1 }} />
          )}
          {globe('description')}
        </div>
      </div>
      <WorkoutTemplateTranslationsModal
        field={openField}
        texts={texts}
        locales={locales}
        onSave={onChange}
        onClose={() => setOpenField(null)}
      />
    </>
  );
}

/** A read-only value with the globe opening its translations read-only (the expanded card). */
export function ReadOnlyTranslatedValue({
  field, value, texts, locales,
}: {
  field: WorkoutTemplateTextField;
  value: React.ReactNode;
  texts: WorkoutTemplateTexts;
  locales: WorkoutTemplateLocales | null;
}) {
  const t = useTranslations('workout_templates');
  const [open, setOpen] = useState(false);
  return (
    <span style={{ display: 'inline-flex', alignItems: 'flex-start', gap: 6 }}>
      <span>{value}</span>
      {locales && (
        <GlobeButton
          label={t('translations_open', { field: t(field === 'name' ? 'label_name' : 'label_description') })}
          onClick={() => setOpen(true)}
        />
      )}
      <WorkoutTemplateTranslationsModal field={open ? field : null} texts={texts} locales={locales} readOnly onClose={() => setOpen(false)} />
    </span>
  );
}

const globeRowStyle: React.CSSProperties = { display: 'flex', alignItems: 'flex-start', gap: 6 };
