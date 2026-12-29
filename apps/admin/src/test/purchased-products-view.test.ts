import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  purchaseCancelMessageKey,
  cartCountdown,
  purchasePriceCell,
  isPurchaseExpiredError,
  billingEventPath,
  formatAppliedTax,
  orderPurchasesForTable,
  hasBillingEvent,
  paymentStatusKey,
  purchaseLifecycleStatus,
  purchaseDate,
  purchaseErrorKey,
  showsAssigneeSelector,
  sharingTypeKey,
  yesNoKey,
  productTypeLabelKey,
  purchaseEndDisplay,
  pastProductsShown,
} from '@/app/[locale]/members/purchasedProductsView';

// #1521 — the Products card's pure rules: stored values only, `null` where the
// system never stored one, and the billing event named by the purchase itself.

describe('purchased products view (#1521)', () => {
  it('lists a purchase under when it was bought, else when it was created', () => {
    expect(purchaseDate({ purchased_at: '2026-10-01', created_at: '2026-09-30' })).toBe('2026-10-01');
    expect(purchaseDate({ purchased_at: null, created_at: '2026-09-30' })).toBe('2026-09-30');
    expect(purchaseDate({ purchased_at: null, created_at: null })).toBeNull();
  });

  it('reports the stored tax percentage and never invents one', () => {
    expect(formatAppliedTax(21)).toBe('21%');
    expect(formatAppliedTax(10.5)).toBe('10.5%');
    expect(formatAppliedTax(0)).toBe('0%');
    expect(formatAppliedTax(null)).toBeNull();
    expect(formatAppliedTax(undefined)).toBeNull();
  });

  it('only resolves the payment statuses the table can hold', () => {
    for (const s of ['pending', 'completed', 'failed', 'expired']) expect(paymentStatusKey(s)).toBe(s);
    expect(paymentStatusKey(null)).toBeNull();
    expect(paymentStatusKey('refunded')).toBeNull();
  });

  it('opens the purchase\'s own billing event, and nothing when it has none', () => {
    expect(billingEventPath('en', { billing_event_id: 42 })).toBe('/en/payments/billing-events?id=42');
    expect(billingEventPath('es', { billing_event_id: null })).toBeNull();
    expect(billingEventPath('es', {})).toBeNull();
    expect(hasBillingEvent({ billing_event_id: 0 })).toBe(false);
    expect(hasBillingEvent({ billing_event_id: 7 })).toBe(true);
  });
});

describe('Members → Products sections (#3847 reopened)', () => {
  const src = readFileSync(join(__dirname, '../app/[locale]/members/MemberPurchasedProducts.tsx'), 'utf8');
  it('has no Status filter: the current table is every row the API lists as current', () => {
    expect(src).not.toMatch(/StatusFilter|filterPurchasesByStatus|purchase-status-filter/);
    expect(src).toContain('rows={orderPurchasesForTable(items)}');
  });
  it('heads the current table ACTIVE PRODUCTS, above PAST PRODUCTS, as Active/Past plans are', () => {
    const active = src.indexOf("t('purchased_products_active')");
    const past = src.indexOf("t('purchased_products_past')");
    expect(active).toBeGreaterThan(-1);
    expect(past).toBeGreaterThan(active);
    expect(src).toContain("emptyText={t('purchased_products_none_active')}");
  });
});

// #2609 stage 1 / #3732 — the *Assigned to* selector is offered for every individual Product,
// a member with no family seeing themself as its only option.
describe('assigned family member (#2609)', () => {
  const family = [{ member_id: 1, name: 'Owner', is_owner: true }, { member_id: 2, name: 'Kid', is_owner: false }];

  it('is offered for an individual Product whenever the eligible members are known', () => {
    expect(showsAssigneeSelector(family, { sharing_type: 'individual' })).toBe(true);
    expect(showsAssigneeSelector(family, { sharing_type: null })).toBe(true);
    expect(showsAssigneeSelector(family, { sharing_type: 'shared' })).toBe(false);
    // #3732 — a member with no family: the same selector, themself the sole option.
    expect(showsAssigneeSelector([family[0]], { sharing_type: 'individual' })).toBe(true);
    expect(showsAssigneeSelector([], { sharing_type: 'individual' })).toBe(false);
    expect(showsAssigneeSelector(null, { sharing_type: 'individual' })).toBe(false);
    expect(showsAssigneeSelector(family, null)).toBe(false);
  });

  it('maps the server refusals to their own messages', () => {
    expect(purchaseErrorKey('assignee_not_in_family')).toBe('assignee_not_in_family');
    expect(purchaseErrorKey('assignee_not_allowed')).toBe('assignee_not_allowed');
    expect(purchaseErrorKey('assignee_invalid')).toBe('assignee_invalid');
    // #3637: a One per Member Product the member already holds says so.
    expect(purchaseErrorKey('one_per_member')).toBe('one_per_member');
    expect(purchaseErrorKey('something_unknown')).toBeNull();
  });
});

describe('editableDraftLineId (#2856)', () => {
  it('offers Edit/Delete only on a recurring row the open Draft carries', async () => {
    const { editableDraftLineId } = await import('@/app/[locale]/members/purchasedProductsView');
    expect(editableDraftLineId({ source: 'recurring', draft_line_id: 12 })).toBe(12);
    // A committed line with no open Draft, a line the Draft removed, a one-time purchase: nothing
    // (#3358 stage 2: the API answers `draft_line_id: null` for a line the Draft removed or cancels).
    expect(editableDraftLineId({ source: 'recurring', draft_line_id: null })).toBeNull();
    expect(editableDraftLineId({ source: 'one_off', draft_line_id: 12 })).toBeNull();
  });
});

describe('#2962 — cartCountdown', () => {
  const at = '2026-11-16T12:00:00.000Z';
  const now = Date.parse(at);
  it('formats the time left as H:MM:SS', () => {
    expect(cartCountdown(at, now - (2 * 3600 - 1) * 1000)).toEqual({ remainingMs: (2 * 3600 - 1) * 1000, expired: false, label: '1:59:59' });
    expect(cartCountdown(at, now - 61_000)?.label).toBe('0:01:01');
  });
  it('is expired at and after the instant, never negative', () => {
    expect(cartCountdown(at, now)).toEqual({ remainingMs: 0, expired: true, label: '0:00:00' });
    expect(cartCountdown(at, now + 5000)?.expired).toBe(true);
  });
  it('is null with no or an unreadable instant', () => {
    expect(cartCountdown(null, now)).toBeNull();
    expect(cartCountdown('not a date', now)).toBeNull();
  });
  it('recognises the server refusal to pay an expired purchase', () => {
    expect(isPurchaseExpiredError({ status: 410, body: { error: 'purchase_expired' } })).toBe(true);
    expect(isPurchaseExpiredError({ status: 410, body: { error: 'draft_expired' } })).toBe(false);
  });
});

describe('expanded product row facts (#3021)', () => {
  it('maps booleans to yes/no and leaves an unreadable Product as null', () => {
    expect(yesNoKey(true)).toBe('yes');
    expect(yesNoKey(false)).toBe('no');
    expect(yesNoKey(null)).toBeNull();
    expect(yesNoKey(undefined)).toBeNull();
  });
  it('knows only the two sharing types, never printing a missing key', () => {
    expect(sharingTypeKey('individual')).toBe('individual');
    expect(sharingTypeKey('shared')).toBe('shared');
    expect(sharingTypeKey('family_x')).toBeNull();
    expect(sharingTypeKey(null)).toBeNull();
  });
});

describe('orderPurchasesForTable (#3161)', () => {
  const row = (id: number, created_at: string | null) => ({ id, created_at });
  it('lists oldest first, so a Product saved from the bottom draft row stays the last row', () => {
    const before = [row(3, '2026-11-20T10:00:00Z'), row(1, '2026-11-01T10:00:00Z'), row(7, '2026-11-10T10:00:00Z')];
    const saved = [row(9, '2026-11-22T00:10:00Z'), ...before]; // the API lists newest first
    expect(orderPurchasesForTable(before).map((r) => r.id)).toEqual([1, 7, 3]);
    expect(orderPurchasesForTable(saved).map((r) => r.id)).toEqual([1, 7, 3, 9]);
  });
  it('breaks a created_at tie by id and puts a row with no date first, without mutating the input', () => {
    const input = [row(5, '2026-11-01T10:00:00Z'), row(4, '2026-11-01T10:00:00Z'), row(8, null)];
    expect(orderPurchasesForTable(input).map((r) => r.id)).toEqual([8, 4, 5]);
    expect(input.map((r) => r.id)).toEqual([5, 4, 8]);
  });
});

describe('productTypeLabelKey (#3190)', () => {
  it('answers the Products page key for every Product Type', () => {
    expect(productTypeLabelKey('fee')).toBe('type_fee');
    expect(productTypeLabelKey('sessions')).toBe('type_sessions');
    expect(productTypeLabelKey('merchandise')).toBe('type_merchandise');
  });

  it('answers null for an absent or unknown type, so the cell reads a dash', () => {
    expect(productTypeLabelKey(null)).toBeNull();
    expect(productTypeLabelKey('')).toBeNull();
    expect(productTypeLabelKey('locker')).toBeNull();
  });
});

// #3189 — Merchandise reads — in the End date column; other types keep theirs.
describe('purchaseEndDisplay', () => {
  it('reads a dash for Merchandise, whatever dates it holds', () => {
    expect(purchaseEndDisplay({ product_type: 'merchandise', valid_until: null, cancelled_on: null })).toEqual({ kind: 'dash' });
    expect(purchaseEndDisplay({ product_type: 'merchandise', valid_until: '2026-12-01', cancelled_on: null })).toEqual({ kind: 'dash' });
  });
  it('keeps the date or Open-ended for other types', () => {
    expect(purchaseEndDisplay({ product_type: 'fee', valid_until: null, cancelled_on: null })).toEqual({ kind: 'open_ended' });
    expect(purchaseEndDisplay({ product_type: 'sessions', valid_until: '2026-12-01', cancelled_on: null })).toEqual({ kind: 'date', value: '2026-12-01' });
    expect(purchaseEndDisplay({ product_type: 'other', valid_until: null, cancelled_on: '2026-11-02' })).toEqual({ kind: 'date', value: '2026-11-02' });
  });
  it('reads a recurring line\'s own End Date (#3847)', () => {
    expect(purchaseEndDisplay({ product_type: 'other', valid_until: undefined as any, cancelled_on: undefined as any, ends_at: '2026-06-30' }))
      .toEqual({ kind: 'date', value: '2026-06-30' });
  });
});

describe('pastProductsShown (#3847)', () => {
  it('is absent with nothing past, shown otherwise', () => {
    expect(pastProductsShown(undefined)).toBe(false);
    expect(pastProductsShown([])).toBe(false);
    expect(pastProductsShown([{}])).toBe(true);
  });
});

describe('purchasePriceCell (#3359)', () => {
  const line = { amount: 27, regular_amount: 30, quantity: 2, unit_amount: 13.5, regular_unit_amount: 15 };
  it('shows the line totals with a quantity × unit breakdown', () => {
    expect(purchasePriceCell(line, 'base')).toEqual({ total: 30, breakdown: { quantity: 2, unit: 15 } });
    expect(purchasePriceCell(line, 'final')).toEqual({ total: 27, breakdown: { quantity: 2, unit: 13.5 } });
  });
  it('shows no breakdown for a quantity of 1, or when the API gave no unit figure', () => {
    expect(purchasePriceCell({ ...line, quantity: 1 }, 'final').breakdown).toBeNull();
    expect(purchasePriceCell({ amount: 27, regular_amount: 30, quantity: 2 }, 'base')).toEqual({ total: 30, breakdown: null });
  });
});

describe('purchaseCancelMessageKey (#3508)', () => {
  it('words a recurring Product like a plan cancellation, naming the date once it is known', () => {
    expect(purchaseCancelMessageKey({ source: 'recurring' }, '2026-11-30')).toBe('purchase_cancel_confirm_recurring_until');
    expect(purchaseCancelMessageKey({ source: 'recurring' }, null)).toBe('purchase_cancel_confirm_recurring');
  });
  it('keeps the one-time Product wording', () => {
    expect(purchaseCancelMessageKey({ source: 'one_time' }, '2026-11-30')).toBe('purchase_cancel_confirm');
    expect(purchaseCancelMessageKey({}, null)).toBe('purchase_cancel_confirm');
  });
});

describe('purchaseLifecycleStatus (#4164)', () => {
  it('shows no lifecycle status for a paid Once purchase', () => {
    expect(purchaseLifecycleStatus({ status: 'active', source: 'one_off', billing_frequency: 'once' })).toBeNull();
    expect(purchaseLifecycleStatus({ status: 'active', billing_frequency: 'once' })).toBeNull();
  });
  it('keeps the process states of a Once purchase', () => {
    expect(purchaseLifecycleStatus({ status: 'in_cart', source: 'one_off', billing_frequency: 'once' })).toBe('in_cart');
    expect(purchaseLifecycleStatus({ status: 'pending_payment', source: 'one_off', billing_frequency: 'once' })).toBe('pending_payment');
  });
  it('keeps a recurring line lifecycle', () => {
    expect(purchaseLifecycleStatus({ status: 'active', source: 'recurring', billing_frequency: 'month' })).toBe('active');
    expect(purchaseLifecycleStatus({ status: 'to_be_canceled', source: 'recurring', billing_frequency: 'month' })).toBe('to_be_canceled');
  });
  it('#4848: an activated line that has not started reads Future activation, every other status as itself', () => {
    const line = { source: 'recurring' as const, billing_frequency: 'month', starts_in_future: true };
    expect(purchaseLifecycleStatus({ ...line, status: 'active' })).toBe('future_activation');
    expect(purchaseLifecycleStatus({ ...line, status: 'active', starts_in_future: false })).toBe('active');
    expect(purchaseLifecycleStatus({ ...line, status: 'pending_payment' })).toBe('pending_payment');
  });
});

describe('#4363 — a selector option shows its localized name', () => {
  it('prefers the API’s display_name and falls back to the base name', async () => {
    const { localizedOptionName } = await import('@/app/[locale]/members/purchasedProductsView');
    expect(localizedOptionName({ name: 'Locker EN', display_name: 'Taquilla' })).toBe('Taquilla');
    expect(localizedOptionName({ name: 'Locker EN', display_name: null })).toBe('Locker EN');
    expect(localizedOptionName({ name: 'Locker EN', display_name: '  ' })).toBe('Locker EN');
    expect(localizedOptionName({ name: 'Locker EN' })).toBe('Locker EN');
  });
});
