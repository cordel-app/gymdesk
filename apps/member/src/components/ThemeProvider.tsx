'use client';

import { useEffect } from 'react';
import { useApp } from '@/context/AppContext';
import { DEFAULT_TOKENS, applyTokens, ThemeTokens } from '@/lib/themeTokens';
import { applyMembersAppTokens } from '@/lib/membersAppTokens';
import { applyFavicon, faviconHref } from '@/lib/favicon';
import { CARD_TOUCH_CSS } from '@/lib/cardTouch';
import { BUTTON_STATES_CSS } from '@/lib/buttonStates';
import { DATE_INPUT_ICON_CSS } from '@/lib/dateInputIcons';
import { NUMBER_INPUT_SPINNER_CSS } from '@/lib/numberInputSpinner';
import { InlineStyle } from './InlineStyle';

/**
 * Writes theme CSS variables to <html> whenever the active gym's theme
 * changes. Same full `--gd-*` var set as apps/admin's ThemeProvider (#489
 * stage 4) — Member Web has no center-level theme override today, so this
 * only resolves gym theme vs. defaults, unlike Admin's center-then-gym chain.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const { theme, appBranding } = useApp();
  // #4636: before a gym is loaded (signed out), a gym's own app already wears
  // that gym's theme; a gym that is loaded always wins.
  const brandingTokens = appBranding?.theme.tokens ?? null;

  useEffect(() => {
    const tokens = (theme?.tokens ?? brandingTokens ?? DEFAULT_TOKENS) as ThemeTokens;
    applyTokens(tokens);
    // #833 — then the Members App's own settings, each resolved against its
    // Admin source unless this Theme overrides it. Written after the Theme's
    // own variables so a Members App setting sharing a variable with its
    // source (the page background, the calendar surfaces, the titles) wins.
    applyMembersAppTokens(tokens);
  }, [theme?.id, theme?.tokens, brandingTokens]);

  // #2094 — the tab icon follows the gym's logo.
  const faviconSrc = faviconHref(theme);
  useEffect(() => applyFavicon(faviconSrc), [faviconSrc]);

  return (
    <>
      <InlineStyle css={CARD_TOUCH_CSS} />
      <InlineStyle css={BUTTON_STATES_CSS} />
      <InlineStyle css={DATE_INPUT_ICON_CSS} />
      <InlineStyle css={NUMBER_INPUT_SPINNER_CSS} />
      {children}
    </>
  );
}
