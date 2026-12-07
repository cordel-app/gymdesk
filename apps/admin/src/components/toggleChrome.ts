import type React from 'react';
import { filterControlStyle } from '@/components/FilterBar';

/**
 * #4028 — the one look of a toggle, in the Theme's Buttons & Toggles section:
 * the segmented Cards/List view toggles and the Yes/No switches. No toggle
 * spells a state colour of its own (no green Active, no grey Inactive); every
 * colour is a `--gd-toggle-*` variable `applyTokens()` writes, and the literal
 * after each is only the default theme's value for the frames before it runs.
 */
export const TOGGLE_TRACK_BG = 'var(--gd-toggle-track-bg, #ffffff)';
export const TOGGLE_BORDER = 'var(--gd-toggle-border, #d1d5db)';
export const TOGGLE_ACTIVE_TRACK_BG = 'var(--gd-toggle-active-track-bg, #6c63ff)';
export const TOGGLE_INACTIVE_TRACK_BG = 'var(--gd-toggle-inactive-track-bg, #d1d5db)';
export const TOGGLE_THUMB = 'var(--gd-toggle-thumb, #ffffff)';
export const TOGGLE_ACTIVE_TEXT = 'var(--gd-toggle-active-text, #6c63ff)';
export const TOGGLE_INACTIVE_TEXT = 'var(--gd-toggle-inactive-text, #111827)';

/** One segment of a view toggle (Cards | List), `index` of `count` segments. */
export function viewToggleSegmentStyle(selected: boolean, index: number, count: number): React.CSSProperties {
  const first = index === 0;
  const last = index === count - 1;
  return {
    ...filterControlStyle,
    cursor: 'pointer',
    background: TOGGLE_TRACK_BG,
    border: `1px solid ${selected ? TOGGLE_ACTIVE_TEXT : TOGGLE_BORDER}`,
    borderRadius: `${first ? 6 : 0}px ${last ? 6 : 0}px ${last ? 6 : 0}px ${first ? 6 : 0}px`,
    marginLeft: first ? 0 : -1,
    position: 'relative',
    zIndex: selected ? 1 : 0,
    fontWeight: selected ? 700 : 500,
    color: selected ? TOGGLE_ACTIVE_TEXT : TOGGLE_INACTIVE_TEXT,
  };
}

/** A switch's track: the active or inactive track colour. */
export function switchTrackStyle(checked: boolean): React.CSSProperties {
  return {
    position: 'relative', width: 36, height: 20, borderRadius: 10, flexShrink: 0,
    background: checked ? TOGGLE_ACTIVE_TRACK_BG : TOGGLE_INACTIVE_TRACK_BG,
    transition: 'background 120ms',
  };
}

/** A switch's thumb. */
export function switchThumbStyle(checked: boolean): React.CSSProperties {
  return {
    position: 'absolute', top: 2, left: checked ? 18 : 2, width: 16, height: 16,
    borderRadius: '50%', background: TOGGLE_THUMB, transition: 'left 120ms',
  };
}

/** The answer printed beside a switch (Yes / No). */
export function switchLabelStyle(checked: boolean): React.CSSProperties {
  return { color: checked ? TOGGLE_ACTIVE_TEXT : TOGGLE_INACTIVE_TEXT };
}
