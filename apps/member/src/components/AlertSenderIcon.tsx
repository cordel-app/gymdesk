'use client';

import { MemberAvatar } from '@/components/MemberAvatar';
import { memberTheme } from '@/lib/memberChrome';

/** #3803: one size for the staff thumbnail and the system cog, so both align. */
export const ALERT_SENDER_ICON_SIZE = 36;

export interface AlertSender {
  first_name: string | null;
  image_url: string | null;
  image_thumbnail_url: string | null;
}

/**
 * #3803: who an alert is from, drawn left of it. A staff-sent alert shows the
 * sender's circular thumbnail (the app's one avatar, `MemberAvatar`, whose
 * initials circle is the standard fallback when the sender has no image); an
 * alert the platform raised shows a solid cog in the theme's accent colour,
 * with no background. Presentation only: the category and the sender are the
 * API's (`GET /me/notifications`).
 */
export function AlertSenderIcon({ category, sender }: { category: 'staff' | 'auto'; sender: AlertSender | null }) {
  if (category === 'staff') {
    return (
      <MemberAvatar
        member={{ name: sender?.first_name ?? null, image_url: sender?.image_url ?? null, image_thumbnail_url: sender?.image_thumbnail_url ?? null }}
        size={ALERT_SENDER_ICON_SIZE}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      data-alert-icon="system"
      style={{
        width: ALERT_SENDER_ICON_SIZE, height: ALERT_SENDER_ICON_SIZE, flexShrink: 0,
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        color: memberTheme.primaryButton, background: 'transparent',
      }}
    >
      <svg width={ALERT_SENDER_ICON_SIZE * 0.78} height={ALERT_SENDER_ICON_SIZE * 0.78} viewBox="0 0 24 24" fill="currentColor" focusable="false">
        <path d="M19.14 12.94c.04-.31.06-.62.06-.94s-.02-.63-.06-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96a7.03 7.03 0 0 0-1.62-.94l-.36-2.54a.48.48 0 0 0-.48-.41h-3.84a.48.48 0 0 0-.48.41l-.36 2.54c-.59.24-1.13.56-1.62.94l-2.39-.96a.49.49 0 0 0-.59.22L2.71 8.87a.48.48 0 0 0 .12.61l2.03 1.58c-.04.31-.06.63-.06.94s.02.63.06.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.48-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.49.49 0 0 0-.12-.61l-2.03-1.58ZM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2Z" />
      </svg>
    </span>
  );
}
