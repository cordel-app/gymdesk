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

const sectionStyle: React.CSSProperties = { ...cardSectionLabelStyle, display: 'block', margin: '16px 0 8px' };

/**
 * #3931 — Cordel → Gyms' one Gym form: General Information, Contact Person and
 * Fiscal Information, rendered by Add gym and by `⋮ → Edit` alike and saved by
 * the host's single Save. It names no endpoint; the host submits
 * `toGymPayload()`. `generalExtra` is the Edit-only status controls.
 */
export function GymForm({
  values,
  onChange,
  errors,
  paymentProviders,
  options,
  generalExtra,
  idPrefix,
}: {
  values: GymFormValues;
  onChange: (next: GymFormValues) => void;
  errors: Partial<Record<GymFormField, string>>;
  paymentProviders: GymPaymentProviderChoice[];
  options: TaxProfileOptions | null;
  generalExtra?: ReactNode;
  idPrefix: string;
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

  function countrySelect(id: string, value: string, onPick: (v: string) => void) {
    return (
      <select id={id} style={formControlStyle} value={value} onChange={(e) => onPick(e.target.value)}>
        <option value="">—</option>
        {countries.map(({ c, label: l }) => <option key={c} value={c}>{l}</option>)}
      </select>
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
      return (
        <select id={id} style={formControlStyle} value={f.tax_id_type} disabled={!f.country_code} onChange={(e) => set(e.target.value)}>
          <option value="">—</option>
          {taxIdTypeOptions(options, f.country_code).map((ty) => <option key={ty} value={ty}>{tTax(`tax_id_type_${ty}`)}</option>)}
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

  return (
    <div>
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
        {GYM_CONTACT_LAYOUT.map(({ key, required, full }) => {
          const id = `${idPrefix}-${key}`;
          return (
            <div key={key} style={full ? { gridColumn: '1 / -1' } : undefined}>
              {label(id, contactLabel(key), required)}
              {contactControl(key, id)}
              {fieldError(key)}
            </div>
          );
        })}
      </div>

      <span style={sectionStyle}>{t('section_fiscal')}</span>
      <div style={{ marginBottom: 10 }}>
        <button type="button" style={secondaryBtnSmall} onClick={() => onChange(copyContactToFiscal(values, options))}>
          {t('copy_contact_information')}
        </button>
      </div>
      <div style={gridStyle}>
        {TAX_PROFILE_LAYOUT.map(({ key, required, full }) => {
          const id = `${idPrefix}-${key}`;
          return (
            <div key={key} style={full ? { gridColumn: '1 / -1' } : undefined}>
              {label(id, fiscalLabel(key), required)}
              {fiscalControl(key, id)}
              {fieldError(key)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
