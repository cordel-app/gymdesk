'use client';

import React from 'react';
import { formFieldLabelStyle, formHelpTextStyle } from '@/components/formChrome';

/** #2623: one boolean setting's row — label left, toggle (or Yes/No) right. */
export const productFlagRowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  flexWrap: 'wrap',
  columnGap: 16,
};

/** The label half of a flag row: the field label's look, without its bottom margin. */
const productFlagLabelStyle: React.CSSProperties = {
  ...formFieldLabelStyle,
  marginBottom: 0,
  minWidth: 0,
};

/**
 * #2623: one boolean product setting on one line — its label on the left, the
 * control (`YesNoToggle` in Edit mode, the Yes/No value otherwise) on the right,
 * so every flag of the group shares one right edge. Both product forms (Gym
 * Products and Base Products) draw their flags through it. It holds no state and
 * resolves no locale key: the label, the control and the help are the page's.
 *
 * #3625: `help` is the sentence under the row explaining what turning the flag
 * on does. The forms pass it; the read-only view does not, since a value nobody
 * can change there needs no instructions (#797). It wraps below the row, so it
 * stays readable at phone width.
 */
export function ProductFlagRow({ label, help, children }: { label: string; help?: string; children: React.ReactNode }) {
  const row = (
    <div style={productFlagRowStyle}>
      <span style={productFlagLabelStyle}>{label}</span>
      {children}
    </div>
  );
  if (!help) return row;
  return (
    <div>
      {row}
      <div style={formHelpTextStyle}>{help}</div>
    </div>
  );
}
