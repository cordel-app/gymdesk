// #3859 — the Clerk account link's pure rules (domain/memberAccountLink.ts).
import { describe, expect, it } from 'vitest';
import {
  buildAccountLinkUrl,
  generateAccountLinkToken,
  hashAccountLinkToken,
  judgeAccountLinkRedemption,
  parseAccountLinkToken,
  verifiedEmailsOf,
  type AccountLinkRedemptionInput,
} from '../domain/memberAccountLink';
import * as memberApp from '../../../apps/member/src/lib/accountLink';

const base: AccountLinkRedemptionInput = {
  link: { email: 'Ana@Example.com', expired: false, superseded: false, used: false },
  member: { email: 'ana@example.com', clerk_user_id: null, deleted: false },
  callerUserId: 'user_ana',
  callerVerifiedEmails: ['ana@example.com'],
};
const judge = (over: Partial<AccountLinkRedemptionInput> = {}) => judgeAccountLinkRedemption({ ...base, ...over });

describe('account link secret', () => {
  it('is random, URL-safe and stored only as its SHA-256', () => {
    const a = generateAccountLinkToken();
    const b = generateAccountLinkToken();
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(hashAccountLinkToken(a)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashAccountLinkToken(a)).not.toContain(a);
  });

  it('parses only a plausible secret', () => {
    const t = generateAccountLinkToken();
    expect(parseAccountLinkToken(t)).toBe(t);
    for (const bad of [undefined, null, 5, '', 'short', 'has space in it......', 'x'.repeat(200), 'a/b+c=d'.repeat(4)]) {
      expect(parseAccountLinkToken(bad)).toBeNull();
    }
  });

  it('builds a Members App /link URL the page reads back', () => {
    const url = buildAccountLinkUrl('https://members.example.com/', 'es', 'gym-1', 'tok_abc');
    expect(url).toBe('https://members.example.com/es/link?gym_id=gym-1&account_link=tok_abc');
    expect(memberApp.accountLinkToken(new URL(url).searchParams)).toBe('tok_abc');
  });
});

describe('verifiedEmailsOf', () => {
  it('keeps only verified addresses, normalized', () => {
    expect(verifiedEmailsOf({
      emailAddresses: [
        { emailAddress: ' Ana@Example.com ', verification: { status: 'verified' } },
        { emailAddress: 'other@example.com', verification: { status: 'unverified' } },
        { emailAddress: 'none@example.com' },
      ],
    })).toEqual(['ana@example.com']);
  });
});

describe('judgeAccountLinkRedemption', () => {
  it('links an account holding the member email verified', () => {
    expect(judge()).toEqual({ ok: true, already_linked: false });
  });

  it('never links on possession of the URL alone', () => {
    expect(judge({ callerVerifiedEmails: [] })).toEqual({ ok: false, refusal: 'account_link_mismatch' });
    expect(judge({ callerVerifiedEmails: ['someone@example.com'] })).toEqual({ ok: false, refusal: 'account_link_mismatch' });
  });

  it('refuses an unknown, expired, superseded or used link', () => {
    expect(judge({ link: null })).toEqual({ ok: false, refusal: 'account_link_invalid' });
    expect(judge({ link: { ...base.link!, expired: true } })).toEqual({ ok: false, refusal: 'account_link_expired' });
    expect(judge({ link: { ...base.link!, superseded: true } })).toEqual({ ok: false, refusal: 'account_link_superseded' });
    expect(judge({ link: { ...base.link!, used: true } })).toEqual({ ok: false, refusal: 'account_link_used' });
  });

  it('refuses when the member email changed after the link was created', () => {
    expect(judge({ member: { ...base.member!, email: 'new@example.com' }, callerVerifiedEmails: ['new@example.com'] }))
      .toEqual({ ok: false, refusal: 'account_link_email_changed' });
  });

  it('refuses a member linked to another account or deleted', () => {
    expect(judge({ member: { ...base.member!, clerk_user_id: 'user_other' } }))
      .toEqual({ ok: false, refusal: 'account_link_member_unavailable' });
    expect(judge({ member: { ...base.member!, deleted: true } }))
      .toEqual({ ok: false, refusal: 'account_link_member_unavailable' });
  });

  it('answers a retry by the account already linked as success, whatever the link state', () => {
    expect(judge({
      member: { ...base.member!, clerk_user_id: 'user_ana' },
      link: { ...base.link!, used: true, expired: true },
    })).toEqual({ ok: true, already_linked: true });
  });
});

describe('Members App accountLinkFailure', () => {
  it('words each refusal and offers another account only where one could succeed', () => {
    expect(memberApp.accountLinkFailure('account_link_mismatch')).toEqual({
      messageKey: 'account_link_mismatch', offerAnotherAccount: true, offerRetry: false,
    });
    expect(memberApp.accountLinkFailure('account_link_expired').offerAnotherAccount).toBe(false);
    expect(memberApp.accountLinkFailure('clerk_account_linked_elsewhere').messageKey).toBe('account_link_linked_elsewhere');
    expect(memberApp.accountLinkFailure(undefined)).toEqual({ messageKey: 'error_generic', offerAnotherAccount: false, offerRetry: true });
  });

  it('has a link.* key for every message it picks, in every locale', async () => {
    const codes = ['account_link_invalid', 'account_link_expired', 'account_link_superseded', 'account_link_used',
      'account_link_email_changed', 'account_link_member_unavailable', 'account_link_mismatch',
      'clerk_account_linked_elsewhere', 'staff_login', undefined];
    for (const loc of ['en', 'es', 'ca']) {
      const messages = (await import(`../../../apps/member/locales/base/${loc}.json`)).default as any;
      for (const c of codes) expect(typeof messages.link[memberApp.accountLinkFailure(c).messageKey]).toBe('string');
      for (const k of ['account_link_signing_in', 'account_link_use_another_account', 'account_link_retry']) {
        expect(typeof messages.link[k]).toBe('string');
      }
    }
  });
});
