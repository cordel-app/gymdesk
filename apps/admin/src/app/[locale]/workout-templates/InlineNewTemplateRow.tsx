'use client';

import React, { useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { cardSurfaceStyle, primaryBtnSmall } from '@/components/ui';
import {
  formControlStyle, formErrorStyle, formFieldLabelStyle,
  inlineActionsRowStyle, secondaryBtnSmall,
} from '@/components/formChrome';

/**
 * #3567: the one inline creation row both Workout Template lists render — a
 * gym's own (`/workout-templates`) and Cordel's Base one
 * (`/platform/workout-templates`). It holds Name and Description only, with
 * Save and Cancel; everything else (status, member notes, blocks) is the
 * existing Edit flow's. The row names no endpoint: each page hands in
 * `create`, which is what keeps the two routers and their permissions apart.
 */

export interface InlineNewTemplateFields {
  name: string;
  description: string;
}

interface InlineNewState extends InlineNewTemplateFields {
  saving: boolean;
  error: string | null;
}

/** What a create submits: a trimmed name and a description, `null` when blank. */
export function inlineNewTemplatePayload(f: InlineNewTemplateFields): { name: string; description: string | null } {
  return { name: f.name.trim(), description: f.description.trim() || null };
}

export interface UseInlineNewTemplate {
  /** Whether the temporary row is shown. */
  open: boolean;
  openRow: () => void;
  cancelRow: () => void;
  row: React.ReactNode;
}

/**
 * The row's state and its JSX. `create` performs the POST and rejects with an
 * Error whose message is shown under the fields; on success the row closes and
 * `onCreated` runs (the page reloads its list).
 */
export function useInlineNewTemplate(opts: {
  create: (payload: { name: string; description: string | null }) => Promise<unknown>;
  onCreated: () => void;
}): UseInlineNewTemplate {
  const t = useTranslations('workout_templates');
  const [state, setState] = useState<InlineNewState | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  function openRow() {
    setState({ name: '', description: '', saving: false, error: null });
    setTimeout(() => nameRef.current?.focus(), 50);
  }

  function cancelRow() { setState(null); }

  async function save() {
    if (!state || state.saving) return;
    if (!state.name.trim()) {
      setState({ ...state, error: t('error_required') });
      return;
    }
    setState({ ...state, saving: true, error: null });
    try {
      await opts.create(inlineNewTemplatePayload(state));
      setState(null);
      opts.onCreated();
    } catch (err: any) {
      setState({ ...state, saving: false, error: err?.message ?? t('error_generic') });
    }
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter') save();
    if (e.key === 'Escape') cancelRow();
  }

  const row = state === null ? null : (
    <div style={rowCardStyle}>
      <div style={{ padding: '16px 20px' }}>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
          <div>
            <label style={formFieldLabelStyle}>{t('label_name')} *</label>
            <input
              ref={nameRef}
              value={state.name}
              onChange={(e) => setState({ ...state, name: e.target.value })}
              onKeyDown={onKeyDown}
              style={formControlStyle}
            />
          </div>
          <div>
            <label style={formFieldLabelStyle}>{t('label_description')}</label>
            <input
              value={state.description}
              onChange={(e) => setState({ ...state, description: e.target.value })}
              onKeyDown={onKeyDown}
              style={formControlStyle}
            />
          </div>
        </div>
        {state.error && <p style={formErrorStyle}>{state.error}</p>}
        <div style={inlineActionsRowStyle}>
          <button onClick={cancelRow} style={secondaryBtnSmall}>{t('cancel')}</button>
          <button onClick={save} disabled={state.saving} style={primaryBtnSmall()}>
            {state.saving ? t('saving') : t('save_changes')}
          </button>
        </div>
      </div>
    </div>
  );

  return { open: state !== null, openRow, cancelRow, row };
}

const rowCardStyle: React.CSSProperties = { ...cardSurfaceStyle, overflow: 'hidden', marginBottom: 8 };
