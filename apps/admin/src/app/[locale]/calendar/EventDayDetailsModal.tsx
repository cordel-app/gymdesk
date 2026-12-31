'use client';

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { CrudModal } from '@/components/CrudModal';
import { ActivityMetaIcon, type ActivityMetaIconName } from '@/components/ActivityMetaIcon';
import { IntensityFlames } from '@/components/IntensityFlames';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';
import { formatGymNumber } from '@/lib/gymFormat';
import type { EventDayDetails } from './eventDayDetails';

/**
 * #4608 — the Calendar Day view's details popover, opened from an event's
 * circular thumbnail: the image at a larger size and the event's key facts
 * below it, each beside its single-colour icon. Center, Space and Trainer wear
 * the icons they wear everywhere else (`ActivityMetaIcon`, #1556 / #4373).
 * Read-only: the one action is Close, as every Details modal (`hideSave`).
 */
export function EventDayDetailsModal({ details, onClose }: { details: EventDayDetails | null; onClose: () => void }) {
  const t = useTranslations('calendar');
  const tCommon = useTranslations('common');
  const gymFormat = useGymFormatSettings();
  if (!details) return null;
  const num = (n: number | null) => (n == null ? null : formatGymNumber(n, gymFormat, 0));
  const accessLabel = details.accessMode ? t(`details_access_${details.accessMode}` as any) : null;
  return (
    <CrudModal
      open
      title={details.title}
      hideSave
      cancelLabel={t('details_close')}
      saveLabel=""
      onCancel={onClose}
      onSave={onClose}
    >
      <div data-testid="event-day-details">
        {details.imageUrl && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={details.imageUrl}
            alt={details.title}
            style={{ display: 'block', width: '100%', maxWidth: 360, aspectRatio: '1 / 1', objectFit: 'cover', borderRadius: 12, margin: '0 auto 16px' }}
          />
        )}
        <DetailItem icon="capacity" label={t('details_min_capacity')} value={num(details.minCapacity)} />
        <DetailItem icon="capacity" label={t('details_max_capacity')} value={num(details.maxCapacity)} />
        <DetailItem icon="intensity" label={t('details_intensity')} value={t('details_intensity_na')}>
          {details.intensity == null ? undefined : (
            <IntensityFlames level={details.intensity} label={t('intensity_value', { level: details.intensity })} showValue />
          )}
        </DetailItem>
        <DetailItem icon="center" label={t('event_center')} value={details.online ? tCommon('location_online') : details.center} />
        <DetailItem icon="space" label={t('event_space')} value={details.online ? null : details.space} />
        <DetailItem icon="trainer" label={t('event_trainer')} value={details.trainer} />
        <DetailItem icon="access" label={t('details_access')} value={accessLabel} />
        {details.accessMode === 'professional_services' && (
          <DetailItem icon="service" label={t('details_eligible_services')} value={null}>
            {details.eligibleServices.length > 0 ? (
              <ul style={{ margin: '2px 0 0', paddingLeft: 18 }}>
                {details.eligibleServices.map((name) => <li key={name}>{name}</li>)}
              </ul>
            ) : '—'}
          </DetailItem>
        )}
      </div>
    </CrudModal>
  );
}

/** One fact: its icon, `Label: value` (an unset value reads `—`). */
function DetailItem({ icon, label, value, children }: {
  icon: ActivityMetaIconName; label: string; value: string | null; children?: ReactNode;
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 14, marginBottom: 8 }}>
      <span style={{ color: '#6b7280', paddingTop: 2 }}><ActivityMetaIcon name={icon} size={16} /></span>
      <div style={{ minWidth: 0 }}>
        <span style={{ color: '#6b7280' }}>{label}: </span>
        {children ?? (value?.trim() ? value : '—')}
      </div>
    </div>
  );
}
