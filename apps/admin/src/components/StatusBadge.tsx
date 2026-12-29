'use client';

import React from 'react';

const COLORS: Record<string, { bg: string; fg: string }> = {
  active:       { bg: '#e6f6ec', fg: '#1e7e40' },
  inactive:     { bg: '#f0f0f0', fg: '#666666' },
  // #4015: every other "on / in force" value wears Active's green and every "off" value
  // Inactive's grey, so the same meaning reads the same in every module.
  enabled:      { bg: '#e6f6ec', fg: '#1e7e40' },
  disabled:     { bg: '#f0f0f0', fg: '#666666' },
  available:    { bg: '#e6f6ec', fg: '#1e7e40' },
  published:    { bg: '#e6f6ec', fg: '#1e7e40' },
  // A price row applied to the assigned plans is the price in force (Plans' Price History).
  applied:      { bg: '#e6f6ec', fg: '#1e7e40' },
  paused:       { bg: '#fff4e0', fg: '#b26a00' },
  // #3614: a gym in Maintenance wears the waiting tone.
  maintenance:  { bg: '#fff4e0', fg: '#b26a00' },
  cancelled:    { bg: '#fdeaea', fg: '#c0392b' },
  expired:      { bg: '#f3eafd', fg: '#7d3cbd' },
  // #3307 stage 3: a checkout that expired after 24 hours wears the expired tone.
  expired_24h:  { bg: '#f3eafd', fg: '#7d3cbd' },
  draft:        { bg: '#eef2f7', fg: '#5a6b7b' },
  // #2949: an item in the member's cart wears the `draft` tone it replaces.
  in_cart:      { bg: '#eef2f7', fg: '#5a6b7b' },
  deleted:      { bg: '#fdeaea', fg: '#c0392b' },
  invited:      { bg: '#e8f0fe', fg: '#1a56a8' },
  not_enrolled: { bg: '#f0f0f0', fg: '#666666' },
  suspended:    { bg: '#fdeaea', fg: '#c0392b' },
  // #948 §4: an Assigned Personal Goal's progress. Each one reuses a pair already
  // in this map rather than introducing a colour — `achieved` is the green every
  // live row wears, `abandoned` the neutral grey of an inactive one, and
  // `in_progress` the blue-grey `draft` tone, so the three read apart without this
  // component growing a palette of its own.
  in_progress:  { bg: '#eef2f7', fg: '#5a6b7b' },
  achieved:     { bg: '#e6f6ec', fg: '#1e7e40' },
  abandoned:    { bg: '#f0f0f0', fg: '#666666' },
  // Payment request statuses
  pending:      { bg: '#fff4e0', fg: '#b26a00' },
  // #4848: an activated Product line whose start date is ahead, in the tone a future-dated plan wears.
  future_activation: { bg: '#fff4e0', fg: '#b26a00' },
  // #1108 stage 2: a membership awaiting its first payment wears the waiting tone.
  pending_payment: { bg: '#fff4e0', fg: '#b26a00' },
  // #2625: a cancelled Membership Plan still giving access until its End Date.
  cancels_on_end_date: { bg: '#fff4e0', fg: '#b26a00' },
  // #3302: a running plan the open Draft cancels on Save & Pay — the waiting tone, not Active's.
  to_be_canceled: { bg: '#fff4e0', fg: '#b26a00' },
  active_cancel_at_period_end: { bg: '#fff4e0', fg: '#b26a00' },
  // #3114: a cancelling plan marked for reactivation in the open In Cart.
  to_be_reactivated: { bg: '#fff4e0', fg: '#b26a00' },
  // #3358: a cancelling plan the open In Cart cancels today instead.
  to_be_canceled_immediately: { bg: '#fff4e0', fg: '#b26a00' },
  // #4828 stage 4: a supplier's bank account whose IBAN was checked.
  verified:     { bg: '#e6f6ec', fg: '#1e7e40' },
  completed:    { bg: '#e6f6ec', fg: '#1e7e40' },
  // #4206: a Merchandise delivery with some units handed over, and one closed with units left.
  partially_delivered: { bg: '#fff4e0', fg: '#b26a00' },
  closed:       { bg: '#f0f0f0', fg: '#666666' },
  failed:       { bg: '#fdeaea', fg: '#c0392b' },
  // #3186: a persisted obligation due and not collected (Home's mandatory-product section).
  overdue:      { bg: '#fdeaea', fg: '#c0392b' },
  // #1238: Access Rights
  granted:      { bg: '#e6f6ec', fg: '#1e7e40' },
  to_be_reviewed: { bg: '#fff4e0', fg: '#b26a00' },
  revoked:      { bg: '#fdeaea', fg: '#c0392b' },
};

const DEFAULT = { bg: '#f0f0f0', fg: '#666666' };

/**
 * The chip colours of a status — the one palette a status is drawn in. `StatusToggle`
 * (#4017) paints its selected option with it, so a toggle and a badge for the same
 * status cannot read in two colours.
 */
export function statusColors(status: string): { bg: string; fg: string } {
  return COLORS[status] ?? DEFAULT;
}

/**
 * #4454 — the same palette expressed in the Theme's semantic status colours
 * (Global Style → Status: Success, Warning, Error, Info), each tone tinted over
 * the card background the way the app tints a status, so a badge stays legible
 * on a dark Theme. Every status keeps the tone its fixed pair above gives it;
 * a grey, blue-grey or purple one reads in the muted text colour. Opt-in
 * (`themed`), so no other screen's badge changes.
 */
const THEMED_TONE_BY_FG: Record<string, string> = {
  '#1e7e40': 'var(--gd-status-success, #1e7e40)',
  '#b26a00': 'var(--gd-status-warning, #b26a00)',
  '#c0392b': 'var(--gd-status-error, #c0392b)',
  '#1a56a8': 'var(--gd-status-info, #1a56a8)',
};
const THEMED_NEUTRAL_TONE = 'var(--gd-text-muted, #666666)';

export function themedStatusColors(status: string): { bg: string; fg: string } {
  const fg = THEMED_TONE_BY_FG[statusColors(status).fg] ?? THEMED_NEUTRAL_TONE;
  return { fg, bg: `color-mix(in srgb, ${fg} 14%, var(--gd-card-bg, #ffffff))` };
}

export function StatusBadge({ status, label, themed = false }: { status: string; label: string; themed?: boolean }) {
  const c = themed ? themedStatusColors(status) : statusColors(status);
  return (
    <span style={{
      background: c.bg,
      color: c.fg,
      borderRadius: 999,
      padding: '3px 10px',
      fontSize: 13,
      fontWeight: 600,
      whiteSpace: 'nowrap',
    }}>
      {label}
    </span>
  );
}
