// #4668 — Billing Events → Export to Excel: the request carries the page's filters and sort
// (never a page), and the sheet holds the table's columns with real dates and amounts, the
// payer kept apart from the Member. The rows themselves are the API's (integration-tested in
// `api/src/test/billing-events-export.test.ts`).
import { describe, it, expect } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import en from '../../locales/base/en.json';
import es from '../../locales/base/es.json';
import ca from '../../locales/base/ca.json';
import {
  BILLING_EVENT_EXPORT_COLUMNS, amountCell, billingEventExportCells, billingEventExportFileName,
  billingEventExportPath, billingEventExportSheet, type BillingEventExportRow,
} from '@/app/[locale]/payments/billing-events/billingEventExport';
import { EMPTY_BILLING_EVENT_FILTERS } from '@/app/[locale]/payments/billing-events/billingEventFilters';
import { DEFAULT_BILLING_EVENT_SORT } from '@/app/[locale]/payments/billing-events/billingEventSort';
import {
  DEFAULT_GYM_FORMAT, gymSpreadsheetDateFormat, gymSpreadsheetDateOnly, gymSpreadsheetDateTime,
  gymSpreadsheetDateTimeFormat,
} from '@/lib/gymFormat';
import { buildXlsxWorkbook } from '@/lib/xlsxWorkbook';

const page = en.billing_events_page as Record<string, string>;
const t = (k: string) => {
  const [ns, key] = k.split('.');
  return ns === 'billing_events_page' && page[key] !== undefined ? page[key] : `!${k}`;
};

function row(over: Partial<BillingEventExportRow> = {}): BillingEventExportRow {
  return {
    id: 42, member_name: 'Kid Export', payer_name: 'Ana Export', name: 'Kids Plan · March',
    payment_method_name: 'Card', attempt_count: 2, billing_date: '2026-03-10',
    last_transaction_at: '2026-03-10T08:15:00.000Z', created_at: '2026-03-01T23:30:00.000Z',
    amount: '45.50', actual_amount: '0.00', event_type: 'payment_recorded', status: 'failed',
    normalized_payment_status: 'failed', actor: 'Alice', actor_is_job: false,
    ...over,
  };
}

describe('billingEventExportPath (#4668)', () => {
  it('with no filter asks for every event, unpaged', () => {
    expect(billingEventExportPath(EMPTY_BILLING_EVENT_FILTERS, DEFAULT_BILLING_EVENT_SORT))
      .toBe('/payments/billing-events/export');
  });

  it('carries every active filter and the sort, and never a limit or offset', () => {
    const path = billingEventExportPath({
      ...EMPTY_BILLING_EVENT_FILTERS,
      memberId: 7, memberName: 'Ana', product: 'locker', processedBy: 'Alice', paymentMethod: 'card',
      from: '2026-03-01', to: '2026-03-31', amountMin: '10,5', amountMax: '100', status: ['failed', 'pending'],
      userMembershipId: 9,
    }, { key: 'amount', direction: 'asc' })!;
    const q = new URL(path, 'http://x').searchParams;
    expect(new URL(path, 'http://x').pathname).toBe('/payments/billing-events/export');
    expect(Object.fromEntries([...q.keys()].map((k) => [k, q.getAll(k).join('|')]))).toEqual({
      member_id: '7', user_membership_id: '9', product: 'locker', processed_by: 'Alice', payment_method: 'card',
      from: '2026-03-01', to: '2026-03-31', amount_min: '10.5', amount_max: '100', status: 'failed|pending',
      sort: 'amount', order: 'asc',
    });
    expect(q.has('limit')).toBe(false);
    expect(q.has('offset')).toBe(false);
  });

  it('is null for an ID no event can have, so the page reports an empty export without asking', () => {
    expect(billingEventExportPath({ ...EMPTY_BILLING_EVENT_FILTERS, id: 'abc' }, DEFAULT_BILLING_EVENT_SORT)).toBeNull();
    expect(billingEventExportPath({ ...EMPTY_BILLING_EVENT_FILTERS, id: '#12' }, DEFAULT_BILLING_EVENT_SORT))
      .toBe('/payments/billing-events/export?id=12');
  });
});

describe('billingEventExportSheet (#4668)', () => {
  it('has a translated header per column, Payer Member beside Member', () => {
    const sheet = billingEventExportSheet([], { t, fmt: DEFAULT_GYM_FORMAT });
    expect(sheet.header).toEqual([
      'ID', 'Member', 'Payer Member', 'Name', 'Payment method', 'Attempts', 'Due Date',
      'Last Payment Transaction', 'Created', 'Amount', 'Actual Amount', 'Status', 'Normalized payment status', 'Payer',
    ]);
    expect(sheet.rows).toEqual([]);
    expect(sheet.formats).toEqual(['int', null, null, null, null, 'int', 'date', 'datetime', 'datetime', 'eur', 'eur', null, null, null]);
  });

  it('every header key exists in en, es and ca', () => {
    for (const locale of [en, es, ca]) {
      const strings = locale.billing_events_page as Record<string, string>;
      for (const c of BILLING_EVENT_EXPORT_COLUMNS) {
        expect(strings[c.labelKey.split('.')[1]], c.labelKey).toBeTruthy();
      }
      for (const k of ['export_button', 'export_busy', 'export_empty', 'export_failed']) expect(strings[k], k).toBeTruthy();
    }
  });

  it('writes numbers, dates and amounts as values, and keeps the Member and the payer apart', () => {
    const cells = billingEventExportCells(row(), { t, fmt: DEFAULT_GYM_FORMAT });
    expect(cells).toEqual([
      42, 'Kid Export', 'Ana Export', 'Kids Plan · March', 'Card', 2,
      gymSpreadsheetDateOnly('2026-03-10'),
      gymSpreadsheetDateTime('2026-03-10T08:15:00.000Z', DEFAULT_GYM_FORMAT),
      gymSpreadsheetDateTime('2026-03-01T23:30:00.000Z', DEFAULT_GYM_FORMAT),
      45.5, 0, 'Failed', 'Failed', 'Alice',
    ]);
  });

  it('leaves what it cannot word blank instead of guessing', () => {
    const cells = billingEventExportCells(row({
      payer_name: null, name: null, plan_name: null, payment_method_name: null, attempt_count: null,
      last_transaction_at: null, amount: null, actual_amount: null, status: null,
      normalized_payment_status: 'something_new', actor: null,
    }), { t, fmt: DEFAULT_GYM_FORMAT });
    expect(cells).toEqual([42, 'Kid Export', '', '', '', 0, gymSpreadsheetDateOnly('2026-03-10'), null,
      gymSpreadsheetDateTime('2026-03-01T23:30:00.000Z', DEFAULT_GYM_FORMAT), null, null, '', '', '']);
  });

  it('words a job actor and a waived event as the table does', () => {
    const cells = billingEventExportCells(row({ actor: null, actor_is_job: true, event_type: 'waived_billing', status: 'paid' }), { t, fmt: DEFAULT_GYM_FORMAT });
    expect(cells[11]).toBe('Waived');
    expect(cells[13]).toBe('Job');
  });

  it('falls back to the plan name for an event written before names', () => {
    expect(billingEventExportCells(row({ name: null, plan_name: 'Gold' }), { t, fmt: DEFAULT_GYM_FORMAT })[3]).toBe('Gold');
  });
});

describe('spreadsheet dates through the gym formatter (#4668)', () => {
  it('a calendar day is never moved across a time zone', () => {
    // 2026-03-10 is day 46091 counted from 1899-12-30.
    expect(gymSpreadsheetDateOnly('2026-03-10')).toBe(46091);
    expect(gymSpreadsheetDateOnly('2026-03-10T23:00:00Z')).toBe(46091);
    expect(gymSpreadsheetDateOnly(null)).toBeNull();
    expect(gymSpreadsheetDateOnly('not a date')).toBeNull();
  });

  it('an instant is the gym-local wall clock', () => {
    // 23:30 UTC on 1 March is 00:30 on 2 March in Madrid (UTC+1).
    const madrid = gymSpreadsheetDateTime('2026-03-01T23:30:00Z', DEFAULT_GYM_FORMAT)!;
    expect(Math.floor(madrid)).toBe(gymSpreadsheetDateOnly('2026-03-02'));
    expect(Math.round((madrid % 1) * 24 * 60)).toBe(30);
    const utc = gymSpreadsheetDateTime('2026-03-01T23:30:00Z', { ...DEFAULT_GYM_FORMAT, time_zone: 'UTC' })!;
    expect(Math.floor(utc)).toBe(gymSpreadsheetDateOnly('2026-03-01'));
    expect(gymSpreadsheetDateTime(null)).toBeNull();
    expect(gymSpreadsheetDateTime('garbage')).toBeNull();
  });

  it("follows the gym's Date and Time Formats", () => {
    expect(gymSpreadsheetDateFormat(DEFAULT_GYM_FORMAT)).toBe('dd/mm/yyyy');
    expect(gymSpreadsheetDateFormat({ ...DEFAULT_GYM_FORMAT, date_format: 'MM/DD/YYYY' })).toBe('mm/dd/yyyy');
    expect(gymSpreadsheetDateFormat({ ...DEFAULT_GYM_FORMAT, date_format: 'YYYY-MM-DD' })).toBe('yyyy-mm-dd');
    expect(gymSpreadsheetDateTimeFormat(DEFAULT_GYM_FORMAT)).toBe('dd/mm/yyyy hh:mm');
    expect(gymSpreadsheetDateTimeFormat({ ...DEFAULT_GYM_FORMAT, time_format: '12h' })).toBe('dd/mm/yyyy hh:mm AM/PM');
  });
});

describe('the exported workbook (#4668)', () => {
  it('is a valid .xlsx whose dates and amounts are styled number cells', () => {
    const fmt = { ...DEFAULT_GYM_FORMAT, date_format: 'YYYY-MM-DD' };
    const bytes = buildXlsxWorkbook([billingEventExportSheet([row()], { t, fmt })], {
      dateFormat: gymSpreadsheetDateFormat(fmt), dateTimeFormat: gymSpreadsheetDateTimeFormat(fmt),
    });
    const files = unzipSync(bytes);
    expect(Object.keys(files)).toContain('xl/worksheets/sheet1.xml');
    const sheet = strFromU8(files['xl/worksheets/sheet1.xml']);
    const styles = strFromU8(files['xl/styles.xml']);
    expect(strFromU8(files['xl/workbook.xml'])).toContain('name="Billing Events"');
    expect(sheet).toContain('<c r="A2" s="3"><v>42</v></c>');
    expect(sheet).toContain('<c r="G2" s="4"><v>46091</v></c>');
    expect(sheet).toMatch(/<c r="H2" s="5"><v>46091\.\d+<\/v><\/c>/);
    expect(sheet).toContain('<c r="J2" s="2"><v>45.5</v></c>');
    expect(sheet).toContain('<c r="C2" t="inlineStr"><is><t xml:space="preserve">Ana Export</t></is></c>');
    expect(styles).toContain('<numFmt numFmtId="165" formatCode="yyyy-mm-dd"/>');
    expect(styles).toContain('<numFmt numFmtId="166" formatCode="yyyy-mm-dd hh:mm"/>');
    expect(styles).toContain('<cellXfs count="6">');
  });

  it('an amount that is not a number is a blank cell, not text', () => {
    expect(amountCell('12.30')).toBe(12.3);
    expect(amountCell('')).toBeNull();
    expect(amountCell('n/a')).toBeNull();
    expect(amountCell(null)).toBeNull();
  });

  it('is named after the day it was taken', () => {
    expect(billingEventExportFileName('2026-12-21')).toBe('billing-events-2026-12-21.xlsx');
  });
});
