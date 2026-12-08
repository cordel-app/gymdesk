'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { primaryBtnSmall } from '@/components/ui';
import { formErrorStyle, inlineActionsRowStyle, secondaryBtnSmall } from '@/components/formChrome';
import { CardSection } from '@/components/CardSection';
import { YesNoToggle, YesNoToggleValue } from '@/components/YesNoToggle';
import { useFeatureFlags } from '@/context/FeatureFlagsContext';
import {
  MEMBERS_APP_FEATURES, isFeatureDisabledGlobally, membersAppFeatureForm, membersAppFeaturesPayload,
  type MembersAppFeatureKey, type MembersAppFeatureMap,
} from '@/lib/membersAppFeatures';

const SECONDARY: React.CSSProperties = { fontSize: 11, color: 'var(--gd-text-muted, #999)', marginTop: 2 };

/**
 * #4053: Settings → Gym Settings → Members App — the gym's Members App feature
 * toggles (moved out of the Theme editor's FEATURES subsection, #3565/#3728).
 * The read-only view draws each toggle as a value; `Edit` opens the switches
 * and Save writes them through `PUT /system/gym-settings/members-app-features`.
 * A toggle whose Member Web section Cordel switched off for every gym stays
 * listed, disabled, and says why.
 */
export function MembersAppFeaturesSection({
  saved, canWrite, onSaved,
}: {
  saved: MembersAppFeatureMap;
  canWrite: boolean;
  onSaved: (next: MembersAppFeatureMap) => void;
}) {
  const t = useTranslations('gym_settings');
  const { apiFetch } = useApiClient();
  const { flags } = useFeatureFlags();
  const [form, setForm] = useState<Record<MembersAppFeatureKey, boolean> | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const editing = form !== null;
  const view = form ?? membersAppFeatureForm(saved);

  async function save() {
    if (!form) return;
    setSaving(true);
    setError(null);
    try {
      const res = (await apiFetch('/system/gym-settings/members-app-features', {
        method: 'PUT', body: JSON.stringify(membersAppFeaturesPayload(form)),
      })) as { members_app_features: MembersAppFeatureMap };
      onSaved(res.members_app_features);
      setForm(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <CardSection
      label={t('members_app_section')}
      action={canWrite && !editing
        ? <button type="button" style={primaryBtnSmall()} onClick={() => { setError(null); setForm(membersAppFeatureForm(saved)); }}>{t('edit')}</button>
        : undefined}
    >
      <p style={{ margin: '0 0 12px', fontSize: 13, color: '#6b7280' }}>{t('members_app_hint')}</p>
      {MEMBERS_APP_FEATURES.map((feature) => {
        const globallyOff = isFeatureDisabledGlobally(feature, flags);
        const label = t(feature.labelKey as any);
        return (
          <div
            key={feature.key}
            style={{ display: 'grid', gridTemplateColumns: '1fr auto', alignItems: 'center', gap: 10, padding: '6px 0' }}
          >
            <div>
              <div style={{ fontSize: 13, fontWeight: 500 }}>{label}</div>
              {globallyOff && <div style={SECONDARY}>{t('members_feature_disabled_by_system')}</div>}
            </div>
            {editing ? (
              <YesNoToggle
                checked={view[feature.key]}
                disabled={saving || globallyOff}
                onChange={(on) => setForm({ ...view, [feature.key]: on })}
                yesLabel={t('members_feature_yes')}
                noLabel={t('members_feature_no')}
                ariaLabel={label}
              />
            ) : (
              <YesNoToggleValue
                checked={view[feature.key]}
                yesLabel={t('members_feature_yes')}
                noLabel={t('members_feature_no')}
                ariaLabel={label}
              />
            )}
          </div>
        );
      })}
      {error && <p style={formErrorStyle}>{error}</p>}
      {editing && (
        <div style={inlineActionsRowStyle}>
          <button type="button" style={primaryBtnSmall()} disabled={saving} onClick={save}>{saving ? t('saving') : t('save')}</button>
          <button type="button" style={secondaryBtnSmall} disabled={saving} onClick={() => { setForm(null); setError(null); }}>{t('cancel')}</button>
        </div>
      )}
    </CardSection>
  );
}
