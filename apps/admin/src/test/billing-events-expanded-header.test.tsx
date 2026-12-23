// #4711 — the Billing Events header is the same whether rows are expanded or
// not. The table is auto-layout, so the expanded cell's content must stay out
// of its column sizing or the header's columns move when a row opens.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));
vi.mock('@/lib/apiClient', () => ({ useApiClient: () => ({ apiFetch: async () => ({}) }), apiErrorMessage: String }));
vi.mock('@/lib/useGymFormatSettings', () => ({ useGymFormatSettings: () => GYM }));

import { BillingEventsTable } from '@/app/[locale]/payments/billing-events/BillingEventShared';

const GYM = { date_format: 'DD/MM/YYYY', time_format: '24h', timezone: 'Europe/Madrid', currency: 'EUR', locale: 'en' } as any;

function renderTable(expanded: number[]): string {
  const rows = [1, 2, 3].map((id) => ({
    id, type: 'real', member_name: `Member ${id}`, name: 'Gold', event_type: 'charge', status: 'failed',
    billing_date: '2026-12-01', created_at: '2026-12-01T10:00:00Z', amount: '49.90', currency: 'EUR',
  })) as any[];
  return renderToStaticMarkup(createElement(BillingEventsTable<any>, {
    rows, gym: GYM, t: ((key: string) => key) as any, expanded: new Set(expanded), onToggle: () => {},
    menuItems: () => [], onChanged: () => {}, canWrite: true, emptyLabel: '',
    sort: { key: 'id', direction: 'desc' } as any, onSort: () => {},
  }));
}

const header = (html: string) => html.slice(html.indexOf('<table'), html.indexOf('</thead>'));
const expandedCells = (html: string) => html.match(/<td colSpan="15"[^>]*><div style="[^"]*"/gi) ?? [];

describe('#4711: the Billing Events header does not change when rows expand', () => {
  it('draws the same table and header collapsed, with one row open and with several', () => {
    const collapsed = renderTable([]);
    expect(header(collapsed)).toContain('billing_events_page.col_member');
    expect(expandedCells(collapsed)).toHaveLength(0);
    expect(header(renderTable([1]))).toBe(header(collapsed));
    expect(header(renderTable([1, 3]))).toBe(header(collapsed));
  });

  it('keeps every expanded cell’s content out of the column sizing, filling and scrolling in its cell', () => {
    const cells = expandedCells(renderTable([1, 3]));
    expect(cells).toHaveLength(2);
    for (const cell of cells) {
      const style = cell.slice(cell.indexOf('<div'));
      expect(style).toMatch(/[";]width:0[;"]/);
      expect(style).toContain('min-width:100%');
      expect(style).toContain('overflow-x:auto');
    }
  });
});
