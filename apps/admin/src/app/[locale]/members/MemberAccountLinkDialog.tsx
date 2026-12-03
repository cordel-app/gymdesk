'use client';

// #3859 — Create Clerk Account Link, for a Member whose email already has a Clerk account.
//
// Gymdesk sends no email (the ticket's option 2): the confirmation names the Member and
// the email the link must be sent to, Cancel sends and changes nothing, and Confirm asks
// the API for a link, which is shown once for staff to copy and send themselves. The
// link's rules (single use, expiry, verified email) are the API's; this only draws them.

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { useToast } from '@/components/Toast';
import { formControlStyle, secondaryBtnSmall } from '@/components/formChrome';
import { useApiClient } from '@/lib/apiClient';
import { formatGymDateTime } from '@/lib/gymFormat';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';

interface CreatedLink {
  url: string;
  email: string;
  expires_at: string;
}

export function MemberAccountLinkDialog({ member, again, onClose, onCreated }: {
  member: { id: number; name: string; email: string } | null;
  /** A link was created before: earlier links stop working when this one is made. */
  again: boolean;
  onClose: () => void;
  onCreated: () => void;
}) {
  const t = useTranslations('members');
  const { apiFetch } = useApiClient();
  const { toast } = useToast();
  const gymFmt = useGymFormatSettings();
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<CreatedLink | null>(null);

  function close() {
    setCreated(null);
    onClose();
  }

  async function create() {
    if (!member) return;
    setBusy(true);
    try {
      const link = await apiFetch<CreatedLink>(`/members/${member.id}/account-link`, { method: 'POST' });
      setCreated(link);
      onCreated();
    } catch (err: any) {
      toast(err.message ?? t('error_generic'), 'error');
      onClose();
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.url);
      toast(t('account_link_copied'), 'success');
    } catch { /* clipboard unavailable: the link is on screen, selectable */ }
  }

  if (created) {
    return (
      <ConfirmDialog
        open
        title={t('account_link_created_title')}
        message={t('account_link_created_message', {
          email: created.email,
          expires: formatGymDateTime(created.expires_at, gymFmt),
        })}
        details={(
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <input
              style={formControlStyle}
              readOnly
              value={created.url}
              aria-label={t('account_link_created_title')}
              onFocus={(e) => e.currentTarget.select()}
            />
            <div>
              <button type="button" style={secondaryBtnSmall} onClick={copy}>{t('account_link_copy')}</button>
            </div>
          </div>
        )}
        cancelLabel={t('account_link_close')}
        onCancel={close}
      />
    );
  }

  return (
    <ConfirmDialog
      open={member !== null}
      tone="primary"
      title={t('account_link_confirm_title')}
      message={t('account_link_confirm_message', { name: member?.name ?? '' })}
      details={member ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 14 }}>
          <span>{t('account_link_confirm_member', { name: member.name })}</span>
          <strong>{t('account_link_confirm_email', { email: member.email })}</strong>
          {again && <span>{t('account_link_confirm_again')}</span>}
        </div>
      ) : null}
      confirmLabel={t('account_link_confirm')}
      cancelLabel={t('cancel')}
      busy={busy}
      onConfirm={create}
      onCancel={close}
    />
  );
}
