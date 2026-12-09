import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  canConsentToPayment, paymentConsentCheckboxKey, paymentTermsUrl,
} from '../../../apps/member/src/lib/paymentTerms';
import { isValidTermsConditionsUrl } from '../domain/gymTermsConditionsUrl';

// #4191 — the Members App payment consent links the gym's own Terms &
// Conditions URL (#4192) and refuses to consent without one. In the API suite
// for #1009's reason: CI runs `npm test` in `api/` only.

const MEMBER = join(__dirname, '..', '..', '..', 'apps', 'member');

function source(...parts: string[]): string {
  return readFileSync(join(MEMBER, ...parts), 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

describe('#4191 which URL the consent links', () => {
  it('links the configured URL exactly as the API reported it', () => {
    expect(paymentTermsUrl('https://gym.example/terms?lang=es')).toBe('https://gym.example/terms?lang=es');
    expect(paymentTermsUrl('http://gym.example/t')).toBe('http://gym.example/t');
  });

  it('links nothing for a missing or unusable value, never a default', () => {
    for (const raw of [null, undefined, '', '   ', 'gym.example/terms', 'javascript:alert(1)',
      'ftp://gym.example/t', ' https://gym.example/t', 'https://gym .example/t', 42]) {
      expect(paymentTermsUrl(raw)).toBeNull();
    }
  });

  it('agrees with the API rule on every case it accepts', () => {
    for (const raw of ['https://a.example/x', 'http://b.example', 'mailto:a@b.c', 'https://', '']) {
      expect(paymentTermsUrl(raw) !== null).toBe(isValidTermsConditionsUrl(raw));
    }
  });
});

describe('#4191 when the member may continue', () => {
  it('needs both the terms and the explicit checkbox', () => {
    expect(canConsentToPayment('https://gym.example/t', true)).toBe(true);
    expect(canConsentToPayment('https://gym.example/t', false)).toBe(false);
    expect(canConsentToPayment(null, true)).toBe(false);
    expect(canConsentToPayment(null, false)).toBe(false);
  });

  it('keeps the recurring and one-off wording apart', () => {
    expect(paymentConsentCheckboxKey(true)).toBe('checkbox');
    expect(paymentConsentCheckboxKey(false)).toBe('checkbox_once');
  });
});

describe('#4191 wiring', () => {
  const consentModals = [
    source('src', 'components', 'MemberCart.tsx'),
    source('src', 'app', '[locale]', 'membership', 'page.tsx'),
  ];
  const component = source('src', 'components', 'PaymentTermsConsent.tsx');

  it('every consent modal renders the shared consent and gates Continue on it', () => {
    for (const s of consentModals) {
      expect(s).toContain('<PaymentTermsConsent');
      expect(s).toContain('canConsentToPayment(termsConditionsUrl, consentChecked)');
      expect(s).not.toMatch(/t\(\s*[^)]*'payment_consent\.checkbox/);
    }
  });

  it('opens the terms in a new tab, without an opener', () => {
    expect(component).toContain('target="_blank"');
    expect(component).toContain('rel="noopener noreferrer"');
    expect(component).toContain('href={termsUrl}');
  });

  it('every locale marks the link in both checkbox sentences and explains the unavailable state', () => {
    for (const loc of ['en', 'es', 'ca']) {
      const json = JSON.parse(readFileSync(join(MEMBER, 'locales', 'base', `${loc}.json`), 'utf-8'));
      const ns = json.payment_consent;
      expect(ns.checkbox_once).toMatch(/<terms>.+<\/terms>/);
      expect(ns.checkbox).toMatch(/<terms>.+<\/terms>/);
      expect(typeof ns.terms_unavailable).toBe('string');
    }
  });
});
