import React from 'react';

export const overlayStyle: React.CSSProperties = { position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100 };
export const modalStyle: React.CSSProperties = { background: 'var(--gd-card-bg, #ffffff)', borderRadius: 12, padding: 32, width: 420, maxWidth: '90vw', boxShadow: '0 8px 32px rgba(0,0,0,0.2)' };

/**
 * #677 — a card's themed chrome, in one place: the Card Border color and the
 * Card Border Radius the theme configures (`--gd-card-border` /
 * `--gd-card-radius`, both written by `applyTokens`) plus the card background.
 *
 * Every card surface spreads this instead of restating a border and a radius
 * of its own, so one theme change moves all of them. A card that also carries
 * an accent border while highlighted or being edited overrides `border` on top
 * of the spread and keeps the themed radius.
 */
export const cardSurfaceStyle: React.CSSProperties = {
  // #833 §4 added Card Border Width beside the colour, so the width is themed
  // too rather than being a hardcoded 1px under a configurable colour.
  border: 'var(--gd-card-border-width, 1px) solid var(--gd-card-border, #e2e2e6)',
  borderRadius: 'var(--gd-card-radius, 8px)',
  background: 'var(--gd-card-bg, #ffffff)',
};

// bg is optional; omit it to inherit the active gym's brand color via CSS variables.
// Existing callers passing a hex string keep their exact color.
export function btnStyle(bg?: string): React.CSSProperties {
  return { background: bg ?? 'var(--brand, #6c63ff)', color: '#fff', border: 'none', borderRadius: 6, padding: '9px 18px', cursor: 'pointer', fontSize: 15, fontWeight: 500 };
}

/** #613: visual state for a write control that is disabled for a read-only role. */
export function readOnlyStyle(style: React.CSSProperties, disabled: boolean): React.CSSProperties {
  return disabled ? { ...style, opacity: 0.45, cursor: 'not-allowed' } : style;
}

export function btnSmall(bg?: string): React.CSSProperties {
  return { background: bg ?? 'var(--brand, #6c63ff)', color: '#fff', border: 'none', borderRadius: 4, padding: '6px 12px', cursor: 'pointer', fontSize: 13 };
}

/**
 * #912 — the Admin UI's primary action colours, in one place.
 *
 * `primaryButton` / `primaryButtonText` are existing Theme settings and
 * `applyTokens` already writes `--gd-primary-btn` / `--gd-primary-btn-text`
 * from them (#901), so a primary action spreads these rather than spelling a
 * colour of its own. Dropping `btnStyle()`/`btnSmall()`'s argument is *not* the
 * same thing: their own default is `--brand`, which `applyTokens` maps to
 * `sidebarSelectedItemBackground` — a different Theme setting, and not an
 * action colour.
 *
 * The literals are the CSS `var()` fallbacks for the frames before
 * `applyTokens` has run, never a second source of truth: they are
 * `DEFAULT_TOKENS.colors.primaryButton` / `.primaryButtonText`, so nothing
 * looks different until a gym themes it. This module is the only place they
 * are spelled — `SectionEditButton` derives from `primaryBtnSmall()`.
 */
export const primaryActionColors: Pick<React.CSSProperties, 'background' | 'color' | 'boxShadow'> = {
  background: 'var(--gd-primary-btn, #6c63ff)',
  color: 'var(--gd-primary-btn-text, #ffffff)',
  // #4237 — the Primary Button's Border Color, drawn as a 1px inset ring so a
  // button that declared `border: none` keeps its exact size. Unset, it is
  // the button's own background, so nothing changes until a gym sets it.
  boxShadow: 'inset 0 0 0 1px var(--gd-primary-btn-border, #6c63ff)',
};

/** A primary action in a page's own chrome — `btnStyle` geometry, themed colours. */
export function primaryBtnStyle(): React.CSSProperties {
  return { ...btnStyle(), ...primaryActionColors };
}

/** A primary action inside a card or a section — `btnSmall` geometry, themed colours. */
export function primaryBtnSmall(): React.CSSProperties {
  return { ...btnSmall(), ...primaryActionColors };
}

/**
 * #4230 — a secondary action's themed colours, the other half of
 * `primaryActionColors`.
 *
 * `secondaryButton` / `secondaryButtonText` are existing Global Style settings
 * and `applyTokens` writes `--gd-secondary-btn` / `--gd-secondary-btn-text`
 * from them, and since #4237 its Border Color writes `--gd-secondary-btn-border`
 * (unset: the Input Border every Cancel already wore). The literals are the
 * `var()` fallbacks (`DEFAULT_TOKENS`), never a second source of truth.
 */
export const secondaryActionColors: Pick<React.CSSProperties, 'background' | 'color' | 'border'> = {
  background: 'var(--gd-secondary-btn, #ffffff)',
  color: 'var(--gd-secondary-btn-text, #374151)',
  border: '1px solid var(--gd-secondary-btn-border, #d1d5db)',
};

/**
 * #4476 — a tertiary action's themed colours: the dashed `+ Add …` / auxiliary
 * affordance. `applyTokens` writes `--gd-tertiary-btn`, `--gd-tertiary-btn-text`
 * and `--gd-tertiary-btn-border` from the Theme's Tertiary Button settings
 * (unset: the Card Background it sits on, the Secondary Button Text and the
 * Input Border). The border is **always dashed** — its style is not a setting,
 * only its colour is. Before the Theme has loaded the background falls back to
 * transparent, which is what these buttons drew before the setting existed.
 */
export const tertiaryActionColors: Pick<React.CSSProperties, 'background' | 'color' | 'border'> = {
  background: 'var(--gd-tertiary-btn, transparent)',
  color: 'var(--gd-tertiary-btn-text, #374151)',
  border: '1px dashed var(--gd-tertiary-btn-border, #c8c8d0)',
};

/**
 * #4230 / #4237 — a destructive action that commits (Delete, Remove, Revoke,
 * a destructive confirmation): the Theme's Danger Button. Unset, its
 * background is the Status Error colour, its text white and its border its own
 * background — what these buttons drew before the setting existed. The border
 * is an inset ring for `primaryActionColors`' reason.
 */
export const destructiveActionColors: Pick<React.CSSProperties, 'background' | 'color' | 'boxShadow'> = {
  background: 'var(--gd-danger-btn, #dc2626)',
  color: 'var(--gd-danger-btn-text, #ffffff)',
  boxShadow: 'inset 0 0 0 1px var(--gd-danger-btn-border, #dc2626)',
};

/** A destructive action in a page's own chrome or a dialog footer — `btnStyle` geometry. */
export function dangerBtnStyle(): React.CSSProperties {
  return { ...btnStyle(), ...destructiveActionColors };
}

/** A destructive action inside a card or a section — `btnSmall` geometry. */
export function dangerBtnSmall(): React.CSSProperties {
  return { ...btnSmall(), ...destructiveActionColors };
}

/**
 * #4230 — a destructive action that only opens its confirmation (Cancel
 * event, Remove): the Danger Button colour (#4237; unset, Status Error) as text over a tint of itself mixed
 * into the Card Background, so it follows both settings in light and dark
 * themes.
 */
export const destructiveSoftActionColors: Pick<React.CSSProperties, 'background' | 'color'> = {
  background: 'color-mix(in srgb, var(--gd-danger-btn, #dc2626) 10%, var(--gd-card-bg, #ffffff))',
  color: 'var(--gd-danger-btn, #dc2626)',
};
