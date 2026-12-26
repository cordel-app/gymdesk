'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { canWriteModule, gymRoles } from '@/config/permissions';
import { primaryBtnSmall } from '@/components/ui';
import {
  formControlStyle, formErrorStyle, formFieldLabelStyle, formValueStyle, inlineActionsRowStyle, innerCardStyle,
  secondaryBtnSmall,
} from '@/components/formChrome';
import { CardSection } from '@/components/CardSection';
import { CommunicationIconPicker } from '@/components/CommunicationIconPicker';
import { CommunicationIcon, NoCommunicationIcon } from '@/components/communicationIcons';
import { FieldTranslationsModal, GlobeButton } from '@/components/exercises/FieldTranslationsModal';
import { localeLabel, NAMED_LOCALES } from '@/lib/localeLabels';
import {
  GymWelcomeMessage, WelcomeMessageForm, applyWelcomeFieldTranslations, welcomeFieldTranslationValues,
  welcomeMessageForm, welcomeMessagePayload,
} from '@/lib/gymWelcomeMessage';
import type { MembersAppFeatureMap } from '@/lib/membersAppFeatures';
import { MembersAppFeaturesSection } from './MembersAppFeaturesSection';
import { TermsConditionsSection } from './TermsConditionsSection';
import { StaffMemberAccessSection, type StaffMemberAccess } from './StaffMemberAccessSection';

// Mirrors `COMMUNICATION_TITLE_MAX` / `COMMUNICATION_MESSAGE_MAX`; the API enforces them again.
const TITLE_MAX = 120;
const BODY_MAX = 2000;

/** The base locale is the gym's own columns; the others are the translations. */
const BASE_LOCALE = NAMED_LOCALES[0];

type Field = 'title' | 'body';

/**
 * #3801: Settings → Gym Settings. Its first setting is the Default Welcome
 * Message Home → Welcome Member opens pre-filled with: an optional icon (the
 * communication icon picker) and a title and body translated through the
 * standard globe control. Reads behind SYSTEM, writes behind SYSTEM write.
 * #4053: the Members App feature toggles are its second section.
 * #4192: the gym's Terms & Conditions URL is its third.
 */
export default function GymSettingsPage() {
  const t = useTranslations('gym_settings');
  const tAll = useTranslations();
  const { apiFetch } = useApiClient();
  const { activeGym, isSuperadmin } = useGym();
  const canWrite = isSuperadmin || (activeGym?.role != null && canWriteModule(gymRoles(activeGym), 'SYSTEM'));
  const [saved, setSaved] = useState<GymWelcomeMessage | null>(null);
  // #4053: the gym's Members App feature toggles (only the non-default ones).
  const [features, setFeatures] = useState<MembersAppFeatureMap>({});
  // #4192: the gym's Terms & Conditions URL (null while none is on file).
  const [termsUrl, setTermsUrl] = useState<string | null>(null);
  const [staffAccess, setStaffAccess] = useState<StaffMemberAccess>('all');
  const [form, setForm] = useState<WelcomeMessageForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [translationsFor, setTranslationsFor] = useState<Field | null>(null);

  useEffect(() => {
    setSaved(null);
    setForm(null);
    // #4345: a load clears the error a previous one left, waits for an active
    // gym (a request before it answers 401), and a superseded run's answer is
    // dropped, so a 401 from the first mount never outlives a successful load.
    setError(null);
    if (!activeGym?.id) return;
    let cancelled = false;
    (async () => {
      try {
        const res = (await apiFetch('/system/gym-settings')) as {
          welcome_message: GymWelcomeMessage; members_app_features?: MembersAppFeatureMap;
          terms_conditions_url?: string | null;
          staff_member_access?: StaffMemberAccess;
        };
        if (cancelled) return;
        setFeatures(res.members_app_features ?? {});
        setTermsUrl(res.terms_conditions_url ?? null);
        setStaffAccess(res.staff_member_access ?? 'all');
        setSaved(res.welcome_message);
      } catch (e) {
        if (cancelled) return;
        setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => { cancelled = true; };
  }, [apiFetch, activeGym?.id]);

  async function save() {
    if (!form) return;
    setSaving(true);
    setError(null);
    try {
      const res = (await apiFetch('/system/gym-settings/welcome-message', {
        method: 'PUT', body: JSON.stringify(welcomeMessagePayload(form)),
      })) as { welcome_message: GymWelcomeMessage };
      setSaved(res.welcome_message);
      setForm(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  if (!saved) return <div style={{ padding: 24 }}>{error ?? '…'}</div>;

  const editing = form !== null;
  const view = form ?? welcomeMessageForm(saved);
  const fieldLabel = (f: Field) => t(f === 'title' ? 'welcome_title' : 'welcome_body');
  // #3829: every system language, the base one included (its value is the field itself).
  const translationLocales = NAMED_LOCALES
    .map((c) => ({ code: c, label: localeLabel(c, (key) => tAll(key as any)) }));
  const translationValues = (f: Field) => welcomeFieldTranslationValues(view, f, BASE_LOCALE);
  const globe = (f: Field) => (
    <GlobeButton label={t('translations_open', { field: fieldLabel(f) })} onClick={() => setTranslationsFor(f)} />
  );

  return (
    <div style={{ padding: 24, maxWidth: 720 }}>
      <h1 style={{ marginTop: 0 }}>{t('title')}</h1>
      <div style={innerCardStyle}>
        <CardSection
          first
          label={t('welcome_section')}
          action={canWrite && !editing
            ? <button type="button" style={primaryBtnSmall()} onClick={() => { setError(null); setForm(welcomeMessageForm(saved)); }}>{t('edit')}</button>
            : undefined}
        >
          <p style={{ margin: '0 0 12px', fontSize: 13, color: '#6b7280' }}>{t('welcome_hint')}</p>

          <label style={formFieldLabelStyle} htmlFor="gym-welcome-title">{fieldLabel('title')}</label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
            {editing ? (
              <>
                <CommunicationIconPicker value={view.icon} onChange={(icon) => setForm({ ...view, icon })} disabled={saving} />
                <input
                  id="gym-welcome-title"
                  value={view.title}
                  maxLength={TITLE_MAX}
                  onChange={(e) => setForm({ ...view, title: e.target.value })}
                  style={formControlStyle}
                />
              </>
            ) : (
              <>
                <span aria-label={view.icon ? tAll(`communication_icons.${view.icon}` as any) : t('no_icon')} style={{ display: 'inline-flex', color: 'var(--gd-primary-btn, #6c63ff)' }}>
                  {view.icon ? <CommunicationIcon id={view.icon} size={22} /> : <NoCommunicationIcon size={22} />}
                </span>
                <div style={{ ...formValueStyle, flex: 1 }}>{view.title || t('not_configured')}</div>
              </>
            )}
            {globe('title')}
          </div>

          <label style={formFieldLabelStyle} htmlFor="gym-welcome-body">{fieldLabel('body')}</label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            {editing ? (
              <textarea
                id="gym-welcome-body"
                value={view.body}
                maxLength={BODY_MAX}
                rows={5}
                onChange={(e) => setForm({ ...view, body: e.target.value })}
                style={{ ...formControlStyle, resize: 'vertical' }}
              />
            ) : (
              <div style={{ ...formValueStyle, flex: 1, whiteSpace: 'pre-wrap' }}>{view.body || t('not_configured')}</div>
            )}
            {globe('body')}
          </div>

          {error && <p style={formErrorStyle}>{error}</p>}
          {editing && (
            <div style={inlineActionsRowStyle}>
              <button type="button" style={primaryBtnSmall()} disabled={saving} onClick={save}>{saving ? t('saving') : t('save')}</button>
              <button type="button" style={secondaryBtnSmall} disabled={saving} onClick={() => { setForm(null); setError(null); }}>{t('cancel')}</button>
            </div>
          )}
        </CardSection>
        <MembersAppFeaturesSection saved={features} canWrite={canWrite} onSaved={setFeatures} />
        <TermsConditionsSection saved={termsUrl} canWrite={canWrite} onSaved={setTermsUrl} />
        <StaffMemberAccessSection saved={staffAccess} canWrite={canWrite} onSaved={setStaffAccess} />
      </div>

      <FieldTranslationsModal
        open={translationsFor !== null}
        title={translationsFor ? t('translations_title', { field: fieldLabel(translationsFor) }) : ''}
        locales={translationLocales}
        values={translationsFor ? translationValues(translationsFor) : {}}
        multiline={translationsFor === 'body'}
        readOnly={!editing}
        saveLabel={t('translations_save')}
        cancelLabel={t('cancel')}
        closeLabel={t('translations_close')}
        emptyLabel={t('not_configured')}
        onSave={(values) => {
          if (form && translationsFor) {
            setForm(applyWelcomeFieldTranslations(form, translationsFor, BASE_LOCALE, values));
          }
          setTranslationsFor(null);
        }}
        onClose={() => setTranslationsFor(null)}
      />
    </div>
  );
}
