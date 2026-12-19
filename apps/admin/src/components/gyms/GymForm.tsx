'use client';

import type { ReactNode } from 'react';
import { useMemo } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import {
  cardSectionLabelStyle,
  formControlStyle,
  formFieldErrorStyle,
  formFieldLabelStyle,
  secondaryBtnSmall,
} from '@/components/formChrome';
import {
  TAX_PROFILE_LAYOUT,
  taxIdTypeOptions,
  withCountry,
  type TaxProfileField,
  type TaxProfileOptions,
} from '@/app/[locale]/tax-compliance/taxComplianceView';
import {
  GYM_CONTACT_LAYOUT,
  copyContactToFiscal,
  orderCountryOptions,
  regionLabelKey,
  type GymContactField,
  type GymFormField,
  type GymFormValues,
} from './gymForm';

export interface GymPaymentProviderChoice {
  id: number;
  name: string;
}

const gridStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
  gap: 12,
};

// #3949 §1: an address's last row — Postal code | City | Region | Country —
// four narrower columns that still wrap at phone width.
const addressRowStyle: React.CSSProperties = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))',
  gap: 12,
  marginTop: 12,
};

const sectionStyle: React.CSSProperties = { ...cardSectionLabelStyle, display: 'block', margin: '16px 0 8px' };

/**
 * #3931 — Cordel → Gyms' one Gym form: General Information, Contact Person and
 * Fiscal Information, rendered by Add gym and by `⋮ → Edit` alike and saved by
 * the host's single Save. It names no endpoint; the host submits
 * `toGymPayload()`. `generalExtra` is the Edit-only status controls.
 *
 * #4580: `part` renders one tab's share of the form — `general` (General
 * Information and the Contact Person) or `fiscal` (Fiscal Information) — so
 * `⋮ → Edit` can lay the one form over the card's General and Tax Information
 * tabs while its single Save still commits all of it. Absent = the whole form
 * (Add gym).
 */
export function GymForm({
  values,
  onChange,
  errors,
  paymentProviders,
  options,
  generalExtra,
  idPrefix,
  termsUrlRequired = true,
  part,
}: {
  values: GymFormValues;
  onChange: (next: GymFormValues) => void;
  errors: Partial<Record<GymFormField, string>>;
  paymentProviders: GymPaymentProviderChoice[];
  options: TaxProfileOptions | null;
  generalExtra?: ReactNode;
  idPrefix: string;
  /** #4192: whether the Terms & Conditions URL is marked required (see `gymFormErrors()`). */
  termsUrlRequired?: boolean;
  part?: 'general' | 'fiscal';
}) {
  const t = useTranslations('system_gyms');
  const tTax = useTranslations('tax_compliance');
  const locale = useLocale();

  const countries = useMemo(() => {
    let names: Intl.DisplayNames | null = null;
    try { names = new Intl.DisplayNames([locale], { type: 'region' }); } catch { names = null; }
    return (options?.countries ?? [])
      .map((c) => ({ c, label: names?.of(c) ?? c }))
      .sort((a, b) => a.label.localeCompare(b.label, locale));
  }, [locale, options]);

  const fieldError = (key: GymFormField) => {
    const e = errors[key];
    return e ? <p style={formFieldErrorStyle} role="alert">{t(e)}</p> : null;
  };
  const label = (id: string, text: string, required: boolean) => (
    <label style={formFieldLabelStyle} htmlFor={id}>{text}{required ? ' *' : ''}</label>
  );

  const orderedCountries = useMemo(() => orderCountryOptions(countries), [countries]);

  function countrySelect(id: string, value: string, onPick: (v: string) => void) {
    const { first, rest } = orderedCountries;
    return (
      <select id={id} style={formControlStyle} value={value} onChange={(e) => onPick(e.target.value)}>
        <option value="">—</option>
        {first && <option value={first.c}>{first.label}</option>}
        {first && rest.length > 0 && <option disabled value="__separator">──────────</option>}
        {rest.map(({ c, label: l }) => <option key={c} value={c}>{l}</option>)}
      </select>
    );
  }

  // One field cell: its label, its control, its error.
  function cell(key: GymFormField, id: string, text: string, required: boolean, control: ReactNode, full?: boolean) {
    return (
      <div key={key} style={full ? { gridColumn: '1 / -1' } : undefined}>
        {label(id, text, required)}
        {control}
        {fieldError(key)}
      </div>
    );
  }

  function contactLabel(key: GymContactField): string {
    if (key === 'contact_region') return t(regionLabelKey(values.contact.contact_country_code));
    return t(`label_${key}`);
  }

  function contactControl(key: GymContactField, id: string) {
    const set = (v: string) => onChange({ ...values, contact: { ...values.contact, [key]: v } });
    if (key === 'contact_country_code') return countrySelect(id, values.contact[key], set);
    return (
      <input
        id={id}
        style={formControlStyle}
        type={key === 'contact_phone' ? 'tel' : 'text'}
        value={values.contact[key]}
        onChange={(e) => set(e.target.value)}
      />
    );
  }

  function fiscalLabel(key: TaxProfileField): string {
    if (key === 'fiscal_region') return t(regionLabelKey(values.fiscal.country_code));
    return tTax(`field_${key}`);
  }

  function fiscalControl(key: TaxProfileField, id: string) {
    const f = values.fiscal;
    const set = (v: string) => onChange({ ...values, fiscal: { ...f, [key]: v } });
    if (key === 'country_code') {
      return countrySelect(id, f.country_code, (v) => onChange({ ...values, fiscal: withCountry(f, v, options) }));
    }
    if (key === 'tax_id_type') {
      const types = taxIdTypeOptions(options, f.country_code);
      // A new gym starts on NIF before a country is chosen (#3949 §4): the value
      // is shown rather than read as "—"; choosing a country that does not
      // offer it clears it (`withCountry()`).
      const shown = f.tax_id_type && !types.includes(f.tax_id_type) ? [f.tax_id_type, ...types] : types;
      return (
        <select id={id} style={formControlStyle} value={f.tax_id_type} disabled={!f.country_code} onChange={(e) => set(e.target.value)}>
          <option value="">—</option>
          {shown.map((ty) => <option key={ty} value={ty}>{tTax(`tax_id_type_${ty}`)}</option>)}
        </select>
      );
    }
    return (
      <input
        id={id}
        style={formControlStyle}
        type={key === 'tax_registration_date' ? 'date' : 'text'}
        value={f[key]}
        onChange={(e) => set(e.target.value)}
      />
    );
  }

  const showGeneral = part !== 'fiscal';
  const showFiscal = part !== 'general';

  return (
    <div>
      {showGeneral && (<>
      <span style={sectionStyle}>{t('section_general')}</span>
      <div style={gridStyle}>
        <div>
          {label(`${idPrefix}-name`, t('label_name'), true)}
          <input id={`${idPrefix}-name`} style={formControlStyle} value={values.name} placeholder={t('placeholder_name')} onChange={(e) => onChange({ ...values, name: e.target.value })} />
          {fieldError('name')}
        </div>
        <div>
          {label(`${idPrefix}-provider`, t('label_payment_provider'), true)}
          {/* #636: mandatory, so no empty option. */}
          <select
            id={`${idPrefix}-provider`}
            style={formControlStyle}
            value={values.payment_provider_id ?? ''}
            onChange={(e) => onChange({ ...values, payment_provider_id: e.target.value ? Number(e.target.value) : null })}
          >
            {paymentProviders.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          {fieldError('payment_provider_id')}
        </div>
        {generalExtra}
        {/* #4192: the page the Members App's payment consent links to. */}
        {cell(
          'terms_conditions_url',
          `${idPrefix}-terms`,
          t('label_terms_conditions_url'),
          termsUrlRequired,
          <input
            id={`${idPrefix}-terms`}
            style={formControlStyle}
            type="url"
            inputMode="url"
            placeholder="https://"
            value={values.terms_conditions_url}
            onChange={(e) => onChange({ ...values, terms_conditions_url: e.target.value })}
          />,
          true,
        )}
        {/* #4629: the gym's own native app, if it has one (docs/mobile-app.md stage 2). */}
        <div>
          {label(`${idPrefix}-mobile-app-id`, t('label_mobile_app_id'), false)}
          <input
            id={`${idPrefix}-mobile-app-id`}
            style={formControlStyle}
            placeholder="com.example.app"
            value={values.mobile_app_id}
            onChange={(e) => onChange({ ...values, mobile_app_id: e.target.value })}
          />
        </div>
        <div>
          {label(`${idPrefix}-mobile-app-scheme`, t('label_mobile_app_scheme'), false)}
          <input
            id={`${idPrefix}-mobile-app-scheme`}
            style={formControlStyle}
            placeholder={t('placeholder_mobile_app_scheme')}
            value={values.mobile_app_scheme}
            onChange={(e) => onChange({ ...values, mobile_app_scheme: e.target.value })}
          />
        </div>
        <div style={{ gridColumn: '1 / -1' }}>
          {label(`${idPrefix}-description`, t('label_description'), false)}
          <textarea
            id={`${idPrefix}-description`}
            rows={2}
            style={{ ...formControlStyle, resize: 'vertical' }}
            value={values.description}
            onChange={(e) => onChange({ ...values, description: e.target.value })}
          />
        </div>
      </div>

      <span style={sectionStyle}>{t('section_contact')}</span>
      <div style={gridStyle}>
        {GYM_CONTACT_LAYOUT.filter((l) => !l.addressRow).map(({ key, required, full }) =>
          cell(key, `${idPrefix}-${key}`, contactLabel(key), required, contactControl(key, `${idPrefix}-${key}`), full))}
      </div>
      <div style={addressRowStyle}>
        {GYM_CONTACT_LAYOUT.filter((l) => l.addressRow).map(({ key, required }) =>
          cell(key, `${idPrefix}-${key}`, contactLabel(key), required, contactControl(key, `${idPrefix}-${key}`)))}
      </div>
      </>)}

      {showFiscal && (<>
      <span style={sectionStyle}>{t('section_fiscal')}</span>
      <div style={{ marginBottom: 10 }}>
        <button type="button" style={secondaryBtnSmall} onClick={() => onChange(copyContactToFiscal(values, options))}>
          {t('copy_contact_information')}
        </button>
      </div>
      <div style={gridStyle}>
        {TAX_PROFILE_LAYOUT.filter((l) => !l.addressRow).map(({ key, required, full }) =>
          cell(key, `${idPrefix}-${key}`, fiscalLabel(key), required, fiscalControl(key, `${idPrefix}-${key}`), full))}
      </div>
      <div style={addressRowStyle}>
        {TAX_PROFILE_LAYOUT.filter((l) => l.addressRow).map(({ key, required }) =>
          cell(key, `${idPrefix}-${key}`, fiscalLabel(key), required, fiscalControl(key, `${idPrefix}-${key}`)))}
      </div>
      </>)}
    </div>
  );
}
