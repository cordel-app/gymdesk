'use client';

import { CHOICE_CARD_CSS, FORM_CONTROL_THEME_CSS, PAGE_BUTTON_CSS } from './formChrome';
import { InlineStyle } from './InlineStyle';

/**
 * #4028 — the one place the Theme's Inputs section reaches every text control
 * of the document (inputs, selects and their options, textareas). `AppShell`
 * renders it once beside `ListResponsiveStyles`; the rules are declared in
 * `formChrome.ts` with the rest of a control's chrome. #4821 adds the hover and
 * focus of a dialog's option cards (`ChoiceCard`), #4917 those of a table's
 * Previous / Next (`PageButton`).
 */
export function FormControlThemeStyles() {
  return <InlineStyle css={FORM_CONTROL_THEME_CSS + CHOICE_CARD_CSS + PAGE_BUTTON_CSS} />;
}
