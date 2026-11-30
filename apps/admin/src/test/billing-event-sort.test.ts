import { describe, expect, it } from 'vitest';
import {
  BILLING_EVENT_SORT_KEYS as ADMIN_KEYS, appendSort, ariaSort, nextSort, sortFromUrl, sortIndicator,
} from '../app/[locale]/payments/billing-events/billingEventSort';
import { BILLING_EVENT_SORT_KEYS as API_KEYS } from '../../../../api/src/domain/billingEventListSort';

// #3638: the Billing Events header click and its URL. The API sorts; this only
// decides which `sort` / `order` the page asks for and which triangle it draws.

const params = (q: string) => new URLSearchParams(q);

describe('billing event sort (#3638)', () => {
  it('offers exactly the columns the API sorts by', () => {
    expect([...ADMIN_KEYS]).toEqual([...API_KEYS]);
  });

  it('reads the default as billing date, newest first, and #779\'s order=asc as ascending', () => {
    expect(sortFromUrl(params(''))).toEqual({ key: 'billing_date', direction: 'desc' });
    expect(sortFromUrl(params('order=asc'))).toEqual({ key: 'billing_date', direction: 'asc' });
    expect(sortFromUrl(params('sort=actor&order=asc'))).toEqual({ key: 'actor', direction: 'asc' });
    expect(sortFromUrl(params('sort=nope'))).toEqual({ key: 'billing_date', direction: 'desc' });
  });

  it('reverses the same column and starts another one ascending', () => {
    const byActor = nextSort({ key: 'billing_date', direction: 'desc' }, 'actor');
    expect(byActor).toEqual({ key: 'actor', direction: 'asc' });
    expect(nextSort(byActor, 'actor')).toEqual({ key: 'actor', direction: 'desc' });
    expect(nextSort({ key: 'billing_date', direction: 'desc' }, 'billing_date')).toEqual({ key: 'billing_date', direction: 'asc' });
  });

  it('writes only what differs from the default', () => {
    const p = new URLSearchParams();
    appendSort(p, { key: 'billing_date', direction: 'desc' });
    expect(p.toString()).toBe('');
    appendSort(p, { key: 'amount', direction: 'asc' });
    expect(p.toString()).toBe('sort=amount&order=asc');
  });

  it('draws a triangle on the active column only', () => {
    const s = { key: 'actor', direction: 'desc' } as const;
    expect(sortIndicator(s, 'actor')).toBe('▼');
    expect(sortIndicator({ ...s, direction: 'asc' }, 'actor')).toBe('▲');
    expect(sortIndicator(s, 'amount')).toBeNull();
    expect(ariaSort(s, 'actor')).toBe('descending');
    expect(ariaSort(s, 'amount')).toBeUndefined();
  });
});
