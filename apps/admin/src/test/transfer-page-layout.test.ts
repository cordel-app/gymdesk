// #4064: Cordel → Export / Import shows its items directly in the page's main
// area — no Export-specific card or height-capped box around them — and keeps
// the Export / Import action in the toolbar, beside the Operation selector.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8');
const page = src('app/[locale]/cordel/transfer/page.tsx');
const selection = src('components/transfer/TransferItemSelection.tsx');

describe('Export / Import page layout (#4064)', () => {
  it('draws the item list without a bordered, height-capped box', () => {
    expect(selection).not.toMatch(/maxHeight/);
    expect(selection).not.toMatch(/overflowY:\s*'auto'/);
  });

  it('puts the selector and the items in no card of their own (only the progress card is one)', () => {
    expect(page.match(/\.\.\.cardSurfaceStyle/g) ?? []).toHaveLength(1);
    expect(page).toMatch(/aria-live="polite"/);
  });

  it('places the Export and Import actions inside the toolbar, after the Operation selector', () => {
    const bar = page.slice(page.indexOf('<FilterBar>'), page.indexOf('</FilterBar>'));
    const operation = bar.indexOf('id="transfer-operation"');
    expect(operation).toBeGreaterThan(-1);
    expect(bar.indexOf("t('export_selected'")).toBeGreaterThan(operation);
    expect(bar.indexOf("t('import_selected'")).toBeGreaterThan(operation);
    expect(page.slice(page.indexOf('</FilterBar>'))).not.toMatch(/export_selected|import_selected/);
  });
});
