'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { StatusToggle } from '@/components/StatusToggle';
import { EXERCISE_STATUSES, type ExerciseStatus } from './exerciseForm';

/**
 * #4037 — an exercise's one Status control: the shared two-state `StatusToggle`
 * (Active / Inactive) in the Theme's toggle colours (`tone="theme"`; the
 * green/grey palette stays the status chips'), in place of the Status dropdown.
 *
 * Both Exercise screens (a gym's own and Cordel's Base Exercises) and every
 * half of the card (the read-only expansion, the inline editor, the creation
 * card) draw this one component in the card's top-right corner. It decides
 * nothing: what choosing a status does — set the editor's draft, or persist at
 * once through the context's existing `PUT` — is the caller's.
 */
export function ExerciseStatusToggle({ value, onChange, disabled = false, title }: {
  value: string;
  onChange: (next: ExerciseStatus) => void;
  disabled?: boolean;
  title?: string;
}) {
  const t = useTranslations('exercises');
  const tStatus = useTranslations('status');
  return (
    <StatusToggle
      tone="theme"
      ariaLabel={t('label_status')}
      options={EXERCISE_STATUSES.map((st) => ({ value: st, label: tStatus(st) }))}
      value={value}
      onChange={(next) => onChange(next as ExerciseStatus)}
      disabled={disabled}
      title={title}
    />
  );
}

/** The card's top-right corner the toggle sits in (#4037, the Products' #4018 placement). */
export const exerciseStatusCornerStyle: React.CSSProperties = {
  display: 'flex',
  flexDirection: 'row-reverse',
  marginBottom: 8,
};
