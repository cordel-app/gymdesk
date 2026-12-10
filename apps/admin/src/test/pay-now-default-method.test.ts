// #4167: Pay now opens on the payer's effective Default Payment Method, only
// while that method can be used here.
import { describe, expect, it } from 'vitest';
import { chosenPaymentMethod, preselectedPaymentMethod } from '../lib/paymentConfirmation';

const methods = [
  { code: 'monei', available: false },
  { code: 'members_app', available: true },
  { code: 'cash', available: true },
  { code: 'card', available: true },
];

describe('preselectedPaymentMethod', () => {
  it('preselects the default when it is available', () => {
    expect(preselectedPaymentMethod(methods, 'cash')).toBe('cash');
    const withToken = methods.map((m) => (m.code === 'monei' ? { ...m, available: true } : m));
    expect(preselectedPaymentMethod(withToken, 'monei')).toBe('monei');
  });

  it('never preselects an unavailable default, so it cannot be submitted', () => {
    const code = preselectedPaymentMethod(methods, 'monei');
    expect(code).toBe('');
    expect(chosenPaymentMethod(methods, code)).toBeNull();
  });

  it('preselects nothing for an absent or unknown default', () => {
    expect(preselectedPaymentMethod(methods, null)).toBe('');
    expect(preselectedPaymentMethod(methods, 'bizum')).toBe('');
  });
});
