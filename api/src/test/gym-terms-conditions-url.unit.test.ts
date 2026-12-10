// #4192: what a valid Terms & Conditions URL is, and how a request's value is judged.
import { describe, expect, it } from 'vitest';
import {
  isValidTermsConditionsUrl, parseTermsConditionsUrlInput, storedTermsConditionsUrl,
} from '../domain/gymTermsConditionsUrl';

describe('gymTermsConditionsUrl', () => {
  it('accepts absolute http and https URLs only', () => {
    expect(isValidTermsConditionsUrl('https://gym.example/terms')).toBe(true);
    expect(isValidTermsConditionsUrl('http://gym.example')).toBe(true);
    for (const v of ['', 'gym.example', '/terms', 'ftp://gym.example', 'javascript:alert(1)', 'https://', 'https://a b.example', `https://x.example/${'a'.repeat(2048)}`, 42, null]) {
      expect(isValidTermsConditionsUrl(v)).toBe(false);
    }
  });

  it('keeps an absent value, refuses a blank one, trims a valid one', () => {
    expect(parseTermsConditionsUrlInput(undefined, { required: false })).toEqual({ ok: true, value: undefined });
    expect(parseTermsConditionsUrlInput(undefined, { required: true }).ok).toBe(false);
    expect(parseTermsConditionsUrlInput(null, { required: false }).ok).toBe(false);
    expect(parseTermsConditionsUrlInput('  ', { required: false }).ok).toBe(false);
    expect(parseTermsConditionsUrlInput(' https://g.example/t ', { required: true })).toEqual({ ok: true, value: 'https://g.example/t' });
  });

  it('reports a stored value only when it is valid', () => {
    expect(storedTermsConditionsUrl('https://g.example/t')).toBe('https://g.example/t');
    expect(storedTermsConditionsUrl(null)).toBeNull();
    expect(storedTermsConditionsUrl('garbage')).toBeNull();
  });
});
