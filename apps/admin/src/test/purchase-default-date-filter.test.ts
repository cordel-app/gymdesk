import { describe, expect, it } from 'vitest';
import { EMPTY_BILLING_EVENT_FILTERS, hasActiveFilter } from '../app/[locale]/payments/billing-events/billingEventFilters';
import {
  appendPurchaseApiFilters, isDefaultPurchaseDateRange, lastMonthRange, purchaseFiltersFromUrl,
  purchaseFiltersToUrl, todayIsoDay,
} from '../app/[locale]/payments/purchases/purchaseFilters';

// #4648 — Purchases opens on the purchases created in the last month, by their
// creation date (the API's `from`/`to`, i.e. `purchases.created_at`); the filter
// can be changed or cleared, and a link that narrows the list some other way
// still shows every date.

const TODAY = '2026-12-18';
const open = (query: string, today = TODAY) => purchaseFiltersFromUrl(new URLSearchParams(query), today);
const apiQuery = (query: string) => {
  const p = new URLSearchParams();
  appendPurchaseApiFilters(p, open(query));
  return p;
};

describe('#4648 Purchases default date filter', () => {
  it('a plain open selects the last month, ending today, and sends it to the API as from/to', () => {
    expect(open('')).toMatchObject({ from: '2026-11-18', to: '2026-12-18' });
    const p = apiQuery('');
    expect(p.get('from')).toBe('2026-11-18');
    expect(p.get('to')).toBe('2026-12-18');
    // The sort is not a filter: a sorted plain open keeps the default too.
    expect(open('sort=total&dir=asc')).toMatchObject({ from: '2026-11-18', to: '2026-12-18' });
  });

  it('the last month is one calendar month back, clamped to that month', () => {
    expect(lastMonthRange('2026-01-15')).toEqual({ from: '2025-12-15', to: '2026-01-15' });
    expect(lastMonthRange('2026-03-31')).toEqual({ from: '2026-02-28', to: '2026-03-31' });
    expect(lastMonthRange('2028-03-30')).toEqual({ from: '2028-02-29', to: '2028-03-30' });
    expect(lastMonthRange('2026-05-31')).toEqual({ from: '2026-04-30', to: '2026-05-31' });
  });

  it('the default is an active filter, so Clear filters is offered', () => {
    expect(hasActiveFilter(open(''))).toBe(true);
  });

  it('the default keeps a clean URL, and a clean URL reopens the default', () => {
    expect(purchaseFiltersToUrl(open(''), TODAY).toString()).toBe('');
  });

  it('clearing the date filter shows every date and survives a reload', () => {
    const cleared = { ...open(''), from: '', to: '' };
    const url = purchaseFiltersToUrl(cleared, TODAY);
    expect(url.toString()).toBe('period=all');
    expect(open(url.toString())).toMatchObject({ from: '', to: '' });
    expect(apiQuery(url.toString()).has('from')).toBe(false);
    expect(apiQuery(url.toString()).has('to')).toBe(false);
    // Clear filters writes the empty state: every date too.
    expect(purchaseFiltersToUrl(EMPTY_BILLING_EVENT_FILTERS, TODAY).toString()).toBe('period=all');
  });

  it('a changed range is kept exactly, open-ended sides included', () => {
    for (const range of [{ from: '2026-01-01', to: '2026-06-30' }, { from: '2026-01-01', to: '' }, { from: '', to: '2026-06-30' }]) {
      const back = open(purchaseFiltersToUrl({ ...open(''), ...range }, TODAY).toString());
      expect(back).toMatchObject(range);
    }
  });

  it('every combination of other filters and ranges round-trips through the URL', () => {
    const others = [{}, { product: 'locker' }, { memberId: 7, memberName: 'Ana' }, { id: '12' }, { status: ['completed'] }];
    const ranges = [{ from: '', to: '' }, lastMonthRange(TODAY), { from: '2026-01-01', to: '2026-01-31' }];
    for (const o of others) {
      for (const r of ranges) {
        const f = { ...EMPTY_BILLING_EVENT_FILTERS, ...o, ...r };
        expect(open(purchaseFiltersToUrl(f, TODAY).toString())).toEqual(f);
      }
    }
  });

  it('a link to one purchase or Member, or one that names a status, shows every date', () => {
    expect(open('id=153')).toMatchObject({ from: '', to: '' });
    expect(open('memberId=7&memberName=Ana')).toMatchObject({ from: '', to: '' });
    expect(open('status=pending_payment')).toMatchObject({ from: '', to: '' });
  });

  it('the default is recognised only for the day it was computed on', () => {
    expect(isDefaultPurchaseDateRange(lastMonthRange(TODAY), TODAY)).toBe(true);
    expect(isDefaultPurchaseDateRange({ from: '2026-11-18', to: '' }, TODAY)).toBe(false);
    expect(isDefaultPurchaseDateRange(lastMonthRange('2026-12-17'), TODAY)).toBe(false);
  });

  it('today is the local calendar day', () => {
    expect(todayIsoDay(new Date(2026, 0, 5, 23, 30))).toBe('2026-01-05');
  });
});
