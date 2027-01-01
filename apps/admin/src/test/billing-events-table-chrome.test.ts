import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  LIST_DIVIDER_COLOR, listCellStyle, listExpandedStyle, listHeaderCellStyle, listSurfaceStyle,
} from '../components/listChrome';
import { sortableHeaderTextStyle } from '../components/SortableHeader';
import {
  BILLING_EVENTS_TABLE_COLUMNS, billingEventsCellStyle, billingEventsEmptyCellStyle, billingEventsExpandedCellStyle,
  billingEventsHeaderCellStyle, billingEventsHeaderRowStyle, billingEventsMutedCellStyle, billingEventsRowStyle,
  billingEventsTableStyle,
} from '../app/[locale]/payments/billing-events/billingEventTableChrome';

// #4259 — the Billing Events table wears the shared list chrome (the surface,
// header, cells, dividers and expanded surface `DataTable` gives Purchases) and
// the Theme's table text tokens, rather than literals of its own.

const DIR = join(__dirname, '..', 'app', '[locale]', 'payments', 'billing-events');
const SHARED = readFileSync(join(DIR, 'BillingEventShared.tsx'), 'utf8');
const EXPANDED = readFileSync(join(DIR, 'BillingEventExpandedRow.tsx'), 'utf8');

/** The body of `BillingEventsTable`, from its declaration to the next top-level declaration. */
function tableSource(): string {
  const start = SHARED.indexOf('export function BillingEventsTable');
  const end = SHARED.indexOf('\ninterface RetryResult', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return SHARED.slice(start, end);
}

describe('#4259 Billing Events table chrome', () => {
  it('builds the table, header and cells from the shared list chrome', () => {
    expect(billingEventsTableStyle).toMatchObject(listSurfaceStyle);
    expect(billingEventsHeaderRowStyle.borderBottom).toBe(`1px solid ${LIST_DIVIDER_COLOR}`);
    expect(billingEventsHeaderCellStyle).toMatchObject({ padding: listHeaderCellStyle.padding, ...sortableHeaderTextStyle });
    expect(billingEventsCellStyle.padding).toBe(listCellStyle.padding);
    expect(billingEventsEmptyCellStyle.color).toContain('var(--gd-text-muted');
  });

  it('takes its text colours from the Theme’s Tables section', () => {
    expect(billingEventsCellStyle.color).toBe('var(--gd-cell-text, inherit)');
    expect(billingEventsMutedCellStyle.color).toContain('var(--gd-cell-muted-text');
  });

  it('draws rows with the list divider and the expansion on the recessed surface', () => {
    const plain = billingEventsRowStyle({ expandable: true, highlighted: false });
    expect(plain.borderTop).toBe(`1px solid ${LIST_DIVIDER_COLOR}`);
    expect(plain.background).toBeUndefined();
    expect(plain.cursor).toBe('pointer');
    expect(billingEventsExpandedCellStyle.background).toBe(listExpandedStyle.background);
    // #3569: a linked event is still outlined.
    expect(billingEventsRowStyle({ expandable: true, highlighted: true }).outline).toContain('var(--brand');
  });

  // #4910: an expanded row used to take the recessed surface and lose its own.
  it('styles a row the same whether it is expanded or collapsed', () => {
    const src = tableSource();
    const style = src.match(/style=\{billingEventsRowStyle\(\{([\s\S]*?)\}\)\}/);
    expect(style).not.toBeNull();
    expect(style![1]).not.toMatch(/expanded/i);
  });

  it('keeps no colour or inset literal of its own in the table', () => {
    const src = tableSource();
    expect(src).not.toMatch(/['"]#[0-9a-fA-F]{3,6}['"]/);
    expect(src).not.toMatch(/padding: '8px 12px'/);
  });

  it('spans the whole table with the expanded row and its loading line', () => {
    expect(BILLING_EVENTS_TABLE_COLUMNS).toBe(15);
    expect(EXPANDED).not.toMatch(/colSpan=\{13\}/);
    // #4711: the loading line and the content share the one expanded cell.
    expect(EXPANDED.match(/colSpan=\{BILLING_EVENTS_TABLE_COLUMNS\}/g)).toHaveLength(1);
  });

  it('keeps the sortable headers, the expansion and the ⋮ menu', () => {
    const src = tableSource();
    expect(src).toContain('SortableHeaderLabel');
    expect(src).toContain('aria-expanded={isExpandable ? isExpanded : undefined}');
    expect(src).toContain('<ContextMenu');
    expect(src).toContain('billing-event-${row.id}');
    expect((src.match(/\{header\('/g) ?? []).length).toBe(13);
  });
});
