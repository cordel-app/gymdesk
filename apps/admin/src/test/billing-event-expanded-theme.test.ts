import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  BILLING_EVENTS_ERROR_TEXT, BILLING_EVENTS_MUTED_TEXT, BILLING_EVENTS_TEXT,
  billingEventsDetailLabelStyle, billingEventsDetailValueStyle, billingEventsExpandedBodyStyle,
  billingEventsInnerCellStyle, billingEventsInnerHeaderCellStyle, billingEventsSectionToggleStyle,
} from '../app/[locale]/payments/billing-events/billingEventTableChrome';

// #4359 — the expanded Billing Event content (Details, Billing Event Lines,
// Receipts & Invoices, Payment Transactions), shared by Payments → Billing
// Events and the Member card's Payments tab, reads in the Theme's text roles.

const DIR = join(__dirname, '..', 'app', '[locale]', 'payments', 'billing-events');
const EXPANDED = readFileSync(join(DIR, 'BillingEventExpandedRow.tsx'), 'utf8');
const INVOICES = readFileSync(join(DIR, 'InvoicesSection.tsx'), 'utf8');

/** The source with the semantic status palettes removed (their colours are meaning, not chrome). */
function chromeOf(src: string): string {
  return src
    .replace(/export const STATUS_COLORS[\s\S]*?\n};/, '')
    .replace(/STATUS_COLORS\[status\] \?\? \{[^}]*\}/, '')
    // The Refund chip is a status chip, kept distinct on purpose.
    .replace(/background: '#ede9fe', color: '#5b21b6'/, '');
}

describe('#4359 expanded Billing Event theme roles', () => {
  it('names a primary, muted and error text role from the Theme', () => {
    expect(BILLING_EVENTS_TEXT).toContain('var(--gd-cell-text');
    expect(BILLING_EVENTS_TEXT).toContain('var(--gd-color-body');
    expect(BILLING_EVENTS_MUTED_TEXT).toContain('var(--gd-text-muted');
    expect(BILLING_EVENTS_ERROR_TEXT).toContain('var(--gd-status-error');
  });

  it('gives the section heading button an explicit readable colour', () => {
    // A <button> does not inherit `color`; without it the heading is the browser's black.
    expect(billingEventsSectionToggleStyle.color).toBe(BILLING_EVENTS_TEXT);
    expect(EXPANDED).toContain('style={billingEventsSectionToggleStyle}');
  });

  it('draws labels muted and values, headers and cells in the primary role', () => {
    expect(billingEventsExpandedBodyStyle.color).toBe(BILLING_EVENTS_TEXT);
    expect(billingEventsDetailLabelStyle.color).toBe(BILLING_EVENTS_MUTED_TEXT);
    expect(billingEventsDetailValueStyle.color).toBe(BILLING_EVENTS_TEXT);
    expect(billingEventsInnerHeaderCellStyle.color).toBe(BILLING_EVENTS_TEXT);
    expect(billingEventsInnerCellStyle.color).toBe(BILLING_EVENTS_TEXT);
    expect(EXPANDED).toContain('style={billingEventsExpandedBodyStyle}');
  });

  it('keeps no presentation colour literal in the expanded sections', () => {
    for (const src of [EXPANDED, INVOICES]) {
      expect(chromeOf(src)).not.toMatch(/['"]#[0-9a-fA-F]{3,6}['"]/);
      expect(src).not.toMatch(/1px solid #/);
    }
  });

  it('keeps the semantic status palette', () => {
    expect(EXPANDED).toContain("failed:    { bg: '#fee2e2', text: '#991b1b' }");
    expect(EXPANDED).toContain("background: '#ede9fe', color: '#5b21b6'");
  });
});
