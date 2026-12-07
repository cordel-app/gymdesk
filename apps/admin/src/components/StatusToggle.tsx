'use client';

import React from 'react';
import { statusColors } from '@/components/StatusBadge';
import { TOGGLE_ACTIVE_TEXT, TOGGLE_BORDER, TOGGLE_INACTIVE_TEXT, TOGGLE_TRACK_BG } from '@/components/toggleChrome';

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
 *
 * #4021 — `tone="theme"` draws the selected segment in the Theme's toggle colours
 * (`--gd-toggle-*`, #4028) instead of the status's chip colours, for a status
 * control whose ticket keeps the chip palette to chips (the Gym's three states).
 */
export type StatusToggleTone = 'status' | 'theme';

/** The selected / unselected colours of one segment. */
export function statusToggleSegmentColors(value: string, selected: boolean, tone: StatusToggleTone): { bg: string; fg: string; border: string } {
  if (!selected) return { bg: TOGGLE_TRACK_BG, fg: TOGGLE_INACTIVE_TEXT, border: TOGGLE_BORDER };
  if (tone === 'theme') return { bg: TOGGLE_TRACK_BG, fg: TOGGLE_ACTIVE_TEXT, border: TOGGLE_ACTIVE_TEXT };
  const c = statusColors(value);
  return { bg: c.bg, fg: c.fg, border: c.fg };
}

export interface StatusToggleOption {
  value: string;
  label: string;
  /** #4022 — an option the current status cannot move to (a one-way lifecycle). */
  disabled?: boolean;
  /** Why the option is disabled, shown as its tooltip. */
  title?: string;
}

export function StatusToggle({ options, value, onChange, disabled = false, ariaLabel, title, tone = 'status' }: {
  options: readonly StatusToggleOption[];
  value: string;
  onChange: (value: string) => void;
  disabled?: boolean;
  ariaLabel: string;
  title?: string;
  tone?: StatusToggleTone;
}) {
  return (
    <div role="group" aria-label={ariaLabel} title={title} style={{ display: 'inline-flex', gap: 0 }}>
      {options.map((opt, i) => {
        const selected = opt.value === value;
        const first = i === 0;
        const last = i === options.length - 1;
        const c = statusToggleSegmentColors(opt.value, selected, tone);
        const optDisabled = disabled || (!selected && !!opt.disabled);
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={selected}
            disabled={optDisabled}
            title={opt.title}
            onClick={() => { if (!selected) onChange(opt.value); }}
            style={{
              padding: '4px 12px',
              fontSize: 13,
              fontWeight: selected ? 700 : 500,
              whiteSpace: 'nowrap',
              cursor: optDisabled ? 'not-allowed' : selected ? 'default' : 'pointer',
              opacity: optDisabled ? 0.6 : 1,
              background: c.bg,
              color: c.fg,
              border: `1px solid ${c.border}`,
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
