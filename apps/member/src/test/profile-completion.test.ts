import { describe, expect, it } from 'vitest';
import { needsProfileCompletion } from '../lib/profileCompletion';

// #4451 stage 4 — which screens wait for the profile completion form. The list of
// missing fields is the API's; only the screen and the session decide here.

const base = { missingFields: ['phone'], isImpersonating: false, supportMode: false, pathname: '/es/membership' };

describe('needsProfileCompletion', () => {
  it('holds an ordinary page while a required field is missing', () => {
    expect(needsProfileCompletion(base)).toBe(true);
    expect(needsProfileCompletion({ ...base, pathname: '/ca' })).toBe(true);
  });

  it('lets the app through once nothing is missing', () => {
    expect(needsProfileCompletion({ ...base, missingFields: [] })).toBe(false);
    expect(needsProfileCompletion({ ...base, missingFields: undefined })).toBe(false);
  });

  it('never holds signing in, linking or a payment return page', () => {
    for (const pathname of ['/es/sign-in', '/en/sign-in/factor-one', '/es/link', '/es/payment/success', '/ca/payment/error']) {
      expect(needsProfileCompletion({ ...base, pathname })).toBe(false);
    }
  });

  it('never shows the form to a superadmin impersonating or supporting', () => {
    expect(needsProfileCompletion({ ...base, isImpersonating: true })).toBe(false);
    expect(needsProfileCompletion({ ...base, supportMode: true })).toBe(false);
  });
});
