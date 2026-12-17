'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useApp } from '@/context/AppContext';
import { useApiClient } from '@/lib/apiClient';
import { useEventFormatSettings } from '@/lib/useEventFormatSettings';
import { formatGymDateTime } from '@/lib/gymFormat';
import { memberTheme, primaryButtonStyle, secondaryButtonStyle, sectionCardStyle } from '@/lib/memberChrome';
import { CommunicationIcon, isCommunicationIconId } from '@/components/communicationIcons';
import { AlertSenderIcon, type AlertSender } from '@/components/AlertSenderIcon';
import { alertEventPath, isStaffBookingAlert } from '@/lib/alertEventLink';

interface Notification {
  id: number;
  type: string;
  /** #1391: derived by the API from the type — Staff wrote it, Auto was raised by the platform. */
  category?: 'staff' | 'auto';
  entity_type: 'session' | null;
  entity_id: number | null;
  payload: { title?: string; message?: string; reason?: string; starts_at?: string; sender_first_name?: string; [key: string]: unknown } | null;
  read_at: string | null;
  created_at: string;
  /** #3803: a staff-sent alert's sender (first name and current thumbnail); null for an Auto alert. */
  sender?: AlertSender | null;
}

function timeAgo(iso: string, locale: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/**
 * #979: the notification types that carry a second explanatory line
 * (`notifications.detail_<type>`). It is a declared list rather than a `t()`
 * fallback because next-intl has no `defaultValue` option and prints a missing
 * key verbatim (CLAUDE.md), so asking for a detail line every type does not
 * have would render `notifications.detail_booking_confirmed` on screen.
 *
 * `event_reactivated` needs one: the type label alone says the class is back,
 * and the member also has to be told their own booking still stands rather
 * than wondering whether they must book again (#979 section 6).
 *
 * #980 stage 2's two need one for the same reason, and they are two types
 * rather than one because they are two different promises: `waitlist_closed`
 * says the list itself is gone, so there is nothing to rejoin, while
 * `waitlist_removed` says this member was taken off a list that is still open
 * and can be joined again. A member told the wrong one of those either gives
 * up a place they could still have, or waits for a queue that no longer
 * exists.
 */
// #1113 §2: `booking_reminder_2h` joins them — the type label is the heading
// (*Training reminder*) and the detail is the sentence that carries the two
// hours, with the occurrence's name and its start time already rendered below
// from the payload. Both halves are locale keys, because next-intl prints a
// missing key verbatim and a `t()` fallback is not one (CLAUDE.md).
type CategoryFilter = 'all' | 'staff' | 'auto';
const CATEGORY_FILTERS: CategoryFilter[] = ['all', 'staff', 'auto'];

const DETAIL_TYPES = ['event_reactivated', 'waitlist_closed', 'waitlist_removed', 'booking_reminder_2h', 'booking_cancelled_by_partner', 'activity_discontinued', 'family_booking_cancelled'];

/**
 * #4602: the Staff booking alerts (`staff_booking_added`, `_cancelled`,
 * `_waitlisted`) read as a message from the staff member who acted — the label
 * is the staff communication's own *Message from {name}*, the line below it is
 * their calendar icon and the sentence of what they did with the event's name
 * (`title_<type>`, or `title_<type>_anon` when the payload names nobody), and
 * the alert opens that event in the Calendar (`alertEventPath()`).
 */

export default function NotificationsPage() {
  const t = useTranslations('notifications');
  const locale = useLocale();
  // #3951 stage 3 — an alert's event time is read on the member's device clock.
  const gymFormat = useEventFormatSettings();
  const router = useRouter();
  const { apiFetch } = useApiClient();
  const { isLinked, loading: appLoading, refreshUnreadCount } = useApp();

  const [items, setItems] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState<CategoryFilter>('all');

  // #3803: opening Alerts is what reads them. The list is fetched first (so
  // the page can still tell which alerts were new), then every alert of the
  // 30-day window the page shows is marked read through the existing
  // read-all, and the unread indicators and the bell badge clear only once
  // that has succeeded. Nothing else marks an alert read.
  async function load() {
    setLoading(true);
    try {
      const data = await apiFetch<{ items: Notification[]; unread: number }>('/me/notifications');
      setItems(data.items);
      if (data.unread > 0) {
        try {
          await apiFetch('/me/notifications/read-all', { method: 'PUT' });
          const now = new Date().toISOString();
          setItems((prev) => prev.map((n) => ({ ...n, read_at: n.read_at ?? now })));
          refreshUnreadCount();
        } catch {}
      }
    } catch {}
    finally { setLoading(false); }
  }

  useEffect(() => {
    if (appLoading) return;
    if (!isLinked) { router.replace(`/${locale}`); return; }
    load();
  }, [appLoading, isLinked, locale]);

  function typeLabel(type: string, payload?: Notification['payload']): ReactNode {
    if ((type === 'staff_message' || isStaffBookingAlert(type)) && payload?.sender_first_name) {
      return t.rich('type_staff_message_from', {
        name: payload.sender_first_name,
        // The sender's first name is highlighted (#2452 follow-up).
        nameTag: (chunks) => <strong style={styles.senderName}>{chunks}</strong>,
      });
    }
    const key = `type_${type}` as any;
    try { return t(key); } catch { return type; }
  }

  /** #4602: what a Staff booking alert says happened, with the event's name. */
  function staffBookingSentence(n: Notification): string {
    const event = n.payload?.title ?? '';
    const name = n.payload?.sender_first_name;
    return name
      ? t(`title_${n.type}` as any, { name, event })
      : t(`title_${n.type}_anon` as any, { event });
  }

  const visible = items.filter((n) => category === 'all' || (n.category ?? 'auto') === category);

  return (
    <main style={styles.container}>
      <div role="tablist" aria-label={t('title')} style={styles.filters}>
        {CATEGORY_FILTERS.map((c) => (
          <button
            key={c}
            role="tab"
            aria-selected={category === c}
            onClick={() => setCategory(c)}
            style={category === c ? styles.filterActive : styles.filter}
          >
            {t(`category_${c}` as any)}
          </button>
        ))}
      </div>

      {loading ? (
        <p style={styles.hint}>{t('loading')}</p>
      ) : items.length === 0 ? (
        <p style={styles.hint}>{t('empty')}</p>
      ) : visible.length === 0 ? (
        <p style={styles.hint}>{t('empty_category')}</p>
      ) : (
        <ul style={styles.list}>
          {visible.map((n) => {
            const staffBooking = isStaffBookingAlert(n.type);
            const iconId = n.payload?.icon;
            const href = alertEventPath(locale, n);
            return (
            <li
              key={n.id}
              style={{ ...styles.item, ...(n.read_at ? null : styles.itemUnread), ...(href ? styles.itemLink : null) }}
              {...(href
                ? {
                    role: 'link',
                    tabIndex: 0,
                    'aria-label': t('open_event', { event: n.payload?.title ?? '' }),
                    onClick: () => router.push(href),
                    onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); router.push(href); } },
                  }
                : {})}
            >
              <AlertSenderIcon category={n.category ?? 'auto'} sender={n.sender ?? null} />
              <div style={styles.itemBody}>
              <div style={styles.itemTop}>
                <span style={styles.typeLabel}>
                  {typeLabel(n.type, n.payload)}
                  <span style={styles.categoryTag}>{t(`category_${n.category ?? 'auto'}` as any)}</span>
                </span>
                <span style={styles.timeLabel}>{timeAgo(n.created_at, locale)}</span>
              </div>
              {staffBooking ? (
                <div style={styles.titleWithIcon}>
                  {isCommunicationIconId(iconId) && (
                    <span style={styles.titleIcon}><CommunicationIcon id={iconId} size={20} /></span>
                  )}
                  <div style={styles.title2}>{staffBookingSentence(n)}</div>
                </div>
              ) : n.payload?.title && (
                n.type === 'staff_message' && isCommunicationIconId(n.payload.icon) ? (
                  // #3563: the communication's icon, left of the title, in the
                  // message text's own colour, with no background of its own.
                  <div style={styles.titleWithIcon}>
                    <span style={styles.titleIcon}><CommunicationIcon id={n.payload.icon} size={20} /></span>
                    <div style={styles.title2}>{n.payload.title}</div>
                  </div>
                ) : (
                  <div style={styles.title2}>{n.payload.title}</div>
                )
              )}
              {n.type === 'staff_message' && n.payload?.message && (
                <div style={styles.message}>{n.payload.message}</div>
              )}
              {n.type === 'event_cancelled' && typeof n.payload?.reason === 'string' && n.payload.reason && (
                <div style={styles.sub}>{t('cancel_reason', { reason: n.payload.reason })}</div>
              )}
              {DETAIL_TYPES.includes(n.type) && (
                <div style={styles.sub}>{t(`detail_${n.type}` as any, { name: String(n.payload?.cancelled_by_name ?? '') })}</div>
              )}
              {n.payload?.starts_at && (
                <div style={styles.sub}>
                  {formatGymDateTime(n.payload.starts_at, gymFormat)}
                </div>
              )}
              </div>
              {!n.read_at && <div style={styles.unreadDot} />}
            </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: { padding: 16, maxWidth: 720, margin: '0 auto', paddingBottom: 80 },
  list: { listStyle: 'none', margin: 0, padding: 0 },
  item: {
    ...sectionCardStyle,
    position: 'relative', borderRadius: 10, padding: '12px 14px', marginBottom: 8,
    transition: 'background 0.15s',
    // #3803: the sender's thumbnail or the system cog sits left of the alert.
    display: 'flex', alignItems: 'flex-start', gap: 12,
  },
  itemBody: { flex: 1, minWidth: 0 },
  itemLink: { cursor: 'pointer' },
  // An unread alert is tinted with the theme's own accent rather than a fixed
  // lilac wash: the same `color-mix` the status pills use (#983).
  itemUnread: { background: `color-mix(in srgb, ${memberTheme.primaryButton} 8%, ${memberTheme.surface})` },
  itemTop: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 },
  typeLabel: { fontSize: 12, fontWeight: 600, color: memberTheme.primaryButton, textTransform: 'uppercase', letterSpacing: '0.04em' },
  senderName: { fontWeight: 800, color: memberTheme.text },
  timeLabel: { fontSize: 12, color: memberTheme.textMuted },
  title2: { fontSize: 15, fontWeight: 600, color: memberTheme.text },
  titleWithIcon: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 },
  titleIcon: { display: 'inline-flex', color: memberTheme.text, flexShrink: 0 },
  sub: { fontSize: 13, color: memberTheme.textMuted, marginTop: 2 },
  unreadDot: {
    position: 'absolute', top: 12, right: 12, width: 8, height: 8,
    borderRadius: '50%', background: memberTheme.primaryButton,
  },
  filters: { display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' },
  filter: { ...secondaryButtonStyle, padding: '4px 12px', fontSize: 13, fontWeight: 500 },
  filterActive: { ...primaryButtonStyle, padding: '4px 12px', fontSize: 13, fontWeight: 600 },
  categoryTag: {
    marginLeft: 8, fontSize: 10, fontWeight: 600, color: memberTheme.textMuted,
    textTransform: 'uppercase', letterSpacing: '0.04em',
  },
  message: { fontSize: 14, color: memberTheme.text, marginTop: 4, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  hint: { color: memberTheme.textMuted, fontSize: 14, textAlign: 'center', margin: '40px 0' },
};
