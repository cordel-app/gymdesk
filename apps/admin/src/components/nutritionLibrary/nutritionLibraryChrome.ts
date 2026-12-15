import type { CSSProperties } from 'react';
import { cardSurfaceStyle } from '../ui';
import {
  cardBackgroundColor,
  errorTextColor,
  formControlStyle,
  formFieldLabelStyle,
  imageTransparencyFrameStyle,
  inputControlColors,
  inputFocusBorderColor,
  mutedTextColor,
} from '../formChrome';

/**
 * #4432 — the Nutrition Library's own chrome, in one place.
 *
 * Both libraries (a gym's `nutrition/nutrition-library` and Cordel's Base
 * `cordel/nutrition-library`) and the shared read-only view used to declare
 * these styles each for themselves, with fixed hexes (`#555` labels, `#ccc`
 * borders, white inputs, a `#4b45c6` editing border, fixed green and blue
 * chips). Every value here is a Global Style variable (the literal is only the
 * `var()` fallback for the frames before `applyTokens()` has run) or a style
 * `formChrome` already declares, so the two edit forms cannot drift apart and a
 * theme change reaches both.
 */

/** A tint of a theme colour over the card surface, the way the app tints a status. */
function themeTint(color: string, percent: number): string {
  return `color-mix(in srgb, ${color} ${percent}%, ${cardBackgroundColor})`;
}

/** A category reads in the Theme's Status Success colour, a quality in Status Info. */
export const CATEGORY_TONE = 'var(--gd-status-success, #15803d)';
export const QUALITY_TONE = 'var(--gd-status-info, #1d4ed8)';
/** A selected toggle chip in the edit form is the Theme's primary action colour. */
export const SELECTED_TONE = 'var(--gd-primary-btn, #6c63ff)';

/** The label above an edit-form field: `formChrome`'s, the Theme's secondary text. */
export const nutritionFieldLabelStyle: CSSProperties = formFieldLabelStyle;

/** Name input and Description textarea: the Theme's Inputs section. */
export const nutritionInputStyle: CSSProperties = formControlStyle;

/** The list's search box — its own geometry, the Theme's input colours. */
export const nutritionSearchInputStyle: CSSProperties = {
  ...inputControlColors,
  padding: '9px 12px',
  fontSize: 14,
  minWidth: 220,
};

/** An error line in the form (a failed save, a failed upload). */
export const nutritionErrorTextStyle: CSSProperties = {
  color: errorTextColor,
  fontSize: 13,
  margin: '0 0 8px',
};

/** A hint under a control (accepted formats, "upload after creating"). */
export const nutritionHintTextStyle: CSSProperties = {
  margin: 0,
  fontSize: 12,
  color: mutedTextColor,
};

/**
 * The card a food row sits in. While a row is being created or edited it is
 * marked with the Theme's Input Focus Border Color, the colour a focused
 * control wears — not a purple of its own.
 */
export function nutritionCardStyle(highlighted: boolean): CSSProperties {
  return {
    ...cardSurfaceStyle,
    ...(highlighted ? { border: `1.5px solid ${inputFocusBorderColor}` } : {}),
    overflow: 'hidden',
    marginBottom: 12,
  };
}

function badgeStyle(tone: string): CSSProperties {
  return {
    background: themeTint(tone, 12),
    border: `1px solid ${themeTint(tone, 35)}`,
    color: tone,
    borderRadius: 12,
    padding: '2px 10px',
    fontSize: 12,
    fontWeight: 500,
  };
}

/** A category's badge in the collapsed list row. */
export const nutritionCategoryChipStyle: CSSProperties = badgeStyle(CATEGORY_TONE);

/** A nutritional quality's badge in the collapsed list row. */
export const nutritionQualityChipStyle: CSSProperties = badgeStyle(QUALITY_TONE);

/**
 * The look of a category or quality option: a toggle in the edit form, a chip
 * in the read-only view (`taxonomyChipStyle`). Selected takes a tint of the
 * Theme's primary action colour, unselected the input border and muted text, so
 * both halves read as the same control and the state never rests on a hex.
 */
export function nutritionToggleChipStyle(selected: boolean): CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    padding: '4px 12px',
    borderRadius: 12,
    border: `1px solid ${selected ? themeTint(SELECTED_TONE, 45) : 'var(--gd-input-border, #d1d5db)'}`,
    background: selected ? themeTint(SELECTED_TONE, 12) : 'transparent',
    color: selected ? 'var(--gd-color-body, #333)' : mutedTextColor,
    fontSize: 13,
    fontWeight: 500,
    userSelect: 'none',
  };
}

/** An option in the edit form: the toggle chip, clickable. */
export function nutritionCheckboxLabelStyle(selected: boolean): CSSProperties {
  return { ...nutritionToggleChipStyle(selected), gap: 0, cursor: 'pointer' };
}

/**
 * The 1:1 frame a food image sits in, with the checkerboard that makes a
 * transparent background legible — `formChrome`'s, so the gym library's upload
 * control (`ImageUploadField`) and Cordel's media area draw the same frame.
 */
export const nutritionImageFrameStyle: CSSProperties = imageTransparencyFrameStyle;

/** The "No image" line inside an empty frame. */
export const nutritionNoImageTextStyle: CSSProperties = {
  color: mutedTextColor,
  fontSize: 12,
  textAlign: 'center',
  padding: 8,
};
