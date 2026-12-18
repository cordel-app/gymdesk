import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BILLING_EVENT_STATUSES, EMPTY_BILLING_EVENT_FILTERS, appendApiFilters, billingEventFiltersFromUrl,
  billingEventFiltersToUrl, filtersFromUrl, hasActiveFilter, isDefaultStatusFilter,
} from '../app/[locale]/payments/billing-events/billingEventFilters';
import { viewBillingEventsPath } from '../components/assignedPlan/assignedPlanBillingEvents';
import { billingEventsHref } from '../app/[locale]/payments/dashboard/dashboardDrilldown';

// #4646 — Billing Events opens on Failed, Pending and Scheduled, the filter is
// visible and can be changed or cleared, and a link that narrows the list some
// other way still shows every status.

const open = (query: string) => billingEventFiltersFromUrl(new URLSearchParams(query));
const reopenHref = (href: string) => billingEventFiltersFromUrl(new URL(href, 'http://x').searchParams);
const apiStatuses = (query: string) => {
  const p = new URLSearchParams();
  appendApiFilters(p, open(query));
  return p.getAll('status');
};

describe('#4646 Billing Events default Status filter', () => {
  it('a plain open selects Failed, Pending and Scheduled and sends them to the API', () => {
    expect(open('').status).toEqual(['failed', 'pending', 'scheduled']);
    expect(apiStatuses('')).toEqual(['failed', 'pending', 'scheduled']);
    // The sort is not a filter: the sidebar's oldest-first queue keeps the default too.
    expect(open('order=asc').status).toEqual([...DEFAULT_BILLING_EVENT_STATUSES]);
  });

  it('the default is an active filter, so Clear filters is offered', () => {
    expect(hasActiveFilter(open(''))).toBe(true);
  });

  it('the default keeps a clean URL, and a clean URL reopens the default', () => {
    expect(billingEventFiltersToUrl(open('')).toString()).toBe('');
  });

  it('clearing the Status filter shows every status and survives a reload', () => {
    const cleared = { ...open(''), status: [] };
    const url = billingEventFiltersToUrl(cleared);
    expect(url.toString()).toBe('status=all');
    expect(open(url.toString()).status).toEqual([]);
    expect(apiStatuses(url.toString())).toEqual([]);
    expect(billingEventFiltersToUrl(EMPTY_BILLING_EVENT_FILTERS).toString()).toBe('status=all');
  });

  it('a changed selection is kept exactly', () => {
    const f = { ...open(''), status: ['paid'] };
    expect(open(billingEventFiltersToUrl(f).toString()).status).toEqual(['paid']);
  });

  it('every combination of other filters and statuses round-trips through the URL', () => {
    const others = [{}, { product: 'locker' }, { memberId: 7, memberName: 'Ana' }, { id: '12' }];
    const statuses = [[], ['failed', 'pending', 'scheduled'], ['scheduled', 'failed', 'pending'], ['paid'], ['failed']];
    for (const o of others) {
      for (const status of statuses) {
        const f = { ...EMPTY_BILLING_EVENT_FILTERS, ...o, status };
        const back = open(billingEventFiltersToUrl(f).toString());
        // The same selection, read back in any order (the default reopens in its own).
        expect({ ...back, status: [...back.status].sort() }).toEqual({ ...f, status: [...status].sort() });
      }
    }
  });

  it('a link to one event, Member or Assigned Plan shows every status, never the default', () => {
    // The Member card's *View billing event*: a Paid event must not be hidden.
    expect(open('id=153').status).toEqual([]);
    expect(open('memberId=7&memberName=Ana').status).toEqual([]);
    expect(reopenHref(viewBillingEventsPath('en', { id: 9, plan_name: 'Gold', member_id: 7, member_name: 'Ana' })).status).toEqual([]);
    expect(reopenHref(billingEventsHref('en', { from: '2027-01-01', to: '2027-01-31' })).status).toEqual([]);
  });

  it('a link that names statuses gets exactly those', () => {
    expect(open('status=failed&order=asc').status).toEqual(['failed']);
    expect(reopenHref(billingEventsHref('en', { status: ['overdue', 'failed'] })).status).toEqual(['overdue', 'failed']);
  });

  it('the default is recognised in any order and nothing else is', () => {
    expect(isDefaultStatusFilter(['scheduled', 'pending', 'failed'])).toBe(true);
    expect(isDefaultStatusFilter([])).toBe(false);
    expect(isDefaultStatusFilter(['failed', 'pending'])).toBe(false);
    expect(isDefaultStatusFilter(['failed', 'pending', 'scheduled', 'paid'])).toBe(false);
  });

  it('Purchases, which shares the filter state, gets no default', () => {
    expect(filtersFromUrl(new URLSearchParams('')).status).toEqual([]);
  });
});
