import { describe, expect, it } from 'vitest';
import {
  cardMutedTextStyle,
  formFieldLabelStyle,
  formHelpTextStyle,
} from '@/components/formChrome';
import { join } from 'path';
import { readProductsPageSource } from './productsSource';

// #4269 — a Product's read-only view takes its labels and muted copy from the
// Theme's Global Style text tokens, through the shared form chrome.
describe('Products text colours follow Global Style (#4269)', () => {
  it('labels use the Theme secondary text colour and muted copy the muted one', () => {
    expect(formFieldLabelStyle.color).toBe('var(--gd-text-secondary, #555)');
    expect(cardMutedTextStyle.color).toBe('var(--gd-text-muted, #888)');
    expect(formHelpTextStyle.color).toBe('var(--gd-text-muted, #888)');
  });

  it('the Products page spells no fixed grey for its loading and empty lines', () => {
    const src = readProductsPageSource(
      join(__dirname, '..', 'app', '[locale]', 'financials', 'products', 'page.tsx'),
    );
    expect(src).not.toContain("color: '#888'");
  });
});
