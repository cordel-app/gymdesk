'use client';

import React from 'react';
import { statusColors } from '@/components/StatusBadge';
import { TOGGLE_BORDER, TOGGLE_INACTIVE_TEXT, TOGGLE_TRACK_BG } from '@/components/toggleChrome';

/**
 * #4017 — the status control an expanded card carries in its top-right corner, in
 * place of a Status dropdown: one segment per settable status, the selected one
 * painted in that status's own chip colours (`statusColors()`, the StatusBadge
 * palette: Active green, Inactive grey), the others neutral.
 *
 * It decides nothing: the options, the current value and what choosing one does
 * (persisting it through the entity's existing save) are the caller's. A current
 * value no option names (an Expired Promotion) selects no segment, so choosing one
 * is still an explicit act.
 */
export interface StatusToggleOption {
  value: string;
  label: string;
}

export function StatusToggle({ options, value, onChange, disabled = false, ariaLabel, title }: {
  options: readonly StatusToggleOption[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  ariaLabel: string;
  title?: string;
}) {
  return (
    <div role="group" aria-label={ariaLabel} title={title} style={{ display: 'inline-flex', gap: 0 }}>
      {options.map((opt, i) => {
        const selected = opt.value === value;
        const first = i === 0;
        const last = i === options.length - 1;
        const c = statusColors(opt.value);
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={selected}
            disabled={disabled}
            onClick={() => { if (!selected) onChange(opt.value); }}
            style={{
              padding: '4px 12px',
              fontSize: 13,
              fontWeight: selected ? 700 : 500,
              whiteSpace: 'nowrap',
              cursor: disabled ? 'not-allowed' : selected ? 'default' : 'pointer',
              opacity: disabled ? 0.6 : 1,
              background: selected ? c.bg : TOGGLE_TRACK_BG,
              color: selected ? c.fg : TOGGLE_INACTIVE_TEXT,
              border: `1px solid ${selected ? c.fg : TOGGLE_BORDER}`,
              borderRadius: `${first ? 999 : 0}px ${last ? 999 : 0}px ${last ? 999 : 0}px ${first ? 999 : 0}px`,
              marginLeft: first ? 0 : -1,
              position: 'relative',
              zIndex: selected ? 1 : 0,
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
