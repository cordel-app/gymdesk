import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  afterInviteAttempt,
  creationSaveMode,
  inviteConfirmationKeys,
  inviteRequestPath,
  showSendInvite,
  type CreatedMember,
} from '@/app/[locale]/members/memberInviteFlow';

// #3954 — saving a new Member sends no invitation: the Add form stays open and
// offers Send Invite once, and every invitation send (that button, and the ⋮
// menu's Invite and Resend) is confirmed against the Member's saved email first.

const pageSrc = readFileSync(join(__dirname, '..', 'app', '[locale]', 'members', 'page.tsx'), 'utf-8');
const LOCALES_DIR = join(__dirname, '..', '..', 'locales', 'base');
const members = (code: string): Record<string, string> =>
  JSON.parse(readFileSync(join(LOCALES_DIR, `${code}.json`), 'utf-8')).members;

const saved: CreatedMember = { id: 7, name: 'Ana', email: 'ana@example.test', inviteSent: false };

describe('the post-save creation state (#3954)', () => {
  it('offers Send Invite only after the first Save, and only until it has been sent', () => {
    expect(showSendInvite(null)).toBe(false);
    expect(showSendInvite(saved)).toBe(true);
    expect(showSendInvite({ ...saved, inviteSent: true })).toBe(false);
  });

  it('a second Save updates the saved Member instead of creating another', () => {
    expect(creationSaveMode(null)).toBe('create');
    expect(creationSaveMode(saved)).toBe('update');
  });

  it('a successful send hides the action for good; a failed one leaves it for a retry', () => {
    expect(showSendInvite(afterInviteAttempt(saved, 7, true))).toBe(false);
    expect(showSendInvite(afterInviteAttempt(saved, 7, false))).toBe(true);
    // An invitation sent for another Member (from the ⋮ menu) does not touch the open form.
    expect(afterInviteAttempt(saved, 99, true)).toEqual(saved);
    expect(afterInviteAttempt(null, 7, true)).toBeNull();
  });

  it('the page keeps the form open after Save and shows the button beside Save and Cancel', () => {
    // Save no longer closes the form on success; only a failed image upload still does.
    expect(pageSrc).toContain('setCreated({');
    expect(pageSrc).toMatch(/created && showSendInvite\(created\) && \(\s*<button onClick=\{\(\) => requestInvite\('invite', created\.id\)\}/);
    // Saving sends nothing: the creation handler calls no invitation route.
    const handleAdd = pageSrc.slice(pageSrc.indexOf('async function handleAdd()'), pageSrc.indexOf('function guardUnsaved('));
    expect(handleAdd).not.toMatch(/\/invite|inviteRequestPath/);
    // Cancel leaves the form; it deletes nothing.
    const closeModal = pageSrc.slice(pageSrc.indexOf('function closeModal()'), pageSrc.indexOf('async function handleAdd()'));
    expect(closeModal).not.toContain('DELETE');
    expect(closeModal).toContain('setCreated(null)');
  });

  it('the Edit form of an existing Member never offers the first-invite button', () => {
    expect(pageSrc.match(/showSendInvite\(/g)?.length).toBe(1);
    expect(pageSrc.match(/t\('members\.send_invite'\)/g)?.length).toBe(1);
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
        'created_invite_hint', 'created_invite_sent', 'invite_confirm_recipient']) {
        expect(m[key], `${code}.members.${key}`).toBeTruthy();
      }
      expect(m[invite.message]).toContain('{name}');
      expect(m[resend.message]).toContain('{name}');
      expect(m.created_invite_hint).toContain('{email}');
    }
    // A resend says the new invitation goes to the currently saved email.
    expect(members('en').invite_confirm_resend_message).toMatch(/currently saved/);
  });
});
