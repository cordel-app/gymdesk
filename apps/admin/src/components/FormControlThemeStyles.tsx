'use client';

import { FORM_CONTROL_THEME_CSS } from './formChrome';
import { InlineStyle } from './InlineStyle';

/**
 * #4028 — the one place the Theme's Inputs section reaches every text control
 * of the document (inputs, selects and their options, textareas). `AppShell`
 * renders it once beside `ListResponsiveStyles`; the rules are declared in
 * `formChrome.ts` with the rest of a control's chrome.
 */
export function FormControlThemeStyles() {
  return <InlineStyle css={FORM_CONTROL_THEME_CSS} />;
}
