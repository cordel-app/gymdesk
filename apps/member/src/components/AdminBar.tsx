'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApp } from '@/context/AppContext';
import { useImpersonation } from '@/context/ImpersonationContext';
import { secondaryButtonStyle, withSafeArea } from '@/lib/memberChrome';
import { memberModeButtonEnabled } from '@/lib/memberMode';
import { ImpersonationBanner } from './ImpersonationBanner';
import { LogoutConfirmDialog } from './LogoutConfirmDialog';
import { MemberImpersonationDialog } from './MemberImpersonationDialog';
import { MemberDialog } from './MemberDialog';

/**
 * #983 — the one surface in this app that deliberately does **not** follow the
 * gym's Theme, with `ImpersonationBanner` beside it. It tells a superadmin
 * which account they are looking at, so its colours are the platform's and are
 * fixed: a Theme able to repaint it could make the bar disappear into the page
 * the gym designed, and the member whose account is open would be the only clue
 * left. Every member-facing surface reads `lib/memberChrome.ts` instead.
 */
const barButtonStyle = {
  padding: '4px 12px', fontSize: 12, fontWeight: 600, borderRadius: 4, cursor: 'pointer',
  background: 'rgba(255,255,255,0.12)', border: '1px solid rgba(255,255,255,0.3)',
  color: '#fff',
} as const;

export function AdminBar() {
  const t = useTranslations('impersonation');
  const tNav = useTranslations('nav');
  const { isSuperadmin, memberMode, memberModeEligible, enterMemberMode, exitMemberMode } = useApp();
  const { isImpersonating } = useImpersonation();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  // #4291: the refusal (or failure) of a switch to Member mode, explained in a dialog.
  const [memberModeRefusal, setMemberModeRefusal] = useState<'unavailable' | 'error' | null>(null);
  const [switching, setSwitching] = useState(false);

  // #4328: offered only when the API says this account is a live member of the
  // current gym; disabled while that is loading or cannot be determined.
  const memberModeEnabled = memberModeButtonEnabled(memberModeEligible, switching);
  const memberModeTitle = memberModeEligible === true
    ? undefined
    : t(memberModeEligible === false ? 'member_mode_not_eligible' : 'member_mode_checking');

  async function switchToMemberMode() {
    if (!memberModeEnabled) return;
    setSwitching(true);
    const outcome = await enterMemberMode();
    setSwitching(false);
    if (outcome !== 'entered') setMemberModeRefusal(outcome);
  }

  // Only render anything for superadmins
  if (!isSuperadmin) return null;

  if (isImpersonating) {
    return <ImpersonationBanner />;
  }

  return (
    <>
      <div style={{
        background: '#1e293b',
        color: '#fff',
        // #1294: in the native shell this is the top of the screen, under the status
        // bar (clock, Wi-Fi). The inset is the bar's own padding so its colour fills
        // that strip; `env()` is 0px on the web. `TopBar` skips its own top inset
        // for a superadmin, because this bar is above it.
        paddingTop: withSafeArea(8, 'top'),
        paddingBottom: 8,
        paddingLeft: withSafeArea(16, 'left'),
        paddingRight: withSafeArea(16, 'right'),
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'flex-end',
        gap: 12,
        fontSize: 13,
      }}>
        {memberMode ? (
          <>
            <span style={{ color: 'rgba(255,255,255,0.7)', fontSize: 12 }}>{t('member_mode_label')}</span>
            <button onClick={exitMemberMode} style={barButtonStyle}>
              {t('button_support_mode')}
            </button>
          </>
        ) : (
          <>
            <span style={{ color: 'rgba(255,255,255,0.5)', fontSize: 12 }}>{t('home_prompt_title')}</span>
            <button onClick={() => setDialogOpen(true)} style={barButtonStyle}>
              {t('button_impersonate')}
            </button>
            <button
              onClick={switchToMemberMode}
              disabled={!memberModeEnabled}
              aria-disabled={!memberModeEnabled}
              title={memberModeTitle}
              style={{ ...barButtonStyle, opacity: memberModeEnabled ? 1 : 0.5, cursor: memberModeEnabled ? 'pointer' : 'not-allowed' }}
            >
              {t('button_member_mode')}
            </button>
          </>
        )}
        <button
          onClick={() => setLogoutOpen(true)}
          style={{
            padding: '4px 12px', fontSize: 12, fontWeight: 600, borderRadius: 4, cursor: 'pointer',
            background: 'transparent', border: '1px solid rgba(255,255,255,0.3)',
            color: '#fff',
          }}
        >
          {tNav('logout')}
        </button>
      </div>
      {logoutOpen && <LogoutConfirmDialog onClose={() => setLogoutOpen(false)} />}
      {dialogOpen && <MemberImpersonationDialog onClose={() => setDialogOpen(false)} />}
      {memberModeRefusal && (
        <MemberDialog
          title={t('member_mode_unavailable_title')}
          labelledBy="member-mode-refusal-title"
          onClose={() => setMemberModeRefusal(null)}
          actions={(
            <button onClick={() => setMemberModeRefusal(null)} style={secondaryButtonStyle}>
              {t('close')}
            </button>
          )}
        >
          <p style={{ margin: 0 }}>
            {t(memberModeRefusal === 'unavailable' ? 'member_mode_unavailable' : 'member_mode_error')}
          </p>
        </MemberDialog>
      )}
    </>
  );
}
