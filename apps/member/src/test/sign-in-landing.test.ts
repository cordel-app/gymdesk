import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { signInLandingPath } from '../lib/signInLanding';

const ORIGIN = 'https://members.example.test';

describe('signInLandingPath', () => {
  it('lands on home in the current language', () => {
    expect(signInLandingPath('ca', `${ORIGIN}/ca/sign-in`)).toBe('/ca');
    expect(signInLandingPath('es', `${ORIGIN}/es/sign-in/factor-one`)).toBe('/es');
  });

  it('keeps the account link sign-in was opened for (#3859)', () => {
    const back = `${ORIGIN}/en/link?gym_id=g1&account_link=s3cret`;
    expect(signInLandingPath('en', `${ORIGIN}/en/sign-in?redirect_url=${encodeURIComponent(back)}`))
      .toBe('/en/link?gym_id=g1&account_link=s3cret');
  });

  it('keeps a deep link the member opened signed out, query included (#4431)', () => {
    const back = `${ORIGIN}/ca/training?date=2026-12-15`;
    expect(signInLandingPath('en', `${ORIGIN}/en/sign-in?redirect_url=${encodeURIComponent(back)}`))
      .toBe('/ca/training?date=2026-12-15');
  });

  it('is where the native Google and Apple sign-ins land too (#4431)', () => {
    for (const hook of ['useNativeGoogleSignIn.ts', 'useNativeAppleSignIn.ts']) {
      const source = readFileSync(resolve(__dirname, '../lib', hook), 'utf8');
      expect(source).toContain('signInLandingPath(locale, window.location.href)');
    }
  });

  it.each([
    'https://evil.example/en',
    '//evil.example/en',
    'javascript:alert(1)',
    'http://[',
    `${ORIGIN}/en/sign-in`,
    '/en/sign-in/factor-one',
  ])('goes home rather than to %s', (requested) => {
    expect(signInLandingPath('en', `${ORIGIN}/en/sign-in?redirect_url=${encodeURIComponent(requested)}`)).toBe('/en');
  });
});

describe('the sign-in page', () => {
  const page = readFileSync(resolve(__dirname, '../app/[locale]/sign-in/[[...sign-in]]/page.tsx'), 'utf8');

  it('leaves with a full page load when a session exists, and is never blank meanwhile', () => {
    expect(page).toContain('window.location.replace(signInLandingPath(locale, window.location.href))');
    expect(page).toContain('SIGN_IN_LANDING_DELAY_MS');
    expect(page).toMatch(/isSignedIn && \(\s*<p role="status"/);
  });
});
