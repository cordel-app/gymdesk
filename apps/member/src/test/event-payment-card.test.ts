// #3498 stage 2 — a Billing Event staff sent with Pay now is the cart card's to
// pay: its items come from the persisted lines, and the fee prompt leaves it alone.
import { describe, expect, it } from 'vitest';
import { eventPaymentItems, eventPaymentPath, type MemberEventPayment } from '../lib/memberCart';
import { homePendingPayment, isFeePromptRequest } from '../lib/memberProducts';

const ev = (over: Partial<MemberEventPayment> = {}): MemberEventPayment => ({
  billing_event_id: 9, name: 'Gym - November', amount: 40, currency: 'EUR', lines: [], ...over,
});

describe('eventPaymentItems', () => {
  it('lists one item per persisted line, the Membership Fee as a plan', () => {
    const items = eventPaymentItems(ev({ lines: [
      { id: 1, kind: 'membership_fee', item_name: 'Gold Plan', quantity: 1, amount: 30 },
      { id: 2, kind: 'product', item_name: 'Locker', quantity: 2, amount: 10 },
    ] }));
    expect(items.map((i) => [i.kind, i.name, i.amount])).toEqual([['plan', 'Gold Plan', 30], ['product', 'Locker × 2', 10]]);
  });

  it('names the event when it has no lines', () => {
    expect(eventPaymentItems(ev())).toEqual([expect.objectContaining({ kind: 'product', name: 'Gym - November', amount: 40 })]);
  });

  it('builds the Pay and Cancel paths on the event', () => {
    expect(eventPaymentPath(ev(), 'pay')).toBe('/me/event-payments/9/pay');
    expect(eventPaymentPath(ev(), 'cancel')).toBe('/me/event-payments/9/cancel');
  });
});

describe('the fee prompt', () => {
  it('does not offer a request the event card pays', () => {
    expect(isFeePromptRequest({ source: 'admin', event_payment: 1 })).toBe(false);
    expect(isFeePromptRequest({ source: 'admin', event_payment: 0 })).toBe(true);
    expect(homePendingPayment(null, [{ status: 'pending', source: 'admin', amount: '40.00', event_payment: 1 }])).toBeNull();
  });
});
