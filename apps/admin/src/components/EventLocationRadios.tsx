'use client';

/**
 * #3742 — the one control that picks where an Activity or a Calendar Event is
 * held: two mutually exclusive radios, Physical center and Online. The caller
 * clears and disables its Space field when Online is chosen
 * (`withEventLocation()`); this renders the choice and nothing else.
 */
import { useTranslations } from 'next-intl';
import { EVENT_LOCATION_TYPES, eventLocationLabelKey, type EventLocationType } from '../lib/eventLocation';

export function EventLocationRadios({
  name, value, onChange, disabled = false,
}: {
  name: string;
  value: EventLocationType;
  onChange: (next: EventLocationType) => void;
  disabled?: boolean;
}) {
  const t = useTranslations('common');
  return (
    <div role="radiogroup" aria-label={t('location_label')} style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'center', minHeight: 34 }}>
      {EVENT_LOCATION_TYPES.map((loc) => (
        <label key={loc} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 14, cursor: disabled ? 'default' : 'pointer' }}>
          <input
            type="radio"
            name={name}
            value={loc}
            checked={value === loc}
            disabled={disabled}
            onChange={() => onChange(loc)}
          />
          {t(eventLocationLabelKey(loc))}
        </label>
      ))}
    </div>
  );
}
