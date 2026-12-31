'use client';

/** #4828 stage 3 — the form of a Supplier, for the *Add* card and for `⋮ → Edit` alike. */
import React, { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { formActionsRowStyle, formControlStyle, formErrorStyle, secondaryBtnSmall } from '@/components/formChrome';
import { primaryBtnSmall } from '@/components/ui';
import { orderCountryOptions } from '@/components/gyms/gymForm';
import { EXPENSE_PAYMENT_METHOD_VALUES } from '../expenses/expenseModel';
import { SupplierLayout } from './SupplierLayout';
import {
  SUPPLIER_TYPES, emptySupplierForm, offeredCategories, toSupplierForm, toSupplierPayload,
  type Supplier, type SupplierField, type SupplierOptions,
} from './supplierProfile';

/** A code's name in the user's language, or the code itself. */
export function codeName(locale: string, type: 'region' | 'currency', code: string): string {
  try { return new Intl.DisplayNames([locale], { type }).of(code) ?? code; } catch { return code; }
}

export function SupplierForm({ supplier, options, onSave, onCancel }: {
  /** The supplier being edited; null for a new one. */
  supplier: Supplier | null;
  options: SupplierOptions | null;
  /** Rejects when the server refuses: the form stays open with what was typed. */
  onSave: (payload: Record<string, string | number | null>) => Promise<void>;
  onCancel: () => void;
}) {
  const t = useTranslations('suppliers_page');
  const tExpenses = useTranslations('expenses_page');
  const locale = useLocale();
  const [values, setValues] = useState(() => (supplier ? toSupplierForm(supplier) : emptySupplierForm()));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const idPrefix = `supplier-${supplier?.id ?? 'new'}`;

  const countries = useMemo(() => orderCountryOptions(
    (options?.countries ?? []).map((c) => ({ c, label: codeName(locale, 'region', c) }))
      .sort((a, b) => a.label.localeCompare(b.label, locale)),
  ), [locale, options]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    if (!values.name.trim()) { setError(t('error_name_required')); return; }
    setSaving(true);
    setError(null);
    try {
      await onSave(toSupplierPayload(values));
    } catch (err: any) {
      setError(err?.message ?? t('error_generic'));
      setSaving(false);
    }
  }

  function renderField(field: SupplierField) {
    const value = values[field.key];
    const common = {
      id: `${idPrefix}-${field.key}`,
      value,
      disabled: saving,
      style: formControlStyle,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
        setValues((v) => ({ ...v, [field.key]: e.target.value })),
    };
    // Until the lists arrive, a stored code or category still shows as itself.
    const held = (known: boolean, label: string) => (value && !known ? <option value={value}>{label}</option> : null);
    switch (field.kind) {
      case 'type':
        return <select {...common}>{SUPPLIER_TYPES.map((v) => <option key={v} value={v}>{t(`type_${v}`)}</option>)}</select>;
      case 'country':
        return (
          <select {...common}>
            <option value="">—</option>
            {held(!!options?.countries.includes(value), codeName(locale, 'region', value))}
            {countries.first && <option value={countries.first.c}>{countries.first.label}</option>}
            {countries.first && <option disabled value="__separator">──────────</option>}
            {countries.rest.map((o) => <option key={o.c} value={o.c}>{o.label}</option>)}
          </select>
        );
      case 'currency':
        return (
          <select {...common}>
            <option value="">—</option>
            {held(!!options?.currencies.includes(value), value)}
            {(options?.currencies ?? []).map((c) => <option key={c} value={c}>{c} · {codeName(locale, 'currency', c)}</option>)}
          </select>
        );
      case 'category':
        return (
          <select {...common}>
            <option value="">—</option>
            {offeredCategories(options, supplier).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        );
      case 'payment_method':
        return (
          <select {...common}>
            <option value="">—</option>
            {EXPENSE_PAYMENT_METHOD_VALUES.map((m) => <option key={m} value={m}>{tExpenses(`method_${m}`)}</option>)}
          </select>
        );
      case 'multiline':
        return <textarea {...common} style={{ ...formControlStyle, fontFamily: 'inherit', resize: 'vertical' }} rows={3} maxLength={field.maxLength} />;
      case 'days':
        return <input {...common} type="number" inputMode="numeric" min={0} max={365} step={1} />;
      default:
        return (
          <input
            {...common}
            type={field.kind === 'email' || field.kind === 'tel' ? field.kind : 'text'}
            inputMode={field.kind === 'website' ? 'url' : undefined}
            maxLength={field.maxLength}
            autoFocus={field.key === 'name'}
            autoComplete="off"
          />
        );
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <SupplierLayout idPrefix={idPrefix} renderField={renderField} />
      {error && <p style={formErrorStyle} role="alert">{error}</p>}
      <div style={formActionsRowStyle}>
        <button type="button" onClick={onCancel} disabled={saving} style={secondaryBtnSmall}>{t('cancel')}</button>
        <button type="submit" disabled={saving} style={primaryBtnSmall()}>{t(saving ? 'saving' : 'save')}</button>
      </div>
    </form>
  );
}
