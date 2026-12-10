import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nextSort, sortIndicator } from '../lib/listSort';
import {
  DEFAULT_PURCHASE_SORT, appendPurchaseApiSort, appendPurchaseSortToUrl, purchaseSortFromUrl,
} from '../app/[locale]/payments/purchases/purchaseSort';

// #4260 — Payments & Billing → Purchases sorts through the shared header sort (#3697).

const url = (q: string) => new URLSearchParams(q);

describe('#4260 Purchases sort', () => {
  it('starts newest first and reads a sort from the URL, falling back on anything unknown', () => {
    expect(DEFAULT_PURCHASE_SORT).toEqual({ key: 'created_at', direction: 'desc' });
    expect(purchaseSortFromUrl(url(''))).toEqual(DEFAULT_PURCHASE_SORT);
    expect(purchaseSortFromUrl(url('sort=total_amount&order=desc'))).toEqual({ key: 'total_amount', direction: 'desc' });
    expect(purchaseSortFromUrl(url('sort=owner'))).toEqual({ key: 'owner', direction: 'asc' });
    expect(purchaseSortFromUrl(url('sort=actions&order=asc'))).toEqual(DEFAULT_PURCHASE_SORT);
  });

  it('reverses the same header and starts another one ascending, with its indicator', () => {
    const byTotal = nextSort(DEFAULT_PURCHASE_SORT, 'total_amount');
    expect(byTotal).toEqual({ key: 'total_amount', direction: 'asc' });
    expect(sortIndicator(byTotal, 'total_amount')).toBe('▲');
    expect(sortIndicator(byTotal, 'created_at')).toBeNull();
    const reversed = nextSort(byTotal, 'total_amount');
    expect(sortIndicator(reversed, 'total_amount')).toBe('▼');
  });

  it('keeps the URL clean for the starting sort and always tells the API', () => {
    const p = new URLSearchParams();
    appendPurchaseSortToUrl(p, DEFAULT_PURCHASE_SORT);
    expect(p.toString()).toBe('');
    appendPurchaseSortToUrl(p, { key: 'status', direction: 'asc' });
    expect(p.toString()).toBe('sort=status&order=asc');
    const api = new URLSearchParams();
    appendPurchaseApiSort(api, DEFAULT_PURCHASE_SORT);
    expect(api.toString()).toBe('sort=created_at&order=desc');
  });
});

// #4260 follow-up: the Member card's Purchases tab draws the same table and was left unsorted.
describe('#4260 both Purchases screens sort', () => {
  const src = (rel: string) => readFileSync(join(__dirname, '..', 'app', '[locale]', rel), 'utf8');
  it.each(['members/MemberPurchases.tsx', 'payments/purchases/page.tsx'])('%s hands the table a sort and sends it to the API', (rel) => {
    const s = src(rel);
    expect(s).toMatch(/appendPurchaseApiSort\(/);
    expect(s).toMatch(/onSort=\{/);
    expect(s).toMatch(/transparentHeader/);
  });
});
