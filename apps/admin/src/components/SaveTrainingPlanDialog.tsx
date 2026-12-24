'use client';

/**
 * #4747 — the one dialog of saving a Draft Assigned Training Plan: Cancel, Save Draft or Save
 * and Activate, with what each does written in it. When activating would complete the member's
 * active plan, that is said here, so Save and Activate is also the confirmation of it and no
 * other dialog follows. Clicking outside and Escape are Cancel; nothing dismisses it while busy.
 */
import React, { useEffect } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from './ConfirmDialog';
import type { SupersededPlan } from './SupersedePlanDialog';

export interface SavePlanConsequences {
  /** The active plan(s) that activating completes; null when the member has none. */
  supersedes: SupersededPlan | null;
  /** A version of an Active plan: if only its texts changed, that plan is updated in place (#3870). */
  versionDraft: boolean;
}

export function SaveTrainingPlanDialog({ consequences, busy, onSaveDraft, onActivate, onCancel }: {
  /** `null` draws nothing, so a page mounts it unconditionally. */
  consequences: SavePlanConsequences | null;
  busy: boolean;
  onSaveDraft: () => void;
  onActivate: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations('training_plans');
  const open = consequences !== null;

  useEffect(() => {
    if (!open || busy) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, busy, onCancel]);

  if (!consequences) return null;
  const { supersedes, versionDraft } = consequences;
  const strong = (chunks: React.ReactNode) => <strong>{chunks}</strong>;
  const lines = [
    t.rich(supersedes ? 'save_draft_effect_active' : 'save_draft_effect', { b: strong }),
    supersedes
      ? t.rich('save_and_activate_replaces', { b: strong, name: supersedes.name, count: supersedes.count })
      : t.rich('save_and_activate_effect', { b: strong }),
    ...(supersedes && versionDraft ? [t('save_and_activate_texts_only')] : []),
  ];
  return (
    <ConfirmDialog
      open
      title={t('save_draft_title')}
      message={t('save_draft_question')}
      details={lines.map((line, i) => (
        <p key={i} style={{ margin: i ? '10px 0 0' : 0, fontSize: 14, lineHeight: 1.5 }}>{line}</p>
      ))}
      confirmLabel={t('save_and_activate')}
      cancelLabel={t('cancel')}
      secondaryLabel={t('save_draft')}
      onSecondary={onSaveDraft}
      onConfirm={onActivate}
      onCancel={() => { if (!busy) onCancel(); }}
      busy={busy}
      tone="primary"
    />
  );
}
