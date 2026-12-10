'use client';

import React from 'react';
import Link from 'next/link';
import { overlayStyle, modalStyle, dangerBtnStyle } from './ui';
import { mutedTextColor, secondaryBtnStyle, separatorColor } from './formChrome';

/**
 * #62: warns before editing/deleting a shared catalog entity that other
 * records depend on. Generic: pages fetch GET /<entity>/:id/references and
 * feed the result here; new catalog entities reuse it as-is.
 */

export interface ReferenceReport {
  entityId: number;
  usageCount: number;
  references: DependencyReference[];
}

/** One referencing record; `kind` is set when a report mixes entity types (#3992). */
export interface DependencyReference { id: number; name: string; kind?: string; status?: string }

interface DependencyDialogProps {
  open: boolean;
  message: string;
  question: string;
  references: DependencyReference[];
  /** #3992: how a reference reads, when its kind must be named (default: its name) */
  referenceLabel?: (reference: DependencyReference) => React.ReactNode;
  /** how many references exist beyond the listed ones */
  moreLabel: string | null;
  /** list page the referenced entities live on (per-item detail routes don't exist yet) */
  referenceHref?: string;
  confirmLabel: string;
  cancelLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
  busy?: boolean;
}

export function DependencyDialog({
  open, message, question, references, referenceLabel, moreLabel, referenceHref,
  confirmLabel, cancelLabel, onConfirm, onCancel, busy,
}: DependencyDialogProps) {
  if (!open) return null;

  return (
    <div style={overlayStyle} onClick={onCancel}>
      <div style={{ ...modalStyle, width: 440 }} onClick={(e) => e.stopPropagation()}>
        <p style={{ margin: 0, fontSize: 15, lineHeight: 1.5, fontWeight: 600 }}>{message}</p>

        <ul style={{
          margin: '14px 0 0', padding: '10px 14px', listStyle: 'none',
          maxHeight: 220, overflowY: 'auto', background: 'var(--gd-app-bg, #f7f7fa)',
          border: `1px solid ${separatorColor}`, borderRadius: 8,
        }}>
          {references.map((r) => (
            <li key={`${r.kind ?? ''}-${r.id}`} style={{ padding: '3px 0', fontSize: 14 }}>
              {referenceHref ? (
                <Link href={referenceHref} style={{ color: 'var(--gd-link, #4b45c6)', textDecoration: 'none' }}>{referenceLabel ? referenceLabel(r) : r.name}</Link>
              ) : (referenceLabel ? referenceLabel(r) : r.name)}
            </li>
          ))}
          {moreLabel && <li style={{ padding: '3px 0', fontSize: 13, color: mutedTextColor }}>{moreLabel}</li>}
        </ul>

        <p style={{ margin: '14px 0 0', fontSize: 15 }}>{question}</p>

        <div style={{ display: 'flex', gap: 10, marginTop: 24, justifyContent: 'flex-end' }}>
          <button onClick={onCancel} style={secondaryBtnStyle} disabled={busy}>{cancelLabel}</button>
          <button onClick={onConfirm} style={dangerBtnStyle()} disabled={busy}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}
