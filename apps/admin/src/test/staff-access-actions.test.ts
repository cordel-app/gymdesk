import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  STAFF_ACCESS_ACTION_LABEL_KEYS,
  afterStaffInviteAttempt,
  initialStaffAccessState,
  showFirstInvite,
  staffAccessMenu,
  type CreatedStaff,
} from '@/app/[locale]/staff/staffAccessActions';

// #3953 — a Staff record's invite and access actions live in its ⋮ menu, and the first
// invitation is offered in the creation flow right after the first Save. Saving sends nothing.

const pageSrc = readFileSync(join(__dirname, '..', 'app', '[locale]', 'staff', 'page.tsx'), 'utf-8');
const LOCALES_DIR = join(__dirname, '..', '..', 'locales', 'base');
const staff = (code: string): Record<string, string> =>
  JSON.parse(readFileSync(join(LOCALES_DIR, `${code}.json`), 'utf-8')).staff;
const slice = (from: string, to: string) => pageSrc.slice(pageSrc.indexOf(from), pageSrc.indexOf(to, pageSrc.indexOf(from)));

describe('context-menu actions follow the login state (#3953)', () => {
  it('offers Resend Invite and Revoke access while an invitation is pending', () => {
    expect(staffAccessMenu('invited').actions).toEqual(['resend', 'revoke']);
  });

  it('offers Revoke access alone once the login is active', () => {
    expect(staffAccessMenu('active').actions).toEqual(['revoke']);
    expect(staffAccessMenu('suspended').actions).toEqual(['revoke']);
  });

  it('offers Invite, and nothing to revoke, for a record with no login', () => {
    expect(staffAccessMenu('not_enrolled').actions).toEqual(['invite']);
  });

  it('offers no action while the state is being read', () => {
    expect(staffAccessMenu('checking')).toEqual({ actions: [], noticeKey: 'access_status_checking' });
  });

  it('needs no read for a record with no linked login, and reads the rest', () => {
    expect(initialStaffAccessState({ gym_membership_id: null })).toBe('not_enrolled');
    expect(initialStaffAccessState({ gym_membership_id: 5 })).toBe('checking');
    expect(initialStaffAccessState({ gym_membership_id: 5 }, { status: 'invited' })).toBe('invited');
    expect(initialStaffAccessState({ gym_membership_id: 5 }, null)).toBe('error');
    // What the API reports wins over the list row.
    expect(initialStaffAccessState({ gym_membership_id: null }, { status: 'active' })).toBe('active');
  });

  it('the menu reads the state when it opens and opens the confirmations, sending nothing itself', () => {
    expect(pageSrc.match(/<ContextMenu items=\{menuItems\} onOpen=\{\(\) => readAccess\(member\)\} \/>/g)?.length).toBe(2);
    const menu = slice('const access = staffAccessMenu(', "if (member.employment_status === 'active')");
    expect(menu).toContain('() => setRevokingAccess(member)');
    expect(menu).toContain("setInviting({ member, resend: action === 'resend'");
    expect(menu).not.toContain('apiFetch');
    expect(menu).toContain('disabled: !canWrite || accessBusy');
  });

  it('the Edit form no longer carries invite or revoke buttons', () => {
    const section = slice('function renderClerk()', '// ---- Read-only expanded view (#798) ----');
    expect(section).not.toContain('<button');
    expect(section).not.toContain('setInviting');
    expect(section).not.toContain('setRevokingAccess');
    expect(section).toContain("t('clerk_status_label')");
  });

  it('labels every action in every language', () => {
    for (const code of ['en', 'es', 'ca']) {
      const m = staff(code);
      for (const key of [...Object.values(STAFF_ACCESS_ACTION_LABEL_KEYS), 'access_status_checking', 'access_send_invite',
        'access_created_invite_hint', 'access_created_invite_sent', 'access_invite_confirm', 'access_resend_confirm', 'access_revoke_confirm']) {
        expect(m[key], `${code}.staff.${key}`).toBeTruthy();
      }
    }
  });
});

describe('the confirmations (#3953)', () => {
  it('Invite and Resend name the employee and the exact saved email, and send only on confirm', () => {
    const dialog = slice('open={!!inviting}', 'open={!!revokingAccess}');
    expect(dialog).toContain("{ name: `${inviting.member.first_name} ${inviting.member.last_name}` }");
    expect(dialog).toContain('{inviting.member.email}');
    expect(dialog).toContain('onConfirm={() => inviting && handleGrantAccess(inviting.member)}');
    expect(dialog).toContain('onCancel={() => setInviting(null)}');
    // The one POST to the access route is the confirmed one, and it names the confirmed address.
    expect(pageSrc.match(/\/access`, \{\s*method: 'POST'/g)?.length).toBe(1);
    expect(pageSrc).toContain('body: JSON.stringify({ email: member.email })');
  });

  it('Revoke access keeps its confirmation and the DELETE behind it', () => {
    expect(pageSrc).toContain("t('access_revoke_confirm'");
    expect(pageSrc).toContain('onConfirm={() => revokingAccess && handleRevokeAccess(revokingAccess)}');
    expect(pageSrc).toContain("apiFetch(`/staff/${member.id}/access`, { method: 'DELETE' })");
  });
});

describe('the first invitation in the creation flow (#3953)', () => {
  const saved: CreatedStaff = { id: 3, first_name: 'Ana', last_name: 'Ruiz', email: 'ana@gym.test', inviteSent: false };

  it('is offered only after the first Save, and only until it has been sent', () => {
    expect(showFirstInvite(null)).toBe(false);
    expect(showFirstInvite(saved)).toBe(true);
    expect(showFirstInvite(afterStaffInviteAttempt(saved, 3, true))).toBe(false);
    // A failed send leaves it for a retry; another record's invite does not touch it.
    expect(showFirstInvite(afterStaffInviteAttempt(saved, 3, false))).toBe(true);
    expect(afterStaffInviteAttempt(saved, 8, true)).toEqual(saved);
  });

  it('Save creates the record, sends nothing and keeps the creation form open', () => {
    const save = slice('async function handleSave()', 'async function handleDeactivate(');
    expect(save).toContain("apiFetch<{ id: number; first_name?: string; last_name?: string; email?: string }>('/staff', { method: 'POST'");
    expect(save).toContain('setCreated({');
    expect(save).not.toContain('/access');
    // A second Save updates the created record rather than posting another.
    expect(save).toContain("const savedId = editingId === 'new' ? created?.id ?? null : editingId;");
  });

  it('shows Send Invite beside Save and Cancel in the creation flow only', () => {
    expect(pageSrc.match(/showFirstInvite\(/g)?.length).toBe(1);
    expect(pageSrc).toContain("{editingId === 'new' && created && showFirstInvite(created) && (");
    expect(pageSrc).toContain('onClick={() => setInviting({ member: created, resend: false })}');
  });

  it('Cancel leaves the flow and deletes nothing', () => {
    const cancel = slice('function cancelEdit()', '/** #3739: a picker change');
    expect(cancel).toContain('setCreated(null)');
    expect(cancel).not.toContain('apiFetch');
  });
});
