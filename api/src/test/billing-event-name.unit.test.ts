// #2940 — the Billing Event naming rule (`domain/billingEventName.ts`), every branch.
import { describe, expect, it } from 'vitest';
import {
  INITIAL_ENGAGEMENT_NAME, initialEventName, localizedMonthName, purchaseEventName, scheduledEventName,
} from '../domain/billingEventName';

// #3727 — a scheduled obligation is named for its month and what it bills.
describe('scheduledEventName', () => {
  const name = (lines: { name: string; amount: number }[], locale?: string | null) =>
    scheduledEventName({ gymName: 'Q Sport', billingDate: '2027-01-01', lines, locale });

  it('names a single Product line by the Product, whatever its quantity', () => {
    expect(name([{ name: 'Locker Rental', amount: 30 }])).toBe('Q Sport · January · Locker Rental');
  });

  it('names a single Membership Fee line by its Plan', () => {
    expect(name([{ name: 'Group Class Plan', amount: 40 }])).toBe('Q Sport · January · Group Class Plan');
  });

  it('counts the lines that charge something, each once', () => {
    const lines = ['A', 'B', 'C', 'D', 'E'].map((n) => ({ name: n, amount: 10 }));
    expect(name(lines)).toBe('Q Sport · January · 5 Services');
  });

  it('leaves zero-charge lines out of the count and out of the single-item rule', () => {
    expect(name([{ name: 'Plan', amount: 40 }, { name: 'Towel', amount: 0 }, { name: 'Locker', amount: 5 }]))
      .toBe('Q Sport · January · 2 Services');
    expect(name([{ name: 'Plan', amount: 40 }, { name: 'Towel', amount: 0 }])).toBe('Q Sport · January · Plan');
  });

  it('names a date that charges nothing by the lines it carries', () => {
    expect(name([{ name: 'Plan', amount: 0 }])).toBe('Q Sport · January · Plan');
    expect(name([{ name: 'Plan', amount: 0 }, { name: 'Towel', amount: 0 }])).toBe('Q Sport · January · 2 Services');
    expect(name([])).toBe('Q Sport · January');
  });

  it('writes the month and the count word in the locale, English otherwise', () => {
    const two = [{ name: 'A', amount: 1 }, { name: 'B', amount: 1 }];
    expect(name(two, 'es')).toBe('Q Sport · Enero · 2 Servicios');
    expect(name(two, 'ca-ES')).toBe('Q Sport · Gener · 2 Serveis');
    expect(name(two, 'fr')).toBe('Q Sport · January · 2 Services');
    expect(localizedMonthName('2027-03-15', 'ca')).toBe('Març');
  });
});

describe('purchaseEventName', () => {
  it('names one product or one plan by itself, anything more as a purchase on its date', () => {
    expect(purchaseEventName({ gymName: 'Gym', purchaseDate: '2026-11-16', items: { plans: [], products: ['Boxing Gloves'] } }))
      .toBe('Gym - Boxing Gloves');
    expect(purchaseEventName({ gymName: 'Gym', purchaseDate: '2026-11-16', items: { plans: ['Premium'], products: [] } }))
      .toBe('Gym - Premium');
    expect(purchaseEventName({ gymName: 'Gym', purchaseDate: '2026-11-16', items: { plans: ['Premium'], products: ['Gloves'] } }))
      .toBe('Gym - Compra 16/11/2026');
    expect(purchaseEventName({ gymName: 'Gym', purchaseDate: '2026-11-16', items: { plans: [], products: ['A', 'B'] } }))
      .toBe('Gym - Compra 16/11/2026');
  });

  it('never exceeds the column width', () => {
    const long = 'x'.repeat(400);
    expect(purchaseEventName({ gymName: 'Gym', purchaseDate: '2026-11-16', items: { plans: [], products: [long] } })).toHaveLength(255);
  });
});

describe('initialEventName', () => {
  const base = { gymName: 'Gym', purchaseDate: '2026-11-16', firstEngagement: false, modifiesPlan: false };

  it('is Initial Engagement for a first engagement or a plan modification, whatever was added', () => {
    expect(initialEventName({ ...base, firstEngagement: true, added: { plans: ['Premium'], products: [] } })).toBe(INITIAL_ENGAGEMENT_NAME);
    expect(initialEventName({ ...base, modifiesPlan: true, added: { plans: [], products: ['Gloves'] } })).toBe(INITIAL_ENGAGEMENT_NAME);
  });

  it('otherwise names the purchase from what was added', () => {
    expect(initialEventName({ ...base, added: { plans: [], products: ['Gloves'] } })).toBe('Gym - Gloves');
    expect(initialEventName({ ...base, added: { plans: ['Premium'], products: [] } })).toBe('Gym - Premium');
    expect(initialEventName({ ...base, added: { plans: ['A'], products: ['B'] } })).toBe('Gym - Compra 16/11/2026');
  });

  it('treats a change that adds nothing nameable as a modification', () => {
    expect(initialEventName({ ...base, added: { plans: [], products: [] } })).toBe(INITIAL_ENGAGEMENT_NAME);
  });
});
