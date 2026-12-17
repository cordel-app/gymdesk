'use client';

/**
 * #4606 — the card-wide edit session's React side.
 *
 * A card whose editable sections live in separate components (the Assigned Plan card: its
 * configuration sections, and a Draft's beneficiaries) owns one `EditSessionRegistry`; each
 * section registers what Save needs from it with `useEditSessionStep()`, and the card's one Save
 * runs them all through `runEditSession()` (`lib/editSession.ts`). A card whose sections are one
 * component (the Membership Plan card) builds its steps inline and needs no registry.
 *
 * `SaveFailedDialog` is what a card shows when Save failed after another section was already
 * written: the plan may be between the two states, so it names the error and offers the one safe
 * answer — reload the plan.
 */

import React, { createContext, useContext, useEffect, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { overlayStyle, modalStyle, primaryBtnStyle } from './ui';
import { formErrorStyle, modalActionsRowStyle } from './formChrome';
import type { EditSessionStep } from '@/lib/editSession';

export class EditSessionRegistry {
  private readonly steps = new Map<string, { order: number; get: () => EditSessionStep }>();

  register(key: string, order: number, get: () => EditSessionStep): () => void {
    this.steps.set(key, { order, get });
    return () => {
      if (this.steps.get(key)?.get === get) this.steps.delete(key);
    };
  }

  /** The registered steps as they stand now, in their declared order. */
  collect(): EditSessionStep[] {
    return [...this.steps.values()].sort((a, b) => a.order - b.order).map((s) => s.get());
  }
}

const EditSessionContext = createContext<EditSessionRegistry | null>(null);

export function EditSessionProvider({ registry, children }: { registry: EditSessionRegistry; children: React.ReactNode }) {
  return <EditSessionContext.Provider value={registry}>{children}</EditSessionContext.Provider>;
}

/**
 * Registers a section with the card's session while `active`. `order` decides where it is saved
 * in the sequence (lowest first). The step is read when Save runs, so it always sees the draft as
 * it is at that moment.
 */
export function useEditSessionStep(key: string, order: number, active: boolean, step: Omit<EditSessionStep, 'key'>) {
  const registry = useContext(EditSessionContext);
  const latest = useRef(step);
  latest.current = step;
  useEffect(() => {
    if (!registry || !active) return undefined;
    const get = () => ({ key, ...latest.current });
    return registry.register(key, order, get);
  }, [registry, key, order, active]);
}

export function SaveFailedDialog({ open, detail, onRefresh, refreshing = false }: {
  open: boolean;
  /** The error the server answered with. */
  detail: string;
  onRefresh: () => void;
  refreshing?: boolean;
}) {
  const t = useTranslations('edit_session');
  if (!open) return null;
  return (
    <div style={overlayStyle} role="alertdialog" aria-modal="true" aria-labelledby="edit-session-failed-title">
      <div style={{ ...modalStyle, width: 420 }}>
        <h3 id="edit-session-failed-title" style={{ margin: '0 0 10px', fontSize: 17 }}>{t('save_failed_title')}</h3>
        <p style={{ margin: 0, fontSize: 15, lineHeight: 1.5 }}>{t('save_failed_message')}</p>
        <p data-save-failed-detail style={{ ...formErrorStyle, margin: '14px 0 0' }}>{detail}</p>
        <div style={{ ...modalActionsRowStyle, marginTop: 24 }}>
          <button type="button" onClick={onRefresh} disabled={refreshing} style={primaryBtnStyle()}>
            {t('refresh')}
          </button>
        </div>
      </div>
    </div>
  );
}
