'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { StatusBadge } from '@/components/StatusBadge';
import { cardMutedTextStyle as mutedTextStyle } from '@/components/formChrome';
import { formatGymAmount, formatGymDateOnly, type GymFormatSettings } from '@/lib/gymFormat';
import { type HomeProblemBillingEvent, pendingEventHref } from '@/lib/homeDashboard';
import { retryProgressLabel } from '@/lib/retryProgress';
import { billingEventStatusLabelKey } from '@/app/[locale]/payments/billing-events/billingEventStatusLabel';
import { BILLING_EVENTS_ERROR_TEXT } from '@/app/[locale]/payments/billing-events/billingEventTableChrome';
import { rowStyle } from './HomeParts';

/**
 * #4208 / #4922: one problem Billing Event on Home. The whole row is a single link to that
 * event, so nothing inside it may be a link or a button of its own. It has no aria-label:
 * the link is named by everything it shows, the failure message included.
 */
export function PendingBillingEventRow({ event: e, locale, fmt }: {
  event: HomeProblemBillingEvent; locale: string; fmt: GymFormatSettings;
}) {
  const t = useTranslations('home');
  const tr = useTranslations();
  // Labelled as the Billing Events area labels it.
  const statusKey = billingEventStatusLabelKey({ status: e.status, event_type: '' });
  return (
    <Link href={pendingEventHref(e.billing_event_id, locale)} className="gd-home-row"
      title={t('pending_event_open', { id: e.billing_event_id })}
      style={{ ...rowStyle, flexWrap: 'wrap', color: 'inherit', textDecoration: 'none' }}
      data-testid={`home-pending-event-${e.billing_event_id}`}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <span style={{ fontWeight: 600 }}>{e.member_name ?? `#${e.member_id}`}</span>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 12 }}>
          <span style={mutedTextStyle}>#{e.billing_event_id} · {t('pending_event_due', { date: formatGymDateOnly(e.billing_date, fmt) })}</span>
          {e.max_retries != null && <span style={mutedTextStyle}>{t('pending_event_attempts', { progress: retryProgressLabel(e) })}</span>}
        </div>
        {/* #4915: it wraps, so a long one is read in full. */}
        {e.failure_message && (
          <div style={{ marginTop: 2, fontSize: 12, color: BILLING_EVENTS_ERROR_TEXT, overflowWrap: 'anywhere' }}
            data-testid={`home-pending-event-failure-${e.billing_event_id}`}>{e.failure_message}</div>
        )}
      </div>
      <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{formatGymAmount(e.amount, fmt)}</strong>
      {statusKey && <StatusBadge status={e.status} label={tr(statusKey as any)} />}
    </Link>
  );
}
