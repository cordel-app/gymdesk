import { describe, expect, it } from 'vitest';
import { simulatedEventNames } from '../domain/billingEventName';

describe('simulatedEventNames (#3045, #3727)', () => {
  const fee = (amount: number) => ({ label: 'Gold Plan', actual_charge: amount });
  it('names a simulated date by its month and contents, as the persisted event is named', () => {
    expect(simulatedEventNames([
      { date: '2026-12-01', lines: [fee(40)] },
      { date: '2027-01-01', lines: [fee(40), { label: 'Locker', actual_charge: 5 }] },
    ], 'Cordel')).toEqual(['Cordel · December · Gold Plan', 'Cordel · January · 2 Services']);
  });
  it('uses the locale for the month', () => {
    expect(simulatedEventNames([{ date: '2026-12-28', lines: [fee(40)] }], 'Cordel', 'es'))
      .toEqual(['Cordel · Diciembre · Gold Plan']);
  });
  it('names the initial payment Initial Engagement', () => {
    expect(simulatedEventNames([{ date: '2026-11-18', kind: 'initial_payment', lines: [fee(40)] }, { date: '2026-12-01', lines: [fee(40)] }], 'Cordel'))
      .toEqual(['Initial Engagement', 'Cordel · December · Gold Plan']);
  });
});
