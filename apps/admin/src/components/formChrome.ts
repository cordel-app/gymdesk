import React from 'react';
import { secondaryActionColors, tertiaryActionColors } from './ui';

// #929 — the chrome a card draws around its *fields*, in one place.
//
// `listChrome.ts` does this for a list's header band, surface and row dividers
// and `headerChrome.ts` for the top header; what neither covered is the inside
// of an expanded card: its section headers, its label/value pairs, its inputs
// and its Save/Cancel pair. Every Member card file had grown its own copy of
// those — nine files declaring `card`, `subLabel`, `labelStyle`, `inputStyle`,
// `saveBtn` and `cancelBtn` with slightly different numbers in each, so one
// section's input was 13px on a 6px radius and the next one's 14px on a 4px
// radius, and a Save button was a hardcoded `#6c63ff` the Theme could not
// reach.
//
// So this module holds the values, and a page spreads them instead of restating
// them. Three of them are deliberately *not* new numbers: the control box, the
// field label and the section header are the ones the Products inline
// form already uses, because that screen is the look & feel the Member card is
// being brought in line with.
//
// Colours come from the Theme's own variables where one exists (`--gd-input-*`,
// `--gd-card-*`, and `primaryActionColors` for a primary action in `ui.tsx`),
// with the pre-token literal as the `var()` fallback for the frames before
// `applyTokens()` has run — never as a second source of truth.

import { cardSurfaceStyle } from './ui';
import { NUMBER_INPUT_SPINNER_CSS } from '@/lib/numberInputSpinner';

/** A section header inside a card — `PROFILE`, `MEMBERSHIP PLANS`. */
export const cardSectionLabelStyle: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 700,
  // #4268 — the Theme's muted text colour (Global Style → Text), same fallback grey.
  color: 'var(--gd-text-muted, #888)',
  textTransform: 'uppercase',
  letterSpacing: '0.07em',
  marginBottom: 8,
};

/**
 * A heading one level below that — the sub-grouping inside a section
 * (`ACTIVE`, `INACTIVE`). Quieter than the section header above it, so the
 * hierarchy is readable without a second type size per page.
 */
export const cardSubLabelStyle: React.CSSProperties = {
  fontSize: 11,
  fontWeight: 600,
  color: 'var(--gd-text-muted, #aaa)',
  textTransform: 'uppercase',
  letterSpacing: '0.05em',
  marginBottom: 4,
};

/** The space between one section of a card and the next. */
export const cardSectionGap = 20;

/** A card's first section: spacing below it, nothing above it. */
export const cardSectionStyle: React.CSSProperties = {
  marginBottom: cardSectionGap,
};

/**
 * Every section after it (#929 §4): the same spacing, plus the hairline that
 * separates it from the section above — the card's own themed border colour, so
 * a separator inside a card and the card's own edge are one decision.
 */
export const cardSectionDividedStyle: React.CSSProperties = {
  ...cardSectionStyle,
  paddingTop: cardSectionGap,
  borderTop: '1px solid var(--gd-card-border, #e8e8ed)',
};

/** An entity's own card inside a section — a plan, a promotion, a package. */
export const innerCardStyle: React.CSSProperties = {
  ...cardSurfaceStyle,
  padding: '10px 14px',
  marginBottom: 8,
};

/**
 * The box a section-level editor opens in, inside that section. It is the card
 * surface rather than a tint of its own: the expanded body it sits on is
 * already the recessed `listExpandedStyle`, so a second grey only made the
 * editor hard to find — and a tint that is not a Theme variable goes dark-on-
 * dark the moment a gym themes its app background.
 */
export const inlineEditorStyle: React.CSSProperties = {
  ...cardSurfaceStyle,
  padding: '12px 14px',
  marginTop: 8,
};

/** That editor's own title. */
export const inlineEditorTitleStyle: React.CSSProperties = {
  fontSize: 13,
  fontWeight: 600,
  marginBottom: 8,
};

/**
 * #4234 — the Theme's Secondary and Muted Text Colors (Global Style → Text), for
 * a text whose geometry is its own. The literal is the `var()` fallback for the
 * frames before `applyTokens()` has run, never a second source of truth.
 */
export const secondaryTextColor = 'var(--gd-text-secondary, #374151)';
export const mutedTextColor = 'var(--gd-text-muted, #6b7280)';

/**
 * #4262 — the remaining roles a modal's own content reads in: Typography's Body
 * Text Color for a value, the Card Border for a separator, the Status Error
 * colour for an error line. Each literal is the `var()` fallback, as above.
 */
export const bodyTextColor = 'var(--gd-color-body, #333)';
export const separatorColor = 'var(--gd-card-border, #f0f0f0)';
export const errorTextColor = 'var(--gd-status-error, #c0392b)';

/**
 * #4265 — the Card Background for a nested panel whose geometry is its own,
 * and the Input Focus Border Color for a card that marks itself as being edited
 * (the same fallback `FORM_CONTROL_THEME_CSS` paints a focused control with).
 */
export const cardBackgroundColor = 'var(--gd-card-bg, #ffffff)';
export const inputFocusBorderColor = 'var(--gd-input-focus-border, #6c63ff)';

/** Secondary text: an empty section's sentence, a value's unit, a footnote. */
export const cardMutedTextStyle: React.CSSProperties = {
  color: 'var(--gd-text-muted, #888)',
  fontSize: 13,
  margin: 0,
};

/** The sentence under a section header that explains what the section does. */
export const cardHintStyle: React.CSSProperties = {
  ...cardMutedTextStyle,
  margin: '0 0 12px',
};

/**
 * A `Label: Value` pair on one line — the shape an expanded card uses for an
 * entity's own read-only fields (`Start date`, `Membership fee`, `Billing
 * frequency`). The vertical `formFieldLabelStyle` + `formValueStyle` pair above
 * is the *form's* layout; this is the denser one a card reads in, and the
 * Membership Plan card has rendered it since #547.
 *
 * #924 stage 5: the Assigned Plan card had three copies of it, each with its own
 * label width and type size, so the same pair sat at 140px there and 200px on
 * the Plan card it is meant to mirror. The numbers here are the Plan card's.
 */
export const cardDetailRowStyle: React.CSSProperties = {
  display: 'flex',
  gap: 12,
  padding: '4px 0',
  fontSize: 13.5,
};

/** That pair's label: fixed width, so every value on a card lines up. */
export const cardDetailLabelStyle: React.CSSProperties = {
  width: 200,
  flexShrink: 0,
  // #4261 — the Theme's muted text colour, the label role of a read-only row.
  color: 'var(--gd-text-muted, #888)',
};

/** And its value. */
export const cardDetailValueStyle: React.CSSProperties = {
  // #4261 — a value is body text: Typography's Body Text Color, as `formValueStyle`.
  color: 'var(--gd-color-body, #222)',
  flex: 1,
};

/** The label above a field, in a form and beside a read-only value alike. */
export const formFieldLabelStyle: React.CSSProperties = {
  display: 'block',
  fontSize: 12.5,
  fontWeight: 600,
  // #4261 — the Theme's secondary text colour rather than a fixed grey.
  color: 'var(--gd-text-secondary, #555)',
  marginBottom: 4,
};

/**
 * #4231 — the Theme's Inputs section as an inline style: the colours, border and
 * radius every text control and dropdown wears, and nothing about its size.
 *
 * A control whose geometry is its own (a compact table select, a dialog's
 * larger field) spreads this and keeps its own padding and font size, so it
 * follows Input Background / Text / Border / Border Width / Border Radius
 * instead of spelling `#fff` and `#ccc`. Focus and disabled are states, which an
 * inline style cannot express: `FORM_CONTROL_THEME_CSS` below paints them.
 */
export const inputControlColors: React.CSSProperties = {
  borderRadius: 'var(--gd-input-radius, 6px)',
  border: 'var(--gd-input-border-width, 1px) solid var(--gd-input-border, #d1d5db)',
  background: 'var(--gd-input-bg, #ffffff)',
  color: 'var(--gd-input-text, #111827)',
};

/**
 * The one control box: `<input>`, `<select>` and `<textarea>` all wear it, so a
 * form's controls line up with each other and with every other screen's.
 */
export const formControlStyle: React.CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '8px 10px',
  ...inputControlColors,
  fontSize: 14,
};

/**
 * #4697 — a date input as wide as a date: the browser's own width for the
 * formatted date and its calendar icon, never the form's full width. A block, so
 * it keeps its own line under its label.
 */
export const compactDateControlStyle: React.CSSProperties = {
  ...formControlStyle,
  display: 'block',
  width: 'fit-content',
  maxWidth: '100%',
};

/**
 * #4697 — a `<select>` sized to its longest option plus 10%. The browser already
 * measures a `<select>` by its widest option, so the wrapper shrinks to that
 * width and the control takes 110% of it; no label is measured in script. The
 * wrapper's cap is what keeps those 110% inside a narrow container.
 */
export const contentSizedSelectWrapperStyle: React.CSSProperties = {
  width: 'fit-content',
  maxWidth: 'calc(100% / 1.1)',
};
export const contentSizedSelectStyle: React.CSSProperties = {
  ...formControlStyle,
  display: 'block',
  width: '110%',
};

/**
 * #4028 — the Theme's Inputs section for every `<input>`, `<select>` and
 * `<textarea>` in the app, mounted once by `AppShell` (`FormControlThemeStyles`).
 *
 * Element selectors on purpose: they give a control the Theme's text colour and
 * background where its own inline style says nothing (a bare `<select>` used to
 * keep the browser's white box and black text), while a control that spreads
 * `formControlStyle` already carries the same values. The options list follows
 * the input background and text, a focused control shows the Input Focus Border
 * Color as its ring and a disabled one the Input Disabled Background — those two
 * are `!important` because they are states, which an inline background cannot
 * express. A disabled control keeps the Input Text colour at full opacity
 * (#4377): the browser's own disabled dimming made a locked value — a Product's
 * Sharing type fixed to Family — unreadable under a dark theme. Checkboxes, radios, colour pickers, ranges and file inputs are
 * excluded: they are not text controls.
 */
const TEXT_CONTROL_SELECTOR = [
  'input:not([type="checkbox"]):not([type="radio"]):not([type="color"]):not([type="range"]):not([type="file"])',
  'select',
  'textarea',
];
/**
 * #4555 — the calendar and clock icons of a native date/time input, painted in
 * the input's own text colour. Chromium draws `::-webkit-calendar-picker-indicator`
 * as a fixed dark glyph, which all but vanished on a dark Input Background; here
 * the glyph is a mask over `background-color: currentColor`, so it is exactly
 * the colour of the value beside it (Input Text) and is as readable as that
 * value under every Theme. Only the drawing changes: the indicator is still the
 * browser's own, so clicking it opens the native picker as before. Firefox draws
 * its icon in the text colour already and ignores these selectors. The rules
 * name the five date/time types rather than every `input`, because a text input
 * with a `list` wears the same pseudo-element as its dropdown arrow.
 */
const DATE_PICKER_CALENDAR_ICON = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Crect x='3' y='4' width='18' height='18' rx='2'/%3E%3Cpath d='M16 2v4M8 2v4M3 10h18'/%3E%3C/svg%3E\")";
const DATE_PICKER_CLOCK_ICON = "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='12' cy='12' r='9'/%3E%3Cpath d='M12 7v5l3 2'/%3E%3C/svg%3E\")";
export const DATE_INPUT_ICON_CSS = `
input[type="date"]::-webkit-calendar-picker-indicator,
input[type="datetime-local"]::-webkit-calendar-picker-indicator,
input[type="month"]::-webkit-calendar-picker-indicator,
input[type="week"]::-webkit-calendar-picker-indicator,
input[type="time"]::-webkit-calendar-picker-indicator {
  background-image: none;
  background-color: currentColor;
  -webkit-mask: var(--gd-picker-icon) center / contain no-repeat;
  mask: var(--gd-picker-icon) center / contain no-repeat;
  opacity: 1;
  cursor: pointer;
}
input[type="date"]::-webkit-calendar-picker-indicator,
input[type="datetime-local"]::-webkit-calendar-picker-indicator,
input[type="month"]::-webkit-calendar-picker-indicator,
input[type="week"]::-webkit-calendar-picker-indicator {
  --gd-picker-icon: ${DATE_PICKER_CALENDAR_ICON};
}
input[type="time"]::-webkit-calendar-picker-indicator {
  --gd-picker-icon: ${DATE_PICKER_CLOCK_ICON};
}
input:disabled::-webkit-calendar-picker-indicator {
  cursor: not-allowed;
}
`;

export const FORM_CONTROL_THEME_CSS = `${DATE_INPUT_ICON_CSS}${NUMBER_INPUT_SPINNER_CSS}
${TEXT_CONTROL_SELECTOR.join(',\n')} {
  color: var(--gd-input-text, #111827);
  background-color: var(--gd-input-bg, #ffffff);
}
select option, select optgroup {
  color: var(--gd-input-text, #111827);
  background-color: var(--gd-input-bg, #ffffff);
}
${TEXT_CONTROL_SELECTOR.map((s) => `${s}:focus-visible`).join(',\n')} {
  outline: var(--gd-focus-ring-width, 2px) solid var(--gd-input-focus-border, #6c63ff);
  outline-offset: 0;
}
${TEXT_CONTROL_SELECTOR.map((s) => `${s}:disabled`).join(',\n')} {
  background-color: var(--gd-input-disabled-bg, #ffffff) !important;
  color: var(--gd-input-text, #111827);
  opacity: 1;
  cursor: not-allowed;
}
`;

/**
 * #4821 — a clickable option card inside a dialog (`ChoiceCard`). It is the card
 * surface with body text on it, because the Theme's Secondary Text its
 * description wears is chosen for that surface and not for an input's.
 */
export const choiceCardStyle: React.CSSProperties = {
  ...cardSurfaceStyle,
  color: bodyTextColor,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: 4,
  padding: '14px 16px',
  cursor: 'pointer',
  textAlign: 'left',
  font: 'inherit',
};

/**
 * Its states, in the Theme's Link colour as Home's clickable cards: the Input
 * Focus Border is an advanced setting the Base Themes leave at its default.
 * `!important` because the border it changes is an inline style.
 */
export const CHOICE_CARD_CSS = `
.gd-choice-card:hover, .gd-choice-card:focus-visible {
  border-color: var(--gd-link, #2563eb) !important;
}
.gd-choice-card:focus-visible {
  outline: var(--gd-focus-ring-width, 2px) solid var(--gd-link, #2563eb);
  outline-offset: 0;
}
`;

/**
 * #4917 — the states of a table's Previous / Next (`PageButton`), in the same
 * Link colour. The Secondary Button's background is one colour in every state
 * (#4054), so only the border and the ring change; a disabled button has none.
 */
export const PAGE_BUTTON_CSS = `
.gd-page-btn:hover:not(:disabled), .gd-page-btn:focus-visible {
  border-color: var(--gd-link, #2563eb) !important;
}
.gd-page-btn:focus-visible {
  outline: var(--gd-focus-ring-width, 2px) solid var(--gd-link, #2563eb);
  outline-offset: 0;
}
.gd-page-btn:active:not(:disabled) {
  border-color: var(--gd-link, #2563eb) !important;
  box-shadow: inset 0 0 0 1px var(--gd-link, #2563eb);
}
`;

/**
 * A read-only value in the box its input occupies.
 *
 * The transparent border and the matching horizontal padding are the point:
 * before #929 a value sat at `padding: '8px 0'` under a label whose input is
 * inset by 10px, so every value jumped sideways the moment `⋮ → Edit` opened.
 * It keeps line breaks and wraps, because free text (Notes) must not stretch
 * the card sideways.
 */
export const formValueStyle: React.CSSProperties = {
  margin: 0,
  padding: '8px 10px',
  border: '1px solid transparent',
  fontSize: 14,
  lineHeight: 1.4,
  // #4028 — a read-only value is body text, so it wears Typography's body font
  // and colour rather than a hardcoded grey.
  fontFamily: 'var(--gd-font-body, inherit)',
  color: 'var(--gd-color-body, #222)',
  minHeight: 20,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
};

/**
 * #4028 — the text roles of an item's expanded details, from Typography and
 * nowhere else (no per-field colour setting): an item's **Name** is the h3
 * level, its **Short Description** and **Description** are body text. Spread
 * over a value's own box (`formValueStyle`, a detail row's value); they set
 * font family and colour only, never size or weight.
 */
export const itemNameTextStyle: React.CSSProperties = {
  fontFamily: 'var(--gd-font-h3, inherit)',
  color: 'var(--gd-color-h3, #374151)',
};
export const itemDescriptionTextStyle: React.CSSProperties = {
  fontFamily: 'var(--gd-font-body, inherit)',
  color: 'var(--gd-color-body, #374151)',
};

/**
 * #4454 — a checkbox or radio ticked in the Theme's primary action colour
 * rather than the browser's own blue. Spread onto the `<input>` itself.
 */
export const themedCheckboxStyle: React.CSSProperties = {
  accentColor: 'var(--gd-primary-btn, #6c63ff)',
};

/** A checkbox or radio and its label, on one line. */
export const formCheckboxLabelStyle: React.CSSProperties = {
  display: 'flex',
  gap: 8,
  alignItems: 'center',
  fontSize: 14,
  cursor: 'pointer',
};

/**
 * The sentence under an input explaining how to fill it in. #4269 — the Theme's
 * muted text colour (Global Style → Text), the same fallback grey.
 */
export const formHelpTextStyle: React.CSSProperties = {
  margin: '4px 0 0',
  fontSize: 12,
  color: 'var(--gd-text-muted, #888)',
};

/**
 * The app's one red: a failed save's line, a validation message, a destructive
 * `⋮` item (`ContextMenu`'s `danger`) and, since #1070, an explicitly overridden
 * permission on the Feature Flags page. It is exported so a surface that needs
 * that red spreads this value rather than spelling the hex again.
 */
export const alertTextColor = '#c0392b';

/** A validation message under the field it belongs to. */
export const formFieldErrorStyle: React.CSSProperties = {
  margin: '4px 0 0',
  fontSize: 12,
  color: alertTextColor,
};

/** A form-level error: the one line a failed save reports itself on. */
export const formErrorStyle: React.CSSProperties = {
  margin: '10px 0 0',
  fontSize: 13,
  color: alertTextColor,
};

/**
 * The row a form's Cancel/Save pair sits on, separated from the fields above.
 *
 * #1028: **left-aligned**, like every other action group of a form in this app.
 * It sat at `justifyContent: 'flex-end'` until then, so the two buttons that
 * commit a card-level form ended up at the far right of the card while the
 * fields they commit, and the pair of every section-level editor beside them
 * (`inlineActionsRowStyle`), start at the content margin. Which row a pair sits
 * on is still this module's decision and not the form's — what changed is that
 * all three rows below answer the alignment question the same way, by declaring
 * no `justifyContent` at all, so flex's own default is the rule and a form
 * cannot pick a side by spelling one of its own.
 */
export const formActionsRowStyle: React.CSSProperties = {
  display: 'flex',
  gap: 10,
  marginTop: 16,
  paddingTop: 14,
  borderTop: '1px solid var(--gd-card-border, #ececf0)',
};

/** The same pair inside a section-level or inline editor: no rule above it. */
export const inlineActionsRowStyle: React.CSSProperties = {
  display: 'flex',
  gap: 8,
  marginTop: 10,
};

/**
 * And the same pair in a dialog — the footer of the Modal CRUD form shape
 * (`CrudModal`) and of the hand-rolled `New <entity>` dialogs beside it.
 *
 * #1028: a third row rather than a `formActionsRowStyle` with its hairline
 * removed, because a dialog's footer carries the modal's own spacing (a wider
 * gap, more room above it) and no separator — the modal's edge already is one.
 * Left-aligned for the reason above: it is a form's action group.
 */
export const modalActionsRowStyle: React.CSSProperties = {
  display: 'flex',
  gap: 10,
  marginTop: 24,
  alignItems: 'center',
};

/**
 * A secondary action — Cancel, and anything that is not the form's one primary
 * action. `primaryBtnStyle()` / `primaryBtnSmall()` (`ui.tsx`, #912) are the
 * other half of the pair; these two only carry the neutral colours, at the same
 * geometry, so the two buttons of a pair are the same height.
 *
 * #4237: the colours are the Theme's Secondary Button (background, text and
 * Border Color — `secondaryActionColors`), so those settings reach every
 * Cancel. Unset, the border is the Input Border it always drew. #4235: every
 * neutral button spreads one of these two rather than a `btnStyle()` /
 * `btnSmall()` given a grey of its own (`secondary-button-theme.test.ts`).
 */
export const secondaryBtnStyle: React.CSSProperties = {
  ...secondaryActionColors,
  borderRadius: 6,
  padding: '9px 18px',
  cursor: 'pointer',
  fontSize: 15,
  fontWeight: 500,
};

/** The same, sized for inside a card or a section. */
export const secondaryBtnSmall: React.CSSProperties = {
  ...secondaryActionColors,
  borderRadius: 6,
  padding: '6px 12px',
  cursor: 'pointer',
  fontSize: 13,
};

/**
 * The `✕` that removes the row it sits at the end of — a configured benefit
 * line, a selected member, a schedule rule.
 *
 * #1029: declared here rather than respelled per row, so every list that
 * removes a line removes it the same way. It is deliberately not a `Delete`
 * button: it is one glyph at the far right of a row, and the row's own label is
 * what says *what* is being removed, so a caller gives it an `aria-label`.
 */
export const rowRemoveBtnStyle: React.CSSProperties = {
  background: 'none',
  border: 'none',
  cursor: 'pointer',
  color: '#c0392b',
  fontSize: 14,
  padding: 0,
};

/**
 * A tertiary action — the dashed auxiliary affordance (`+ Add …`, `+ Block`),
 * lighter than a Secondary Button. #4476: its colours are the Theme's Tertiary
 * Button (background, text and Border Color — `tertiaryActionColors`) and its
 * border is always dashed. The regular size matches `secondaryBtnStyle`, the
 * small one `secondaryBtnSmall`.
 */
export const tertiaryBtnStyle: React.CSSProperties = {
  ...tertiaryActionColors,
  borderRadius: 6,
  padding: '9px 18px',
  cursor: 'pointer',
  fontSize: 15,
  fontWeight: 500,
};

/** The same, sized for inside a card or a section. */
export const tertiaryBtnSmall: React.CSSProperties = {
  ...tertiaryActionColors,
  borderRadius: 6,
  padding: '6px 12px',
  cursor: 'pointer',
  fontSize: 13,
};

/**
 * An `+ Add …` affordance that opens a section-level editor below itself: the
 * small Tertiary Button with its own 2px offset from what is above it.
 *
 * #971 put its hairline on the Theme's input border; #4476 moved its colours to
 * the Theme's Tertiary Button, whose border follows that same Input Border
 * until set, so nothing looks different until a gym changes it.
 */
export const dashedAddBtnStyle: React.CSSProperties = {
  ...tertiaryBtnSmall,
  marginTop: 2,
};

/** A text link inside a card — Retry, and nothing a button should be. */
export const cardTextLinkStyle: React.CSSProperties = {
  background: 'none',
  border: 'none',
  color: 'var(--gd-link, #6c63ff)',
  cursor: 'pointer',
  fontSize: 13,
  padding: 0,
  textDecoration: 'underline',
};

/**
 * The affordance that expands a card in place — a borderless button carrying a
 * `▸`/`▾` caret and its own label, inheriting the surrounding type and colour so
 * expanding never reads as a second action beside the card's own.
 *
 * #958: two cards wear it now — an applied Promotion inside the Assigned Plan
 * card, and an Assigned Membership Plan inside the Member card — so it is
 * declared here rather than twice in two pages (#929). It is deliberately not
 * `cardTextLinkStyle`: a link navigates, and this reveals what is already on the
 * card.
 */
export const cardExpandToggleStyle: React.CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 6, background: 'none',
  border: 'none', padding: 0, textAlign: 'left', color: 'inherit',
  cursor: 'pointer', font: 'inherit',
};

/** The caret inside {@link cardExpandToggleStyle}. */
export const cardExpandCaretStyle: React.CSSProperties = {
  color: 'var(--gd-text-muted, #888)', fontSize: 11,
};

/**
 * #4432 — a 1:1 frame for an uploaded image. The checkerboard is what makes a transparent
 * background legible as transparency rather than as the card colour; it is
 * drawn in the Theme's card border over the card background, and `objectFit:
 * contain` keeps the square undistorted whatever the frame's size.
 */
export const imageTransparencyFrameStyle: React.CSSProperties = {
  width: 160,
  height: 160,
  flexShrink: 0,
  borderRadius: 8,
  border: '1px solid var(--gd-card-border, #e5e7eb)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  overflow: 'hidden',
  backgroundColor: 'var(--gd-card-bg, #ffffff)',
  backgroundImage:
    'linear-gradient(45deg, var(--gd-card-border, #eee) 25%, transparent 25%), linear-gradient(-45deg, var(--gd-card-border, #eee) 25%, transparent 25%),'
    + ' linear-gradient(45deg, transparent 75%, var(--gd-card-border, #eee) 75%), linear-gradient(-45deg, transparent 75%, var(--gd-card-border, #eee) 75%)',
  backgroundSize: '16px 16px',
  backgroundPosition: '0 0, 0 8px, 8px -8px, -8px 0px',
};
