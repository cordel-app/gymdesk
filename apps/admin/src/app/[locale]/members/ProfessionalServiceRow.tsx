'use client';

// #3090 stage 8 — one Professional Service row, as both sections of the Member's
// Professional Services tab draw it: Professional Services Balance and
// Professional Services Schedule. The header (chevron, thumbnail, name, a summary
// line, an optional chip and the row's actions) is one button that expands the
// row; what the row shows below it is the section's own. Presentation only: it
// resolves no locale key, names no endpoint and decides no permission.

import React from 'react';
import { cardMutedTextStyle, innerCardStyle } from '@/components/formChrome';

export function ProfessionalServiceRow({
  name, imageThumbnailUrl, summary, chip, actions, expanded, onToggle, toggleLabel, onImageClick, children,
}: {
  name: string;
  imageThumbnailUrl?: string | null;
  /** The muted line under the name (the balance, or the schedule summary). */
  summary: React.ReactNode;
  /** A status chip beside the name (the Schedule section's Active / None). */
  chip?: React.ReactNode;
  /** The row's `⋮` menu, a sibling of the expand button rather than inside it. */
  actions?: React.ReactNode;
  expanded: boolean;
  onToggle: () => void;
  toggleLabel: string;
  onImageClick?: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div style={innerCardStyle} data-testid="professional-service-row">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={toggleLabel}
          onClick={onToggle}
          style={headerButton}
        >
          <span aria-hidden="true" style={{ width: 12 }}>{expanded ? '▾' : '▸'}</span>
          {imageThumbnailUrl && (
            <span
              role="button"
              tabIndex={0}
              aria-label={name}
              style={{ cursor: onImageClick ? 'zoom-in' : 'default', display: 'inline-flex' }}
              onClick={(e) => { if (!onImageClick) return; e.stopPropagation(); e.preventDefault(); onImageClick(); }}
              onKeyDown={(e) => {
                if (!onImageClick) return;
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); onImageClick(); }
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={imageThumbnailUrl} alt="" style={thumbnail} />
            </span>
          )}
          <span style={{ minWidth: 0, flex: 1 }}>
            <span style={nameLine}>
              <span style={{ fontWeight: 500, fontSize: 14 }}>{name}</span>
              {chip}
            </span>
            <span style={{ ...cardMutedTextStyle, display: 'block' }}>{summary}</span>
          </span>
        </button>
        {actions}
      </div>
      {expanded && children && <div style={{ marginTop: 10 }}>{children}</div>}
    </div>
  );
}

const headerButton: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1,
  background: 'none', border: 'none', padding: 0, cursor: 'pointer',
  textAlign: 'left', color: 'inherit', font: 'inherit',
};
const thumbnail: React.CSSProperties = {
  width: 36, height: 36, borderRadius: '50%', objectFit: 'cover', flexShrink: 0,
};
const nameLine: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' };
