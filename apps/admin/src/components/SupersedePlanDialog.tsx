'use client';

/**
 * #4723 — the one confirmation of superseding a Member's active Assigned Training Plan.
 *
 * Every flow that activates a plan while the member holds another (New Training Plan,
 * assigning a template, a Draft's Status toggle, Save and Activate, publishing a version)
 * renders this component, with two answers: Accept and Cancel. Clicking outside and Escape
 * are Cancel. It names no endpoint: the caller sends `confirm: true` on Accept, and on
 * Cancel sends nothing, since the plan is already stored as a Draft and stays one.
 *
 * A failed Accept keeps the dialog open with the error in it, and while the request runs
 * nothing dismisses it.
 */
import React, { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from './ConfirmDialog';
import { errorTextColor, formFieldErrorStyle } from './formChrome';

export interface SupersededPlan {
  /** The plan the dialog names: the member's latest active one. */
  name: string;
  /** How many active plans will be completed. */
  count: number;
}

/** The plan a `409 active_plan_exists`, an activation preview or a new Draft names, if any. */
export function supersededPlanOf(
  body: { current_plan?: { name: string } | null; active_count?: number } | null | undefined,
): SupersededPlan | null {
  if (!body?.current_plan) return null;
  return { name: body.current_plan.name, count: Math.max(1, body.active_count ?? 1) };
}

/** The plan of an activation refused with `409 active_plan_exists`; null for any other error. */
export function supersedeConflictOf(err: any): SupersededPlan | null {
  return err?.status === 409 && err.body?.code === 'active_plan_exists' ? supersededPlanOf(err.body) : null;
}

export function SupersedePlanDialog({ plan, busy, error, onAccept, onCancel }: {
  /** `null` draws nothing, so a page mounts it unconditionally. */
  plan: SupersededPlan | null;
  busy: boolean;
  error?: string | null;
  onAccept: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations('training_plans');
  const open = plan !== null;
  const cancel = () => { if (!busy) onCancel(); };

  useEffect(() => {
    if (!open || busy) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onCancel]);

  if (!plan) return null;
  return (
    <ConfirmDialog
      open
      title={t('supersede_title')}
      message={t('conflict_message', { name: plan.name, count: plan.count })}
      question={t('supersede_cancel_hint')}
      details={error ? <p role="alert" style={{ ...formFieldErrorStyle, color: errorTextColor }}>{error}</p> : undefined}
      confirmLabel={t('supersede_accept')}
      cancelLabel={t('cancel')}
      onConfirm={onAccept}
      onCancel={cancel}
      busy={busy}
      tone="primary"
    />
  );
}
