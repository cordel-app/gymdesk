'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { memberImagePreviewSrc } from '@/components/MemberImageField';
import { overlayStyle, modalStyle } from '@/components/ui';
import {
  bodyTextColor, modalActionsRowStyle, mutedTextColor, secondaryBtnStyle, secondaryTextColor,
} from '@/components/formChrome';
import { SAFE_IMAGE_SRC } from '@/lib/exerciseImageUpload';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { memberProfileCardItems, type MemberProfileCardIcon, type MemberProfileCardMember } from './memberProfileCard';

/** The master's own size (#1449), and the largest the photo is drawn at. */
const PHOTO_SIZE = 1080;

/** Solid 24 × 24 glyphs, painted in `currentColor`; `evenodd` cuts their holes. */
const ICON_PATHS: Record<MemberProfileCardIcon, string> = {
  email: 'M4 4h16a2 2 0 0 1 2 2v.6l-10 6.2L2 6.6V6a2 2 0 0 1 2-2zM2 8.9V18a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8.9l-10 6.2z',
  phone: 'M6.6 10.8a15.2 15.2 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1.02z',
  birthday: 'M7 2h2v2h6V2h2v2h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2zM5 9v11h14V9zM7 11h5v5H7z',
  gender: 'M12 2a5 5 0 1 1 0 10 5 5 0 0 1 0-10zM2.5 21c0-4 4.2-7 9.5-7s9.5 3 9.5 7v1h-19z',
  address: 'M12 2a7 7 0 0 1 7 7c0 5.2-7 13-7 13S5 14.2 5 9a7 7 0 0 1 7-7zM12 6.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z',
  emergency: 'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM10 7v3H7v4h3v3h4v-3h3v-4h-3V7z',
  document: 'M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM8.5 7.5a2.25 2.25 0 1 0 0 4.5 2.25 2.25 0 0 0 0-4.5zM4.5 16.5h8c0-2-1.8-3.2-4-3.2s-4 1.2-4 3.2zM14.5 8.5v2h5v-2zM14.5 13v2h5v-2z',
};

/**
 * #4856 — the modal a thumbnail of the Members table opens: the Member's name,
 * their photo as a square of up to 1080 × 1080 (the master, never the
 * thumbnail) and their key facts, each after a solid icon in the Theme's Link
 * colour, the accent every Theme picks to read on a card.
 *
 * Read-only, and drawn from the row the list already holds: no request, and
 * nothing of the table changes under it. Only the middle scrolls, so the name
 * and Close stay in view however tall the photo is.
 */
export function MemberProfileModal({ member, onClose }: { member: MemberProfileCardMember; onClose: () => void }) {
  const t = useTranslations('members');
  const gymFormat = useGymFormatSettings();
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // The focus enters the dialog and goes back to the thumbnail that opened it.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCloseRef.current(); };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      opener?.focus?.({ preventScroll: true });
    };
  }, []);

  const src = memberImagePreviewSrc(member.image_url, member.modified_at);
  const [broken, setBroken] = useState(false);
  useEffect(() => { setBroken(false); }, [src]);

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label={member.name} style={dialogStyle} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ margin: '0 0 16px', color: bodyTextColor, overflowWrap: 'anywhere', flexShrink: 0 }}>{member.name}</h2>
        <div style={bodyStyle}>
          {src && SAFE_IMAGE_SRC.test(src) && !broken ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={src} alt={member.name} width={PHOTO_SIZE} height={PHOTO_SIZE} onError={() => setBroken(true)} style={photoStyle} />
          ) : (
            <div role="img" aria-label={t('image_none')} style={noPhotoStyle}>{t('image_none')}</div>
          )}
          <ul style={listStyle}>
            {memberProfileCardItems(member, { t: (key) => t(key as any), gymFormat }).map((item) => (
              <li key={item.icon} style={itemStyle}>
                <span style={iconStyle}>
                  <svg
                    data-member-profile-icon={item.icon} width="22" height="22" viewBox="0 0 24 24"
                    fill="currentColor" fillRule="evenodd" aria-hidden="true" focusable="false" style={{ display: 'block' }}
                  >
                    <path d={ICON_PATHS[item.icon]} />
                  </svg>
                </span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize: 12.5, fontWeight: 600, color: secondaryTextColor }}>{t(item.labelKey as any)}</div>
                  <div style={{ fontSize: 15, color: bodyTextColor, overflowWrap: 'anywhere' }}>{item.value ?? '—'}</div>
                </div>
              </li>
            ))}
          </ul>
        </div>
        <div style={{ ...modalActionsRowStyle, justifyContent: 'flex-end', flexShrink: 0 }}>
          <button ref={closeRef} type="button" onClick={onClose} style={secondaryBtnStyle}>{t('close')}</button>
        </div>
      </div>
    </div>
  );
}

// As wide as the photo at its full size plus the dialog's own padding (32 a side).
const dialogStyle: React.CSSProperties = {
  ...modalStyle,
  boxSizing: 'border-box', width: PHOTO_SIZE + 64, maxWidth: '94vw', maxHeight: '92vh',
  display: 'flex', flexDirection: 'column',
};
const bodyStyle: React.CSSProperties = { flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain' };
const squareStyle: React.CSSProperties = {
  width: '100%', maxWidth: PHOTO_SIZE, aspectRatio: '1 / 1', margin: '0 auto', borderRadius: 'var(--gd-card-radius, 8px)',
};
const photoStyle: React.CSSProperties = { ...squareStyle, display: 'block', height: 'auto', objectFit: 'cover' };
const noPhotoStyle: React.CSSProperties = {
  ...squareStyle, display: 'flex', alignItems: 'center', justifyContent: 'center',
  background: 'var(--gd-app-bg, #fafafa)', color: mutedTextColor, fontSize: 14,
};
const listStyle: React.CSSProperties = {
  listStyle: 'none', margin: '20px auto 0', padding: 0, maxWidth: PHOTO_SIZE,
  display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(260px, 100%), 1fr))', gap: 16,
};
const itemStyle: React.CSSProperties = { display: 'flex', alignItems: 'flex-start', gap: 12 };
const iconStyle: React.CSSProperties = { color: 'var(--gd-link, #6c63ff)', flexShrink: 0, paddingTop: 2 };
