import { describe, expect, it } from 'vitest';
import * as admin from '../../../apps/admin/src/lib/clerkAccountLines';
import * as member from '../../../apps/member/src/lib/clerkAccountLines';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// #1234 — Clerk Status / Clerk Invitation lines, one declaration per app.
describe.each([['admin', admin], ['member', member]])('%s clerkAccountLines', (_n, m) => {
  it('enrolled with a date', () => {
    expect(m.clerkStatusLine({ clerk_user_id: 'u', enrolled_at: '2026-10-03T10:00:00Z' }, 'en'))
      .toEqual({ key: 'clerk_status_enrolled_on', date: '03/10/2026' });
  });
  it('enrolled before the column existed has no date', () => {
    expect(m.clerkStatusLine({ clerk_user_id: 'u', enrolled_at: null }, 'en'))
      .toEqual({ key: 'clerk_status_enrolled', date: null });
  });
  it('not enrolled ignores any stored enrolled_at', () => {
    expect(m.clerkStatusLine({ clerk_user_id: null, enrolled_at: '2026-10-03T10:00:00Z' }, 'en').key)
      .toBe('clerk_status_not_enrolled');
  });
  it('invitation is pending-based, date is history', () => {
    expect(m.clerkInvitationLine({ has_pending_invitation: true, invited_at: '2026-10-01T08:00:00Z' }, 'en'))
      .toEqual({ key: 'clerk_invitation_invited_on', date: '01/10/2026' });
    expect(m.clerkInvitationLine({ has_pending_invitation: false }, 'en').key)
      .toBe('clerk_invitation_none');
  });
  // #1326: accepting or revoking clears the invitation id; invited_at keeps the history.
  it('an accepted invitation is not "None"', () => {
    expect(m.clerkInvitationLine({ has_pending_invitation: false, invited_at: '2026-10-01T08:00:00Z',
      enrolled: true, enrolled_at: '2026-10-02T08:00:00Z' }, 'en'))
      .toEqual({ key: 'clerk_invitation_accepted_on', date: '02/10/2026' });
    expect(m.clerkInvitationLine({ has_pending_invitation: false, invited_at: '2026-10-01T08:00:00Z',
      clerk_user_id: 'u' }, 'en').key).toBe('clerk_invitation_accepted');
  });
  // #2183: an existing, unlinked Clerk account is not "None".
  it('an existing unlinked account reads on Status, and the invitation as Invited (never None)', () => {
    expect(m.clerkInvitationLine({ has_pending_invitation: false, account_exists: true }, 'en').key)
      .toBe('clerk_invitation_invited');
    expect(m.clerkStatusLine({ account_exists: true, enrolled: false }, 'en').key)
      .toBe('clerk_status_account_exists');
    expect(m.clerkStatusLine({ account_exists: true, enrolled: true }, 'en').key)
      .toBe('clerk_status_enrolled');
  });
  it('a revoked invitation reads Cancelled', () => {
    expect(m.clerkInvitationLine({ has_pending_invitation: false, invited_at: '2026-10-01T08:00:00Z',
      enrolled: false }, 'en')).toEqual({ key: 'clerk_invitation_cancelled', date: null });
  });
  // #3859: an account link staff created is its own state, distinct from a Clerk invitation.
  it('an account link reads as created (with date and time), and as used once linked', () => {
    const created = m.clerkInvitationLine({ account_exists: true, enrolled: false, invited_at: '2026-10-01T08:00:00Z',
      account_link_created_at: '2026-12-03T17:45:00Z' }, 'en');
    expect(created.key).toBe('clerk_invitation_account_link_created_on');
    expect(created.date).toContain('03/12/2026');
    expect(created.date).toMatch(/\d{2}:\d{2}/);
    expect(m.clerkInvitationLine({ account_exists: true, enrolled: false }, 'en').key).toBe('clerk_invitation_invited');
    expect(m.clerkInvitationLine({ enrolled: true, enrolled_at: '2026-12-04T09:00:00Z', invited_at: '2026-10-01T08:00:00Z',
      account_link_created_at: '2026-12-03T17:45:00Z', account_link_used_at: '2026-12-04T09:00:00Z' }, 'en'))
      .toEqual({ key: 'clerk_invitation_account_link_completed_on', date: '04/12/2026' });
    // A real pending invitation is still a pending invitation.
    expect(m.clerkInvitationLine({ has_pending_invitation: true, account_link_created_at: '2026-12-03T17:45:00Z' }, 'en').key)
      .toBe('clerk_invitation_invited');
  });
  it('a pending invitation wins over history', () => {
    expect(m.clerkInvitationLine({ has_pending_invitation: true, invited_at: '2026-10-01T08:00:00Z',
      enrolled: false }, 'en').key).toBe('clerk_invitation_invited_on');
  });
});

describe('locale keys and writers', () => {
  const keys = ['label_clerk_status', 'label_clerk_invitation', 'clerk_status_enrolled_on', 'clerk_status_enrolled',
    'clerk_status_not_enrolled', 'clerk_status_account_exists', 'clerk_invitation_invited_on', 'clerk_invitation_invited', 'clerk_invitation_none', 'clerk_invitation_accepted_on',
    'clerk_invitation_accepted', 'clerk_invitation_cancelled', 'clerk_invitation_account_link_created_on',
    'clerk_invitation_account_link_created', 'clerk_invitation_account_link_completed_on', 'clerk_invitation_account_link_completed'];
  it.each(['en', 'es', 'ca'])('both apps carry the keys in %s', (l) => {
    for (const [app, ns] of [['admin', 'members'], ['member', 'profile']] as const) {
      const j = JSON.parse(readFileSync(join(__dirname, `../../../apps/${app}/locales/base/${l}.json`), 'utf8'));
      for (const k of keys) expect(j[ns][k], `${app}.${ns}.${k}`).toBeTruthy();
    }
  });
  it('invite writers stamp invited_at and the link stamps enrolled_at', () => {
    const src = (f: string) => readFileSync(join(__dirname, '..', 'api', f), 'utf8');
    expect(src('members.ts').match(/invitation_id = \?, invited_at = UTC_TIMESTAMP\(\)/g)?.length).toBe(2);
    expect(src('public-registrations.ts')).toContain('invited_at = UTC_TIMESTAMP()');
    expect(src('me.ts')).toContain('enrolled_at = COALESCE(enrolled_at, UTC_TIMESTAMP())');
    expect(readdirSync(join(__dirname, '../infra/migrations')).some((f) => f.startsWith('239_'))).toBe(true);
  });
});
