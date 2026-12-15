import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  inviteConfirmationKeys,
  inviteRequestPath,
  showProfileSendInvite,
} from '@/app/[locale]/members/memberInviteFlow';

// #3954 — saving a new Member sends no invitation, and every invitation send is
// confirmed against the Member's saved email first. #3980 — Save closes the Add
// form and opens the new Member alone, on its Profile in Edit mode; Send Invite
// lives in the Profile's Account section, in both modes, while not yet invited.

const pageSrc = readFileSync(join(__dirname, '..', 'app', '[locale]', 'members', 'page.tsx'), 'utf-8');
const LOCALES_DIR = join(__dirname, '..', '..', 'locales', 'base');
const members = (code: string): Record<string, string> =>
  JSON.parse(readFileSync(join(LOCALES_DIR, `${code}.json`), 'utf-8')).members;

const rowSrc = readFileSync(join(__dirname, '..', 'app', '[locale]', 'members', 'MemberExpandedRow.tsx'), 'utf-8');
const layoutSrc = readFileSync(join(__dirname, '..', 'app', '[locale]', 'members', 'MemberProfileLayout.tsx'), 'utf-8');
const editSrc = readFileSync(join(__dirname, '..', 'app', '[locale]', 'members', 'MemberEditForm.tsx'), 'utf-8');

describe('after saving a new Member (#3980)', () => {
  const handleAdd = pageSrc.slice(pageSrc.indexOf('async function handleAdd()'), pageSrc.indexOf('function guardUnsaved('));

  it('closes the Add card and opens the new Member alone, on its Profile in Edit mode', () => {
    expect(handleAdd).toContain('closeModal();');
    expect(handleAdd).toContain('await startEdit(row, { only: true });');
    // `only` collapses every other expanded card; startEdit selects the Profile tab.
    const startEdit = pageSrc.slice(pageSrc.indexOf('async function startEdit('), pageSrc.indexOf('function cancelEdit()'));
    expect(startEdit).toContain('new Set(opts.only ? [] : prev)');
    expect(startEdit).toContain("selectTab(m.id, 'profile')");
    // No post-save state is left on the Add form.
    expect(pageSrc).not.toMatch(/setCreated|showSendInvite\(|creationSaveMode/);
  });

  it('saving sends no invitation', () => {
    expect(handleAdd).not.toMatch(/\/invite|inviteRequestPath|requestInvite/);
    const closeModal = pageSrc.slice(pageSrc.indexOf('function closeModal()'), pageSrc.indexOf('async function handleAdd()'));
    expect(closeModal).not.toContain('DELETE');
  });
});

describe('the Profile shows the email read-only in both modes (#3980)', () => {
  it('is drawn by the shared layout as a value, never an input', () => {
    expect(layoutSrc).toMatch(/field\.key === 'last_name' && email && \(/);
    const block = layoutSrc.slice(layoutSrc.indexOf("field.key === 'last_name' && email"), layoutSrc.indexOf('</React.Fragment>'));
    expect(block).not.toContain('<input');
    expect(block).toContain('{email.value}');
  });

  it('both halves hand it the saved email', () => {
    expect(rowSrc).toContain("email={member.email ? { label: t('members.label_email_readonly'), value: member.email } : null}");
    expect(editSrc).toContain("email={email ? { label: t('label_email_readonly'), value: email } : null}");
    expect(pageSrc).toContain('email={m.email}');
    for (const code of ['en', 'es', 'ca']) expect(members(code).label_email_readonly).toBeTruthy();
  });
});

describe('Send Invite in the Profile (#3980)', () => {
  it('is offered only while the Member has not been invited', () => {
    expect(showProfileSendInvite('not_invited')).toBe(true);
    for (const s of ['invitation_pending', 'linked', 'account_exists', 'unknown', null, undefined]) {
      expect(showProfileSendInvite(s)).toBe(false);
    }
  });

  it('sits in the Account section, which renders in both modes, and goes through the confirmation', () => {
    const account = rowSrc.slice(rowSrc.indexOf("t('members.section_account')"), rowSrc.indexOf('member-payment-token'));
    expect(account).toContain('onSendInvite && showProfileSendInvite(clerkStatus?.invitation_state)');
    expect(account).not.toMatch(/\{!editing &&/);
    // The click opens #3954's confirmation; nothing is sent on a mode switch.
    expect(pageSrc).toContain('onSendInvite={canWrite ? () => handleInvite(m.id) : undefined}');
    expect(rowSrc).not.toMatch(/\/invite/);
  });
});

describe('the recipient confirmation (#3954)', () => {
  it('sends through the existing invitation routes', () => {
    expect(inviteRequestPath({ kind: 'invite', memberId: 7 })).toBe('/members/7/invite');
    expect(inviteRequestPath({ kind: 'resend', memberId: 7 })).toBe('/members/7/reinvite');
  });

  it('Invite and Resend open the confirmation and send nothing on the click', () => {
    expect(pageSrc).toContain("const handleInvite = (id: number) => requestInvite('invite', id);");
    expect(pageSrc).toContain("const handleReinvite = (id: number) => requestInvite('resend', id);");
    const request = pageSrc.slice(pageSrc.indexOf('async function requestInvite('), pageSrc.indexOf('const handleInvite ='));
    expect(request).not.toContain("method: 'POST'");
    // The recipient is the Member's saved email, read when the dialog opens.
    expect(request).toContain('apiFetch<{ id: number; name: string; email: string }>(`/members/${id}`)');
    // The only POST to an invitation route is the confirmed one.
    expect(pageSrc.match(/apiFetch\(inviteRequestPath\(invite\), \{ method: 'POST' \}\)/g)?.length).toBe(1);
    expect(pageSrc).not.toMatch(/apiFetch\(`\/members\/\$\{id\}\/(re)?invite`/);
    expect(pageSrc).toContain('onConfirm={sendConfirmedInvite}');
    expect(pageSrc).toContain('onCancel={() => setPendingInvite(null)}');
    expect(pageSrc).toContain('{pendingInvite.email}');
  });

  it('has its own wording for a first invitation and for a resend, in every language', () => {
    const invite = inviteConfirmationKeys('invite');
    const resend = inviteConfirmationKeys('resend');
    expect(invite.toast).toBe('toast_invited');
    expect(resend.toast).toBe('toast_reinvited');
    for (const code of ['en', 'es', 'ca']) {
      const m = members(code);
      for (const key of [...Object.values(invite), ...Object.values(resend), 'send_invite', 'save', 'toast_created',
        'invite_confirm_recipient']) {
        expect(m[key], `${code}.members.${key}`).toBeTruthy();
      }
      expect(m[invite.message]).toContain('{name}');
      expect(m[resend.message]).toContain('{name}');
    }
    // A resend says the new invitation goes to the currently saved email.
    expect(members('en').invite_confirm_resend_message).toMatch(/currently saved/);
  });
});
