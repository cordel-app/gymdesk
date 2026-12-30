'use client';

import React, { ReactNode, useEffect, type CSSProperties } from 'react';
import { modalStyle, overlayStyle, primaryBtnStyle } from './ui';
import { errorTextColor, modalActionsRowStyle, secondaryBtnStyle } from './formChrome';

interface CrudModalProps {
  open: boolean;
  title: string;
  error?: string | null;
  /** #4865 — optional node under the error line (what is known of a failed confirmation). */
  errorDetail?: ReactNode;
  saving?: boolean;
  saveDisabled?: boolean;
  hideSave?: boolean;
  cancelLabel: string;
  saveLabel: string;
  onCancel: () => void;
  onSave: () => void;
  children: ReactNode;
  /** Optional node rendered before the Cancel/Save buttons (e.g. a Delete button). */
  extraFooter?: ReactNode;
  /** #3498 — optional node at the header's right (the payment modal's amount); the header wraps on a narrow screen. */
  headerAside?: ReactNode;
  /**
   * #4573 — keep the dialog inside the viewport: the header and the Cancel/Save
   * footer stay put while only the content between them scrolls, and the page
   * behind does not scroll while the dialog is open. The payment modal (Save &
   * Pay, Pay now) opts in; content that fits looks exactly as before.
   */
  scrollBody?: boolean;
}

export function CrudModal({ open, title, error, errorDetail, saving, saveDisabled, hideSave, cancelLabel, saveLabel, onCancel, onSave, children, extraFooter, headerAside, scrollBody }: CrudModalProps) {
  useBodyScrollLock(open && !!scrollBody);
  if (!open) return null;

  return (
    <div style={scrollBody ? scrollOverlayStyle : overlayStyle} onClick={onCancel}>
      <div style={scrollBody ? scrollModalStyle : modalStyle} data-crud-modal-scroll={scrollBody ? '' : undefined} onClick={(e) => e.stopPropagation()}>
        {headerAside ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, margin: '0 0 20px', flexShrink: 0 }}>
            <h2 style={{ margin: 0 }}>{title}</h2>
            {headerAside}
          </div>
        ) : (
          <h2 style={{ margin: '0 0 20px', flexShrink: 0 }}>{title}</h2>
        )}

        {scrollBody ? <div data-crud-modal-body style={scrollBodyStyle}>{children}</div> : children}

        {error && <p style={{ color: errorTextColor, margin: '8px 0 0', fontSize: 14, flexShrink: 0 }}>{error}</p>}
        {error && errorDetail}

        {/*
          * #1028: a form's action group is left-aligned, from the one shared
          * declaration (`modalActionsRowStyle`), so the Modal CRUD shape and the
          * inline card forms put Cancel/Save in the same place.
          *
          * `hideSave` is the one exception, and it is not a form: it is how this
          * component renders a read-only Details view, whose single Close button
          * keeps the dialog convention every standalone Details modal in the app
          * already uses. The order inside the row is untouched either way —
          * `extraFooter` (a Delete, a View Audit Log link) still comes first.
          */}
        <div style={hideSave ? { ...modalActionsRowStyle, justifyContent: 'flex-end' } : modalActionsRowStyle}>
          {extraFooter}
          <button onClick={onCancel} style={secondaryBtnStyle} disabled={saving}>{cancelLabel}</button>
          {!hideSave && <button onClick={onSave} style={primaryBtnStyle()} disabled={saving || saveDisabled}>{saveLabel}</button>}
        </div>
      </div>
    </div>
  );
}

/** #4573 — while `active`, the page behind a dialog does not scroll; the previous value is restored on close. */
function useBodyScrollLock(active: boolean) {
  useEffect(() => {
    if (!active || typeof document === 'undefined') return;
    const body = document.body;
    const previous = body.style.overflow;
    body.style.overflow = 'hidden';
    return () => { body.style.overflow = previous; };
  }, [active]);
}

// #4573 — the fixed overlay is the visible viewport, padded so the dialog keeps
// off its edges; the dialog is a column capped at the overlay's height, and only
// its body scrolls, that scroll never chaining to the page behind.
const scrollOverlayStyle: CSSProperties = { ...overlayStyle, padding: 16, boxSizing: 'border-box', overscrollBehavior: 'contain' };
const scrollModalStyle: CSSProperties = {
  ...modalStyle,
  display: 'flex',
  flexDirection: 'column',
  maxHeight: '100%',
  boxSizing: 'border-box',
  maxWidth: '100%',
};
const scrollBodyStyle: CSSProperties = { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain' };

export function FormLabel({ children }: { children: ReactNode }) {
  return <label style={labelStyle}>{children}</label>;
}

export function FormInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} style={{ ...inputStyle, ...props.style }} />;
}

const labelStyle: React.CSSProperties = { display: 'block', fontSize: 14, fontWeight: 500, marginBottom: 4, marginTop: 14, color: 'var(--gd-text-secondary, #374151)' };
const inputStyle: React.CSSProperties = { width: '100%', padding: '10px 12px', borderRadius: 6, border: '1px solid var(--gd-input-border, #d1d5db)', background: 'var(--gd-input-bg, #ffffff)', fontSize: 15, boxSizing: 'border-box' };
