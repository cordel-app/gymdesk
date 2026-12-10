// #4291: the two halves of Member mode that nothing at runtime would notice
// breaking — the Members App's proxy must forward the header (else the API never
// sees it and the switch is silently refused), and the mode must never be stored
// (else a fresh app entry would not start in Support Mode).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isMemberModeRequest, memberModeUnavailableBody, MEMBER_MODE_HEADER } from '../domain/membersAppMemberMode';

const repo = join(__dirname, '..', '..', '..');
const read = (path: string) => readFileSync(join(repo, path), 'utf8');

describe('Member mode (#4291)', () => {
  it('accepts only the "self" value, so the header can never name a member', () => {
    expect(isMemberModeRequest('self')).toBe(true);
    expect(isMemberModeRequest(' SELF ')).toBe(true);
    expect(isMemberModeRequest(undefined)).toBe(false);
    expect(isMemberModeRequest('')).toBe(false);
    expect(isMemberModeRequest('member:12')).toBe(false);
    expect(isMemberModeRequest('12')).toBe(false);
    expect(memberModeUnavailableBody().code).toBe('member_mode_unavailable');
  });

  it('the Members App proxy forwards the header', () => {
    const proxy = read('apps/member/src/app/api/proxy/[...path]/route.ts');
    expect(proxy).toContain(`'${MEMBER_MODE_HEADER}'`);
  });

  it('the Members App keeps the mode in memory only', () => {
    const lib = read('apps/member/src/lib/memberMode.ts');
    expect(lib).toContain(`'${MEMBER_MODE_HEADER}'`);
    expect(lib).not.toMatch(/sessionStorage|localStorage|document\.cookie/);
  });
});
