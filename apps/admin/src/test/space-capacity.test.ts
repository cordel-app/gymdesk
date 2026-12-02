// #3737 — the Spaces form's Unlimited capacity.
import { describe, expect, it } from 'vitest';
import { spaceCapacityFormValues, spaceCapacityLabel, spaceCapacityPayload } from '../app/[locale]/spaces/spaceCapacity';

describe('space capacity form', () => {
  it('sends null for Unlimited, whatever the number field holds', () => {
    expect(spaceCapacityPayload(true, '')).toBeNull();
    expect(spaceCapacityPayload(true, '12')).toBeNull();
  });

  it('sends a positive whole number and refuses anything else', () => {
    expect(spaceCapacityPayload(false, ' 12 ')).toBe(12);
    for (const text of ['', '0', '-1', '2.5', 'abc']) expect(spaceCapacityPayload(false, text)).toBe('invalid');
  });

  it('seeds the form and the label from a stored capacity', () => {
    expect(spaceCapacityFormValues(null)).toEqual({ capacity: '', unlimited: true });
    expect(spaceCapacityFormValues(8)).toEqual({ capacity: '8', unlimited: false });
    expect(spaceCapacityLabel(null, 'Unlimited')).toBe('Unlimited');
    expect(spaceCapacityLabel(8, 'Unlimited')).toBe('8');
  });
});
