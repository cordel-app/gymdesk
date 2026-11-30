// #3638: the Billing Events list's sort comparator.

import { describe, expect, it } from 'vitest';
import { billingEventComparator, type SortableBillingEventRow } from '../domain/billingEventListSort';

function row(id: number, patch: Partial<SortableBillingEventRow> = {}): SortableBillingEventRow {
  return {
    id, member_name: null, name: null, plan_name: null, payment_method_name: null, attempt_count: 0,
    billing_date: '2026-01-01', last_transaction_at: null, created_at: null, amount: null,
    status: null, normalized_payment_status: null, actor: null, actor_is_job: false, ...patch,
  };
}

const ids = (rows: SortableBillingEventRow[]) => rows.map((r) => r.id);

describe('billingEventComparator', () => {
  it('sorts amounts numerically, not as text', () => {
    const rows = [row(1, { amount: '100.00' }), row(2, { amount: '9.50' }), row(3, { amount: '20.00' })];
    expect(ids([...rows].sort(billingEventComparator('amount', 'asc')))).toEqual([2, 3, 1]);
    expect(ids([...rows].sort(billingEventComparator('amount', 'desc')))).toEqual([1, 3, 2]);
  });

  it('keeps empty values last in both directions', () => {
    const rows = [row(1, { actor: null }), row(2, { actor: 'Zoe' }), row(3, { actor: ' ' }), row(4, { actor: 'alice' })];
    expect(ids([...rows].sort(billingEventComparator('actor', 'asc')))).toEqual([4, 2, 1, 3]);
    expect(ids([...rows].sort(billingEventComparator('actor', 'desc')))).toEqual([2, 4, 3, 1]);
  });

  it('orders a job actor as System, among the people', () => {
    const rows = [row(1, { actor: 'Tom' }), row(2, { actor: null, actor_is_job: true }), row(3, { actor: 'Ana' })];
    expect(ids([...rows].sort(billingEventComparator('actor', 'asc')))).toEqual([3, 2, 1]);
  });

  it('falls back to the id, in the same direction, on a tie', () => {
    const rows = [row(2, { billing_date: '2026-03-01' }), row(5, { billing_date: '2026-03-01' }), row(1, { billing_date: '2026-04-01' })];
    expect(ids([...rows].sort(billingEventComparator('billing_date', 'desc')))).toEqual([1, 5, 2]);
    expect(ids([...rows].sort(billingEventComparator('billing_date', 'asc')))).toEqual([2, 5, 1]);
  });

  it('sorts the event name by what the list shows (name, else the plan name)', () => {
    const rows = [row(1, { name: 'Zumba' }), row(2, { plan_name: 'Basic' }), row(3, { name: 'gym - March' })];
    expect(ids([...rows].sort(billingEventComparator('event_name', 'asc')))).toEqual([2, 3, 1]);
  });
});
