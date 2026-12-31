'use client';

import React from 'react';
import { useTranslations } from 'next-intl';
import { ActivityMetaIcon } from './ActivityMetaIcon';
import { IntensityFlames } from './IntensityFlames';
import { eventIntensityLevel } from '@/lib/eventIntensity';
import { ImagePreviewButton } from './ImagePreview';
import {
  memberTheme,
  noticeStyle,
  primaryButtonStyle,
  secondaryButtonStyle,
  sectionCardStyle,
  statusPillStyle,
  imageStatusChipStyle,
  type StatusTone,
} from '@/lib/memberChrome';
import { avatarInitials } from '@/lib/memberPlanCatalogue';

/**
 * #3946 — the Members App's one booking card, shared by Bookings → My Bookings
 * and Home → My Next Booking so the two cannot drift apart. It is presentation
 * only: the page owns the expand state, the booking actions and the requests,
 * and passes the values already formatted in the gym's own convention.
 *
 * The card is two rows: `cardTop` (the optional image column beside the
 * summary drawn by `BookingCardSummary`) and `cardOptions` below it at the
 * card's full width (services, details, actions). A page renders the outer
 * element itself — My Bookings a plain card, My Next Booking a
 * `MembersSectionCard` that paints the Admin-configured `next_bookings`
 * artwork behind it — spreading `bookingCardStyles.card`.
 */
export const bookingCardStyles: Record<string, React.CSSProperties> = {
  card: { ...sectionCardStyle, padding: 0, marginBottom: 10, cursor: 'pointer', display: 'flex', flexDirection: 'column', overflow: 'hidden', textAlign: 'left' },
  cardTop: { display: 'flex' },
  cardOptions: { padding: '0 14px 14px', minWidth: 0 },
  imageCol: { flex: '0 0 112px', alignSelf: 'stretch', position: 'relative' },
  cardImage: { width: '100%', height: '100%', objectFit: 'cover', display: 'block' },
  // #4619 — the picture's stand-in (initials on the Theme's primary colour, tinted
  // over the surface) and the status chip over the image's bottom-left corner.
  initialsTile: {
    width: '100%', height: '100%', minHeight: 96, display: 'flex', alignItems: 'center', justifyContent: 'center',
    background: `color-mix(in srgb, ${memberTheme.primaryButton} 16%, ${memberTheme.surface})`,
    color: memberTheme.primaryButton, fontSize: 28, fontWeight: 700, letterSpacing: 0.5, userSelect: 'none', lineHeight: 1,
  },
  imageChip: { position: 'absolute', left: 6, bottom: 6, pointerEvents: 'none', boxSizing: 'border-box' },
  body: { flex: 1, minWidth: 0, padding: '14px 14px 4px' },
  details: { marginTop: 8, paddingTop: 8, borderTop: `1px solid ${memberTheme.separator}` },
  chevron: { marginLeft: 8, fontSize: 14, color: memberTheme.textMuted, flex: '0 0 auto' },
  topRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 },
  time: { fontVariantNumeric: 'tabular-nums', fontSize: 14, fontWeight: 600, color: memberTheme.text, minWidth: 0 },
  name: { fontSize: 16, fontWeight: 600, color: memberTheme.text, display: 'flex', alignItems: 'center', gap: 6, overflowWrap: 'anywhere' },
  sub: { fontSize: 13, color: memberTheme.textMuted, marginTop: 2, overflowWrap: 'anywhere' },
  meta: { fontSize: 13, color: memberTheme.textMuted, marginTop: 2, display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 },
  spots: { fontSize: 12, color: memberTheme.textMuted },
  pillBooked: statusPillStyle('success'),
  pillWait: statusPillStyle('warning'),
  pillFull: statusPillStyle('error'),
  pillLocked: statusPillStyle('info'),
  actions: { marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 8 },
  btnBook: { ...primaryButtonStyle, flex: 1, padding: '10px 0', fontSize: 15, fontWeight: 600 },
  btnCancel: { ...secondaryButtonStyle, flex: 1, padding: '10px 0', fontSize: 15, fontWeight: 600 },
  btnWait: { ...primaryButtonStyle, flex: 1, padding: '10px 0', background: memberTheme.statusWarning, fontSize: 15, fontWeight: 600 },
  cancelNotice: { ...noticeStyle('warning'), fontSize: 13, flex: 1 },
};

/**
 * The image column: the event's picture, opening the page's booking dialog.
 *
 * #4619 — My Bookings passes `fallbackName`, so an event with no picture (the
 * API resolves the event's own image, then its Activity's) shows the name's
 * initials on a theme-tinted tile instead of dropping the column, and
 * `statusChip`, laid over the bottom-left corner. Home's My Next Booking
 * passes neither and keeps its card as it was.
 */
export function BookingCardImage({ src, alt, title, description, renderDialog, fallbackName, statusChip }: {
  src: string | null | undefined;
  alt: string;
  title: string;
  description?: string | null;
  renderDialog?: (close: () => void) => React.ReactNode;
  fallbackName?: string;
  statusChip?: { label: string; tone: StatusTone } | null;
}) {
  const hasImage = !!src && !!src.trim();
  if (!hasImage && fallbackName === undefined) return null;
  return (
    <div style={bookingCardStyles.imageCol}>
      {hasImage ? (
        <ImagePreviewButton src={src} alt={alt} title={title} description={description ?? null} renderDialog={renderDialog}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src!} alt="" style={bookingCardStyles.cardImage} />
        </ImagePreviewButton>
      ) : (
        <span style={bookingCardStyles.initialsTile} aria-hidden="true" data-initials-avatar>
          {avatarInitials(fallbackName)}
        </span>
      )}
      {statusChip && (
        <span style={{ ...bookingCardStyles.imageChip, ...imageStatusChipStyle(statusChip.tone) }}>{statusChip.label}</span>
      )}
    </div>
  );
}

export interface BookingCardMeta {
  center?: string | null;
  space?: string | null;
  trainer?: string | null;
  /** #4879 — the event's own intensity, drawn as flames. */
  intensity?: number | null;
}

/**
 * The summary column: the time row (time, status, expand chevron), the name,
 * an optional description, the center / space / trainer lines and the intensity. A blank
 * value draws no line (#981).
 */
export function BookingCardSummary({ timeLabel, status, expanded, name, professionalService = false, description, meta, children }: {
  timeLabel: string;
  status?: React.ReactNode;
  /** `undefined` draws no chevron. */
  expanded?: boolean;
  name: string;
  professionalService?: boolean;
  description?: string | null;
  meta: BookingCardMeta;
  children?: React.ReactNode;
}) {
  const t = useTranslations();
  const intensity = eventIntensityLevel(meta.intensity);
  return (
    <div style={bookingCardStyles.body}>
      <div style={bookingCardStyles.topRow}>
        <span style={bookingCardStyles.time}>{timeLabel}</span>
        <span style={{ display: 'inline-flex', alignItems: 'center', flex: '0 0 auto' }}>
          {status}
          {expanded !== undefined && <span style={bookingCardStyles.chevron} aria-hidden="true">{expanded ? '▾' : '▸'}</span>}
        </span>
      </div>
      <div style={bookingCardStyles.name}>
        <span>{name}</span>
        {professionalService && (
          <span
            title={t('member_schedule.professional_service_required')}
            aria-label={t('member_schedule.professional_service_required')}
            role="img"
            style={{ color: memberTheme.textMuted, display: 'inline-flex' }}
          >
            <ActivityMetaIcon name="service" size={15} />
          </span>
        )}
      </div>
      {description?.trim() && <div style={bookingCardStyles.sub}>{description.trim()}</div>}
      {([
        ['center', meta.center],
        ['space', meta.space],
        ['trainer', meta.trainer],
      ] as const).map(([icon, value]) => (value && value.trim() ? (
        <div key={icon} style={bookingCardStyles.meta}>
          <ActivityMetaIcon name={icon} />
          <span>{value.trim()}</span>
        </div>
      ) : null))}
      {intensity !== null && (
        <div style={bookingCardStyles.meta}>
          <IntensityFlames level={intensity} label={t('event_intensity.value', { level: intensity })} />
        </div>
      )}
      {children}
    </div>
  );
}
