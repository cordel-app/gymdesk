'use client';

import React from 'react';
import { formCheckboxLabelStyle, formValueStyle } from '@/components/formChrome';
import { switchLabelStyle, switchThumbStyle, switchTrackStyle } from '@/components/toggleChrome';

/** The value box a boolean field's switch sits in (`productCheckboxCellStyle`). */
const productCheckboxCellStyle: React.CSSProperties = {
  ...formCheckboxLabelStyle,
  padding: formValueStyle.padding,
  border: formValueStyle.border,
  minHeight: formValueStyle.minHeight,
};

/** How a switch that cannot be changed is dimmed (#3728, #4612). */
const DISABLED_OPACITY = 0.55;

/** The switch's track and knob, shared by the control and its read-only value. */
function SwitchTrack({ checked }: { checked: boolean }) {
  return (
    <span aria-hidden="true" style={switchTrackStyle(checked)}>
      <span style={switchThumbStyle(checked)} />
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
  checked, yesLabel, noLabel, ariaLabel, disabled = false,
}: {
  checked: boolean; yesLabel: string; noLabel: string; ariaLabel: string;
  /**
   * #4612 — drawn as the disabled switch (`YesNoToggle disabled`'s dimming), for a value that is a
   * control in the same grid's Edit mode, so the read-only card says it cannot be changed here.
   * Still a value: no `<input>`.
   */
  disabled?: boolean;
}) {
  return (
    <span
      role="img"
      aria-label={`${ariaLabel}: ${checked ? yesLabel : noLabel}`}
      aria-disabled={disabled || undefined}
      style={{ ...productCheckboxCellStyle, gap: 10, cursor: 'default', opacity: disabled ? DISABLED_OPACITY : 1 }}
    >
      <SwitchTrack checked={checked} />
      <span aria-hidden="true" style={switchLabelStyle(checked)}>{checked ? yesLabel : noLabel}</span>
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
    <label style={{ ...productCheckboxCellStyle, position: 'relative', cursor: disabled ? 'default' : 'pointer', gap: 10, opacity: disabled ? DISABLED_OPACITY : 1 }}>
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
      <span style={switchLabelStyle(checked)}>{checked ? yesLabel : noLabel}</span>
    </label>
  );
}
