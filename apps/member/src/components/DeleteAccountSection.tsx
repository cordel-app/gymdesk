'use client';

import { useState, type CSSProperties } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useAuth } from '@clerk/nextjs';
import { useApiClient } from '@/lib/apiClient';
import { unregisterPushToken } from '@/lib/nativePush';
import { signInPath } from '@/lib/memberUserMenu';
import { ACCOUNT_DELETION_PATH, accountDeletionErrorKey, isDeletionConfirmed } from '@/lib/accountDeletion';
import {
  destructiveButtonStyle, inputStyle, memberTheme, secondaryButtonStyle, sectionCardStyle,
} from '@/lib/memberChrome';
import { MemberDialog } from '@/components/MemberDialog';

/**
 * #4342 — the Profile page's *Delete account* section and its confirmation.
 *
 * Nothing is deleted before the member types the confirmation word and accepts.
 * The order is the Log out sequence's (#1282): the device's push token goes
 * first, while the session can still authenticate the removal; then the API
 * deletes the login (`DELETE /me/account`); then the session is signed out and
 * the app lands on the sign-in page.
 */
export function DeleteAccountSection() {
  const t = useTranslations('profile');
  const locale = useLocale();
  const { signOut } = useAuth();
  const { apiFetch } = useApiClient();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const word = t('delete_account_confirm_word');
  const confirmed = isDeletionConfirmed(typed, word);

  function close() {
    if (busy) return;
    setOpen(false);
    setTyped('');
    setError(null);
  }

  async function deleteAccount() {
    setBusy(true);
    setError(null);
    try {
      await unregisterPushToken(apiFetch).catch(() => false);
      await apiFetch(ACCOUNT_DELETION_PATH, { method: 'DELETE' });
    } catch (err: any) {
      setError(t(accountDeletionErrorKey(err)));
      setBusy(false);
      return;
    }
    await signOut(() => window.location.replace(signInPath(locale))).catch(() => {
      window.location.replace(signInPath(locale));
    });
  }

  return (
    <div style={styles.card}>
      <p style={styles.label}>{t('delete_account_title')}</p>
      <p style={styles.text}>{t('delete_account_description')}</p>
      <button type="button" style={styles.openButton} onClick={() => setOpen(true)}>
        {t('delete_account_button')}
      </button>

      {open && (
        <MemberDialog
          labelledBy="delete-account-title"
          title={t('delete_account_confirm_title')}
          onClose={close}
          actions={(
            <>
              <button type="button" style={{ ...styles.dialogButton, ...secondaryButtonStyle }} onClick={close} disabled={busy}>
                {t('delete_account_cancel')}
              </button>
              <button
                type="button"
                style={{ ...styles.dialogButton, ...destructiveButtonStyle, ...(!confirmed || busy ? { opacity: 0.6 } : null) }}
                onClick={deleteAccount}
                disabled={!confirmed || busy}
              >
                {busy ? t('delete_account_deleting') : t('delete_account_confirm')}
              </button>
            </>
          )}
        >
          <p style={styles.text}>{t('delete_account_confirm_body')}</p>
          <p style={styles.text}>{t('delete_account_retention')}</p>
          <label style={styles.inputLabel} htmlFor="delete-account-word">
            {t('delete_account_type_word', { word })}
          </label>
          <input
            id="delete-account-word"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            disabled={busy}
            autoComplete="off"
            autoCapitalize="characters"
            style={styles.input}
          />
          {error && <p style={styles.error} role="alert">{error}</p>}
        </MemberDialog>
      )}
    </div>
  );
}

const styles: Record<string, CSSProperties> = {
  card: { ...sectionCardStyle, padding: '12px 18px 16px', marginTop: 16 },
  label: { margin: 0, fontSize: 12, color: memberTheme.textMuted, fontWeight: 500, textTransform: 'uppercase', letterSpacing: '0.04em' },
  text: { margin: '8px 0 0', fontSize: 14, color: memberTheme.text },
  openButton: { ...destructiveButtonStyle, marginTop: 12, padding: '10px 14px', fontSize: 14, fontWeight: 600, fontFamily: 'inherit' },
  dialogButton: { flex: 1, padding: '10px 14px', fontSize: 14, fontWeight: 600, fontFamily: 'inherit' },
  inputLabel: { display: 'block', margin: '12px 0 0', fontSize: 13, color: memberTheme.textMuted },
  input: { ...inputStyle, display: 'block', width: '100%', padding: '10px 12px', fontSize: 16, marginTop: 6, boxSizing: 'border-box' },
  error: { margin: '8px 0 0', fontSize: 13, color: memberTheme.statusError },
};
