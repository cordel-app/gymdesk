'use client';

import React from 'react';
import { formCheckboxLabelStyle, formValueStyle } from '@/components/formChrome';

/** The value box a boolean field's switch sits in (`productCheckboxCellStyle`). */
const productCheckboxCellStyle: React.CSSProperties = {
  ...formCheckboxLabelStyle,
  padding: formValueStyle.padding,
  border: formValueStyle.border,
  minHeight: formValueStyle.minHeight,
};

/** The switch's track and knob, shared by the control and its read-only value. */
function SwitchTrack({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden="true"
      style={{
        position: 'relative', width: 36, height: 20, borderRadius: 10, flexShrink: 0,
        background: checked ? 'var(--gd-primary-btn, var(--brand, #6c63ff))' : 'var(--gd-input-border, #ccc)',
        transition: 'background 120ms',
      }}
    >
      <span
        style={{
          position: 'absolute', top: 2, left: checked ? 18 : 2, width: 16, height: 16,
          borderRadius: '50%', background: '#fff', transition: 'left 120ms',
        }}
      />
    </span>
  );
}

/**
 * #3743: a Yes/No setting shown read-only as the same switch the form draws,
 * so the read-only card reads in the Edit form's shape. It is a value, not a
 * control: no `<input>`, no handler, nothing focusable — the expanded card
 * holds no control of any kind (#797). The answer is printed beside it and the
 * accessible name carries both the label and the answer.
 */
export function YesNoToggleValue({
  checked, yesLabel, noLabel, ariaLabel,
}: { checked: boolean; yesLabel: string; noLabel: string; ariaLabel: string }) {
  return (
    <span
      role="img"
      aria-label={`${ariaLabel}: ${checked ? yesLabel : noLabel}`}
      style={{ ...productCheckboxCellStyle, gap: 10, cursor: 'default' }}
    >
      <SwitchTrack checked={checked} />
      <span aria-hidden="true">{checked ? yesLabel : noLabel}</span>
    </span>
  );
}

/**
 * #2606: a Yes/No switch. The answer is always printed beside it, and it is a
 * real checkbox underneath (`role="switch"`), so the keyboard and a screen
 * reader get the same control a click does. Colours are the Theme's primary.
 */
export function YesNoToggle({
  checked, onChange, yesLabel, noLabel, ariaLabel, disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  yesLabel: string;
  noLabel: string;
  ariaLabel: string;
  /** #3728 — a toggle that cannot be changed (read-only, or switched off by Cordel). */
  disabled?: boolean;
}) {
  return (
    <label style={{ ...productCheckboxCellStyle, position: 'relative', cursor: disabled ? 'default' : 'pointer', gap: 10, opacity: disabled ? 0.55 : 1 }}>
      <input
        type="checkbox"
        role="switch"
        aria-label={ariaLabel}
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        style={{ position: 'absolute', opacity: 0, width: 0, height: 0 }}
      />
      <SwitchTrack checked={checked} />
      {checked ? yesLabel : noLabel}
    </label>
  );
}
