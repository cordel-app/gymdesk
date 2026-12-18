'use client';

import type { CSSProperties, ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { memberTheme } from '@/lib/memberChrome';
import { CommunicationIcon, isCommunicationIconId } from '@/components/communicationIcons';
import { isStaffBookingAlert } from '@/lib/alertEventLink';

/**
 * #4536 stage 2: how a Staff alert reads, drawn the same way wherever the
 * Members App shows one — the Alerts page and the Home page's Alerts card.
 * Until then only the Alerts page drew a Staff booking alert as a message from
 * the staff member (#4602); the Home card printed every alert as a warning
 * with the type's bare label, so the alert a member saw first named nobody,
 * had no calendar icon and opened no event.
 *
 * Presentation only: the category, the sender and the icon are the API's
 * (`GET /me/notifications`, `api/staff-booking-alerts.ts`).
 */
export interface StaffAlertSource {
  type: string;
  payload?: { title?: unknown; sender_first_name?: unknown; icon?: unknown; [key: string]: unknown } | null;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/**
 * The alert's label: *Message from {name}* for a staff message or a Staff
 * booking alert whose payload names who acted, else the type's own label.
 */
export function AlertTypeLabel({ alert }: { alert: StaffAlertSource }): ReactNode {
  const t = useTranslations('notifications');
  const name = text(alert.payload?.sender_first_name);
  if ((alert.type === 'staff_message' || isStaffBookingAlert(alert.type)) && name) {
    return t.rich('type_staff_message_from', {
      name,
      // The sender's first name is highlighted (#2452 follow-up).
      nameTag: (chunks) => <strong style={styles.senderName}>{chunks}</strong>,
    });
  }
  const key = `type_${alert.type}` as any;
  try { return t(key); } catch { return alert.type; }
}

/**
 * The line under the label. A Staff booking alert (#4602) is its calendar
 * icon and the sentence of what staff did with the event's name
 * (`title_<type>`, or `title_<type>_anon` when the payload names nobody); a
 * staff message with an icon (#3563) is that icon and its title; any other
 * alert is its title, or nothing.
 */
export function AlertTitleLine({ alert }: { alert: StaffAlertSource }): ReactNode {
  const t = useTranslations('notifications');
  const title = text(alert.payload?.title);
  const icon = alert.payload?.icon;
  if (isStaffBookingAlert(alert.type)) {
    const name = text(alert.payload?.sender_first_name);
    const sentence = name
      ? t(`title_${alert.type}` as any, { name, event: title })
      : t(`title_${alert.type}_anon` as any, { event: title });
    return (
      <div style={styles.titleWithIcon}>
        {isCommunicationIconId(icon) && (
          <span style={styles.titleIcon} data-alert-message-icon={icon}><CommunicationIcon id={icon} size={20} /></span>
        )}
        <div style={styles.title}>{sentence}</div>
      </div>
    );
  }
  if (!title) return null;
  if (alert.type === 'staff_message' && isCommunicationIconId(icon)) {
    // #3563: the communication's icon, left of the title, in the message
    // text's own colour, with no background of its own.
    return (
      <div style={styles.titleWithIcon}>
        <span style={styles.titleIcon} data-alert-message-icon={icon}><CommunicationIcon id={icon} size={20} /></span>
        <div style={styles.title}>{title}</div>
      </div>
    );
  }
  return <div style={styles.title}>{title}</div>;
}

const styles: Record<string, CSSProperties> = {
  senderName: { fontWeight: 800, color: memberTheme.text },
  title: { fontSize: 15, fontWeight: 600, color: memberTheme.text },
  titleWithIcon: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 },
  titleIcon: { display: 'inline-flex', color: memberTheme.text, flexShrink: 0 },
};
