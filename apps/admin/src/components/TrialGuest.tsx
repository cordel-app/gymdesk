'use client';

import { useTranslations } from 'next-intl';
import { cardMutedTextStyle } from '@/components/formChrome';
import { listNameBadgeAccentStyle } from '@/components/listChrome';

/**
 * #4877 — how a Trial Guest (an attendee who is not a Member) reads, on the Calendar
 * event and on Home: the chip beside the name and the remarks of their booking.
 */

/** `event` flags a class that has at least one guest; the default names the attendee. */
export function TrialGuestChip({ event }: { event?: boolean }) {
  const t = useTranslations('calendar');
  return <span style={listNameBadgeAccentStyle} data-testid={event ? 'event-guest-chip' : 'trial-guest-chip'}>{event ? t('guest_event_chip') : t('guest_chip')}</span>;
}

/** Plain text with its line breaks; nothing at all when there are no remarks. */
export function TrialGuestRemarks({ remarks }: { remarks: string | null | undefined }) {
  const t = useTranslations('calendar');
  if (!remarks) return null;
  return (
    <div style={{ ...cardMutedTextStyle, fontSize: 12, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }} data-testid="trial-guest-remarks">
      <strong>{t('guest_remarks')}:</strong> {remarks}
    </div>
  );
}
