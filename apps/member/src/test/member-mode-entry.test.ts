// #4328: only a positive server confirmation of the linked member enters Member
// mode, and the Support bar's button is enabled only when the API says the
// account is a member of the current gym.
import { describe, expect, it } from 'vitest';
import { enterMemberModeOutcome, memberModeButtonEnabled, readMemberModeEligibility } from '../lib/memberMode';

describe('enterMemberModeOutcome (#4328)', () => {
  it('enters only on a successful answer naming the member', () => {
    expect(enterMemberModeOutcome(200, { id: 12, name: 'Own' })).toBe('entered');
  });

  it('a successful answer that names no member enters nothing', () => {
    expect(enterMemberModeOutcome(200, null)).toBe('error');
    expect(enterMemberModeOutcome(200, {})).toBe('error');
    expect(enterMemberModeOutcome(204, null)).toBe('error');
  });

  it('the not-linked refusal keeps Support Mode', () => {
    expect(enterMemberModeOutcome(403, { code: 'member_mode_unavailable' })).toBe('unavailable');
  });

  it('a generic or revoked 403, a 503 maintenance, 401, 429, 5xx and no answer never enter', () => {
    expect(enterMemberModeOutcome(403, { error: 'Forbidden' })).toBe('error');
    expect(enterMemberModeOutcome(403, { code: 'member_access_revoked' })).toBe('error');
    expect(enterMemberModeOutcome(503, { code: 'gym_maintenance' })).toBe('error');
    expect(enterMemberModeOutcome(401, null)).toBe('error');
    expect(enterMemberModeOutcome(429, null)).toBe('error');
    expect(enterMemberModeOutcome(500, null)).toBe('error');
    expect(enterMemberModeOutcome(null, null)).toBe('error');
  });
});

describe('Member mode eligibility (#4328)', () => {
  it('reads only a successful boolean answer', () => {
    expect(readMemberModeEligibility(200, { eligible: true })).toBe(true);
    expect(readMemberModeEligibility(200, { eligible: false })).toBe(false);
    expect(readMemberModeEligibility(200, {})).toBeNull();
    expect(readMemberModeEligibility(403, { eligible: true })).toBeNull();
    expect(readMemberModeEligibility(500, null)).toBeNull();
    expect(readMemberModeEligibility(null, null)).toBeNull();
  });

  it('enables the button only when eligible and not already switching', () => {
    expect(memberModeButtonEnabled(true, false)).toBe(true);
    expect(memberModeButtonEnabled(true, true)).toBe(false);
    expect(memberModeButtonEnabled(false, false)).toBe(false);
    expect(memberModeButtonEnabled(null, false)).toBe(false);
  });
});
