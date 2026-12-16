'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useApiClient } from '@/lib/apiClient';
import { useGym } from '@/context/GymContext';
import { useToast } from '@/components/Toast';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { CrudModal, FormInput } from '@/components/CrudModal';
import { StatusFilter } from '@/components/StatusFilter';
import { StatusToggle } from '@/components/StatusToggle';
import { CardGrid } from '@/components/CardGrid';
import { ExerciseViewToggle, useExerciseViewMode } from '@/components/exercises/ExerciseViewToggle';
import { ViewAuditLogButton } from '@/components/ViewAuditLogButton';
import { FieldTranslationsModal, GlobeButton } from '@/components/exercises/FieldTranslationsModal';
import { localeLabel } from '@/lib/localeLabels';
import { PRODUCT_TEXT_LOCALES, applyProductTextValues, productTextValues, shownProductText, type ProductTextField, type ProductTextLocales } from '../../financials/products/productProfile';
import { pickTextLocale, setTextValue, textValues } from '@/lib/multilingualText';
import { MemberImageField, MemberImagePreview, memberImagePreviewSrc } from '@/components/MemberImageField';
import { ProfessionalServiceImageModal } from '@/components/professionalServices/ProfessionalServiceImageModal';
import { primaryBtnStyle, primaryBtnSmall } from '@/components/ui';
import {
  ProductCardHeader, ProductListFrame, ProductListRow, ProductSortLabels, productCardStyle, productExpandedBodyStyle, type ProductListText, type ProductRowData,
} from '@/components/products/ProductListChrome';
import {
  ProductLayout, productValueStyle, productTextareaStyle, productCheckboxCellStyle,
  productFlagsColumnStyle, YesNoToggle,
} from '../../financials/products/ProductLayout';
import { ProductFlagRow } from '../../financials/products/ProductFlagRow';
import {
  EMPTY_VALUE, visibleProductSections, onePerMemberChange, sharingTypeLockedToIndividual, sharingTypeFollowsService, productSharingLabelKey, type VisibleProductField,
} from '../../financials/products/productProfile';
import {
  formControlStyle, formErrorStyle, formFieldLabelStyle, formHelpTextStyle, inlineActionsRowStyle, inlineEditorStyle,
  inlineEditorTitleStyle, secondaryBtnSmall,
} from '@/components/formChrome';
import { BILLING_FREQUENCY_NAMESPACE, billingFrequencyLabel } from '@/lib/billingFrequency';
import { formatGymDateTime } from '@/lib/gymFormat';
import { DEFAULT_PRODUCT_SORT, productListQuery, type ProductSortKey } from '@/components/products/productListSort';
import { nextSort, type ListSort } from '@/lib/listSort';
import { useGymFormatSettings } from '@/lib/useGymFormatSettings';

/**
 * #1822 — Cordel → Base Products. Superadmin-only templates for the Products a
 * newly created gym starts with (`base_products`, no `gym_id`). Editing or
 * deleting one affects only gyms created afterwards; Products already
 * generated are the gym's own. The validation is the API's.
 */

const TYPES = ['fee', 'sessions'] as const;
// Mirrors BASE_PRODUCT_TAX_BEHAVIORS (api/src/domain/baseProducts.ts): a behaviour only, rate ids are per gym.
const TAX_BEHAVIORS = ['inclusive', 'exclusive'] as const;
// Mirrors OFFERED_PRODUCT_FREQUENCIES (api/src/domain/productFrequency.ts).
const FREQUENCIES = ['once', 'four_weeks', 'month', 'year'] as const;

interface BaseProduct {
  id: number;
  charge_type_code: string | null;
  name: string;
  type: (typeof TYPES)[number];
  units: number | null;
  amount: number | null;
  billing_frequency: (typeof FREQUENCIES)[number];
  status: 'active' | 'inactive';
  enrollment_status: 'public' | 'staff_only';
  mandatory: boolean;
  validity_days: number | null;
  one_time_purchase: boolean;
  one_per_member: boolean;
  sharing_type: 'individual' | 'shared';
  description: string | null;
  notes: string | null;
  package_information: string | null;
  tax_behavior: (typeof TAX_BEHAVIORS)[number];
  translations?: Partial<Record<'es' | 'ca', { name: string; description: string | null }>>;
  image_url: string | null;
  image_thumbnail_url: string | null;
  created_at: string | null;
  created_by: string | null;
  modified_at: string | null;
  modified_by: string | null;
}

interface Form {
  id: number | null;
  charge_type_code: string;
  name: string;
  type: (typeof TYPES)[number];
  units: string;
  amount: string;
  billing_frequency: (typeof FREQUENCIES)[number];
  status: 'active' | 'inactive';
  enrollment_status: 'public' | 'staff_only';
  mandatory: boolean;
  validity_days: string;
  one_time_purchase: boolean;
  one_per_member: boolean;
  sharing_type: 'individual' | 'shared';
  description: string;
  notes: string;
  package_information: string;
  tax_behavior: (typeof TAX_BEHAVIORS)[number];
  tr: Record<'es' | 'ca', { name: string; description: string }>;
}

function formFor(p: BaseProduct | null): Form {
  return {
    id: p?.id ?? null,
    charge_type_code: p?.charge_type_code ?? '',
    name: p?.name ?? '',
    type: p?.type ?? 'fee',
    units: p?.units != null ? String(p.units) : '',
    amount: p?.amount != null ? String(p.amount) : '',
    billing_frequency: p?.billing_frequency ?? 'once',
    status: p?.status ?? 'active',
    enrollment_status: p?.enrollment_status ?? 'public',
    mandatory: p?.mandatory ?? false,
    validity_days: p?.validity_days != null ? String(p.validity_days) : '',
    one_time_purchase: p?.one_time_purchase ?? false,
    one_per_member: p?.one_per_member ?? false,
    sharing_type: p?.sharing_type ?? 'individual',
    description: p?.description ?? '',
    notes: p?.notes ?? '',
    package_information: p?.package_information ?? '',
    tax_behavior: p?.tax_behavior ?? 'inclusive',
    tr: {
      es: { name: p?.translations?.es?.name ?? '', description: p?.translations?.es?.description ?? '' },
      ca: { name: p?.translations?.ca?.name ?? '', description: p?.translations?.ca?.description ?? '' },
    },
  };
}

function payloadFor(f: Form) {
  return {
    charge_type_code: f.charge_type_code.trim() || null,
    name: f.name.trim(),
    type: f.type,
    units: f.type === 'sessions' && f.units.trim() ? Number(f.units) : null,
    amount: f.amount.trim() ? Number(f.amount) : null,
    billing_frequency: f.billing_frequency,
    status: f.status,
    enrollment_status: f.enrollment_status,
    mandatory: f.mandatory,
    validity_days: f.validity_days.trim() ? Number(f.validity_days) : null,
    one_time_purchase: f.one_time_purchase,
    one_per_member: f.one_per_member,
    // #4493 stage 3: a sessions template other than One per Member is Family (its sharing is each service's).
    sharing_type: sharingTypeLockedToIndividual(f) ? 'individual' : sharingTypeFollowsService(f) ? 'shared' : f.sharing_type,
    description: f.description.trim() || null,
    notes: f.notes.trim() || null,
    package_information: f.package_information.trim() || null,
    tax_behavior: f.tax_behavior,
    // #2254: a blank name clears that language (English is the fallback).
    translations: {
      es: { name: f.tr.es.name.trim(), description: f.tr.es.description.trim() || null },
      ca: { name: f.tr.ca.name.trim(), description: f.tr.ca.description.trim() || null },
    },
  };
}

export default function BaseProductsPage() {
  const t = useTranslations('base_products');
  // #2105 stage 2: the shared Products list renderer reads the `products` namespace.
  const tp = useTranslations('products');
  const tStatus = useTranslations('status');
  const tFreq = useTranslations(BILLING_FREQUENCY_NAMESPACE);
  const { apiFetch } = useApiClient();
  const fmt = useGymFormatSettings();
  const locale = useLocale();
  const router = useRouter();
  const { isSuperadmin, loading: gymLoading } = useGym();
  const { toast } = useToast();

  const [view, setView] = useExerciseViewMode();
  const [rows, setRows] = useState<BaseProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  // #3697 stage 6: the clicked header's column, sorted by the API.
  const [sort, setSort] = useState<ListSort<ProductSortKey>>(DEFAULT_PRODUCT_SORT.base);
  const toggleSort = (key: ProductSortKey) => setSort((current) => nextSort(current, key));
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);
  const [statusSavingId, setStatusSavingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<BaseProduct | null>(null);
  const [expanded, setExpanded] = useState<Set<number>>(new Set());
  const toggleExpand = (id: number) =>
    setExpanded((prev) => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const [deleting, setDeleting] = useState<BaseProduct | null>(null);
  const [imageOf, setImageOf] = useState<BaseProduct | null>(null);
  // #2334: which field's translations modal is open, for which row (null = the new-row form).
  const tAll = useTranslations();
  const [langModal, setLangModal] = useState<{ field: ProductTextField; product: BaseProduct | null } | null>(null);
  const langLocales = PRODUCT_TEXT_LOCALES.map((c) => ({ code: c, label: localeLabel(c, (key) => tAll(key as any)) }));
  const textFieldLabel = (f: ProductTextField) => tp(f === 'name' ? 'label_name' : 'label_description');
  const globeRowStyle: React.CSSProperties = { display: 'flex', alignItems: 'center', gap: 4 };
  // #4032: a Base Product's Name and Description read and open in the staff
  // member's language, else English, else the first language with text — the
  // Products rule (#3988, `shownProductText()` over `pickTextLocale()`). The
  // main control edits the language chosen when the form opened; the globe
  // still opens every language.
  const shownName = (p: BaseProduct) => shownProductText(p, 'name', locale) || p.name;
  const shownDescription = (p: BaseProduct) => shownProductText(p, 'description', locale) || null;
  const [textLocale, setTextLocale] = useState<ProductTextLocales>({ name: 'en', description: 'en' });
  function openForm(p: BaseProduct | null) {
    const next = formFor(p);
    setTextLocale({
      name: pickTextLocale(textValues(next, 'name'), locale),
      description: pickTextLocale(textValues(next, 'description'), locale),
    });
    setForm(next);
    setError(null);
  }

  useEffect(() => {
    if (!gymLoading && !isSuperadmin) router.replace(`/${locale}`);
  }, [gymLoading, isSuperadmin]);

  useEffect(() => {
    if (!gymLoading && isSuperadmin) load();
  }, [gymLoading, isSuperadmin, status, q, sort]);

  async function load() {
    setLoading(true);
    try {
      setRows(await apiFetch<BaseProduct[]>(`/platform/base-products${productListQuery({ status, q }, sort)}`));
    } catch (err: any) {
      toast(err.message ?? t('error_load'));
    } finally {
      setLoading(false);
    }
  }

  async function save() {
    if (!form) return;
    if (!form.name.trim()) { setError(t('error_required')); return; }
    setSaving(true); setError(null);
    try {
      const body = JSON.stringify(payloadFor(form));
      if (form.id == null) await apiFetch('/platform/base-products', { method: 'POST', body });
      else await apiFetch(`/platform/base-products/${form.id}`, { method: 'PUT', body });
      setForm(null);
      await load();
    } catch (err: any) {
      setError(err.message ?? t('error_generic'));
    } finally {
      setSaving(false);
    }
  }

  // #4018: the expanded card's one Status control (top-right), in place of the
  // General section's Status dropdown. While that row is in Edit mode it sets the
  // draft the card's Save sends; otherwise it persists at once through the
  // existing `PUT /platform/base-products/:id` with a status-only body (the
  // route merges a partial body onto the stored template), so every rule it
  // applies is unchanged.
  async function changeStatus(p: BaseProduct, next: BaseProduct['status']) {
    if (form?.id === p.id) { setForm((f) => f && ({ ...f, status: next })); return; }
    setStatusSavingId(p.id);
    try {
      await apiFetch(`/platform/base-products/${p.id}`, { method: 'PUT', body: JSON.stringify({ status: next }) });
      await load();
    } catch (err: any) {
      toast(err.message ?? t('error_generic'));
    } finally {
      setStatusSavingId(null);
    }
  }

  async function remove() {
    if (!deleting) return;
    try {
      await apiFetch(`/platform/base-products/${deleting.id}`, { method: 'DELETE' });
      setDeleting(null);
      await load();
    } catch (err: any) {
      setDeleting(null);
      toast(err.message ?? t('error_generic'));
    }
  }

  if (gymLoading || !isSuperadmin) return null;

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => f && ({ ...f, [key]: value }));
  const dash = '—';
  const when = (v: string | null | undefined) => (v ? formatGymDateTime(v, fmt) : dash);
  const listText: ProductListText = {
    t: tp as any,
    tFreq: tFreq as any,
    tStatus: tStatus as any,
    formatDate: (iso) => (iso ? formatGymDateTime(iso, fmt) : dash),
  };
  // Adapter: a template has a numeric amount, EUR only and no tax rate.
  const rowData = (p: BaseProduct): ProductRowData => ({
    ...p,
    amount: p.amount == null ? null : String(p.amount),
    currency: 'EUR',
  });
  const price = (p: BaseProduct) => (p.amount == null ? dash : p.amount.toFixed(2));

  // #2251: Base Products render the Gym Products card — the same sections, field
  // order and labels (`visibleProductSections`, `ProductLayout`) — and differ
  // only through what a cell holds: a template has no tax rate (a behaviour),
  // no Professional Services, and carries a charge type code and a
  // one-time-purchase flag the gym card does not.
  const sectionsFor = (type: string) =>
    visibleProductSections({ isSystem: false, isSessionType: false })
      .filter((sec) => sec.key !== 'professional_services')
      .map((sec) => ({
        ...sec,
        // Mandatory is drawn by `extras`, in one row with the two base-only flags (#2536).
        fields: sec.fields.filter((f) => f.key !== 'mandatory' && (type === 'sessions' || f.key !== 'units')),
      }));

  function renderValue(p: BaseProduct, field: VisibleProductField): React.ReactNode {
    const v = (x: React.ReactNode) => <div style={productValueStyle}>{x}</div>;
    const globeValue = (prod: BaseProduct, fld: ProductTextField, x: React.ReactNode) => (
      <div style={globeRowStyle}>
        <div style={{ ...productValueStyle, flex: 1 }}>{x}</div>
        <GlobeButton label={tp('translations_open', { field: textFieldLabel(fld) })} onClick={() => setLangModal({ field: fld, product: prod })} />
      </div>
    );
    switch (field.key) {
      case 'name': return globeValue(p, 'name', shownName(p));
      case 'type': return v(t(`type_${p.type}`));
      case 'description': return globeValue(p, 'description', shownDescription(p) ?? EMPTY_VALUE);
      case 'units': return v(p.units ?? EMPTY_VALUE);
      case 'status': return v(tStatus(p.status));
      case 'enrollment_status': return v(tStatus(p.enrollment_status));
      case 'mandatory': return v(p.mandatory ? tp('yes') : tp('no'));
      case 'amount': return v(price(p));
      case 'billing_frequency': return v(billingFrequencyLabel(p.billing_frequency, tFreq) ?? EMPTY_VALUE);
      case 'validity_days': return v(p.validity_days ?? EMPTY_VALUE);
      case 'tax_rate_id': return v(t(`tax_behavior_${p.tax_behavior}`));
      case 'package_information': return v(p.package_information ?? EMPTY_VALUE);
      case 'notes': return v(p.notes ?? EMPTY_VALUE);
      default: return null;
    }
  }

  function renderControl(f: Form, field: VisibleProductField): React.ReactNode {
    switch (field.key) {
      case 'name':
        return (
          <div style={globeRowStyle}>
            <input
              style={{ ...formControlStyle, flex: 1 }}
              value={textValues(f, 'name')[textLocale.name]}
              lang={textLocale.name}
              maxLength={150}
              autoFocus
              onChange={(e) => setForm((cur) => cur && ({ ...cur, ...setTextValue(cur, 'name', textLocale.name, e.target.value) }))}
            />
            <GlobeButton label={tp('translations_open', { field: textFieldLabel('name') })} onClick={() => setLangModal({ field: 'name', product: null })} />
          </div>
        );
      case 'type':
        return (
          <select style={formControlStyle} value={f.type} onChange={(e) => set('type', e.target.value as Form['type'])}>
            {TYPES.map((v) => <option key={v} value={v}>{t(`type_${v}`)}</option>)}
          </select>
        );
      case 'description':
        return (
          <div style={globeRowStyle}>
            <textarea
              style={{ ...productTextareaStyle, flex: 1 }}
              rows={2}
              value={textValues(f, 'description')[textLocale.description]}
              lang={textLocale.description}
              onChange={(e) => setForm((cur) => cur && ({ ...cur, ...setTextValue(cur, 'description', textLocale.description, e.target.value) }))}
            />
            <GlobeButton label={tp('translations_open', { field: textFieldLabel('description') })} onClick={() => setLangModal({ field: 'description', product: null })} />
          </div>
        );
      case 'units':
        return <input style={formControlStyle} type="number" min={1} step={1} value={f.units} onChange={(e) => set('units', e.target.value)} />;
      case 'enrollment_status':
        return (
          <select style={formControlStyle} value={f.enrollment_status} onChange={(e) => set('enrollment_status', e.target.value as Form['enrollment_status'])}>
            <option value="public">{t('enrollment_public')}</option>
            <option value="staff_only">{t('enrollment_staff_only')}</option>
          </select>
        );
      case 'mandatory':
        return (
          <label style={productCheckboxCellStyle}>
            <input type="checkbox" checked={f.mandatory} onChange={(e) => set('mandatory', e.target.checked)} />
            {f.mandatory ? tp('yes') : tp('no')}
          </label>
        );
      case 'amount':
        return <input style={formControlStyle} type="number" min={0} step="0.01" value={f.amount} placeholder="0.00" onChange={(e) => set('amount', e.target.value)} />;
      case 'billing_frequency':
        return (
          <select style={formControlStyle} value={f.billing_frequency} onChange={(e) => set('billing_frequency', e.target.value as Form['billing_frequency'])}>
            {FREQUENCIES.map((v) => <option key={v} value={v}>{billingFrequencyLabel(v, tFreq) ?? v}</option>)}
          </select>
        );
      case 'validity_days':
        return <input style={formControlStyle} type="number" min={1} step={1} value={f.validity_days} placeholder={EMPTY_VALUE} onChange={(e) => set('validity_days', e.target.value)} />;
      case 'tax_rate_id':
        return (
          <select style={formControlStyle} value={f.tax_behavior} onChange={(e) => set('tax_behavior', e.target.value as Form['tax_behavior'])}>
            {TAX_BEHAVIORS.map((v) => <option key={v} value={v}>{t(`tax_behavior_${v}`)}</option>)}
          </select>
        );
      case 'package_information':
        return <textarea style={productTextareaStyle} rows={3} value={f.package_information} onChange={(e) => set('package_information', e.target.value)} />;
      case 'notes':
        return <textarea style={productTextareaStyle} rows={3} value={f.notes} onChange={(e) => set('notes', e.target.value)} />;
      default:
        return null;
    }
  }

  /** The base-only fields (not on a gym Product), in the template's own section. */
  const extras = (f: Form | null, p: BaseProduct | null) => {
    // #2623: the same settings group Gym Products draws — each flag on one row (label left,
    // toggle right, `ProductFlagRow`), then Sharing Type under its own label.
    return (
      <div style={{ ...productFlagsColumnStyle, marginTop: 12 }}>
        <ProductFlagRow label={tp('label_mandatory')} help={f ? tp('help_mandatory') : undefined}>
          {f ? (
            <YesNoToggle
              checked={f.mandatory}
              onChange={(v) => set('mandatory', v)}
              yesLabel={tp('yes')}
              noLabel={tp('no')}
              ariaLabel={tp('label_mandatory')}
            />
          ) : (
            <div style={productValueStyle}>{p?.mandatory ? tp('yes') : tp('no')}</div>
          )}
        </ProductFlagRow>
        <ProductFlagRow label={t('one_time_purchase')} help={f ? tp('help_one_time_purchase') : undefined}>
          {f ? (
            <YesNoToggle
              checked={f.one_time_purchase}
              onChange={(v) => set('one_time_purchase', v)}
              yesLabel={tp('yes')}
              noLabel={tp('no')}
              ariaLabel={t('one_time_purchase')}
            />
          ) : (
            <div style={productValueStyle}>{p?.one_time_purchase ? tp('yes') : tp('no')}</div>
          )}
        </ProductFlagRow>
        <ProductFlagRow label={t('one_per_member')} help={f ? tp('help_one_per_member') : undefined}>
          {f ? (
            <YesNoToggle
              checked={f.one_per_member}
              onChange={(v) => setForm((cur) => cur && ({ ...cur, ...onePerMemberChange(v) }))}
              yesLabel={tp('yes')}
              noLabel={tp('no')}
              ariaLabel={t('one_per_member')}
            />
          ) : (
            <div style={productValueStyle}>{p?.one_per_member ? tp('yes') : tp('no')}</div>
          )}
        </ProductFlagRow>
        <div>
          <label style={formFieldLabelStyle}>{t('sharing_type')}</label>
          {f && sharingTypeFollowsService(f) ? (
            <>
              <div style={productValueStyle}>{tp('sharing_by_service')}</div>
              <div style={formHelpTextStyle}>{tp('sharing_follows_service_help')}</div>
            </>
          ) : f ? (
            <>
              <select
                style={formControlStyle}
                value={sharingTypeLockedToIndividual(f) ? 'individual' : f.sharing_type}
                disabled={sharingTypeLockedToIndividual(f)}
                onChange={(e) => set('sharing_type', e.target.value as 'individual' | 'shared')}
              >
                <option value="individual">{t('sharing_individual')}</option>
                <option value="shared">{t('sharing_shared')}</option>
              </select>
              {sharingTypeLockedToIndividual(f) && (
                <div style={formHelpTextStyle}>{tp('sharing_individual_required')}</div>
              )}
            </>
          ) : (
            <div style={productValueStyle}>{p && productSharingLabelKey(p) === 'sharing_by_service' ? tp('sharing_by_service') : p?.sharing_type === 'shared' ? t('sharing_shared') : t('sharing_individual')}</div>
          )}
        </div>
      </div>
    );
  };

  const mediaFor = (id: number) => (
    <div style={{ margin: '12px 0 4px' }}>
      <label style={formFieldLabelStyle}>{t('section_media')}</label>
      <MemberImageField
        target={{
          kind: 'immediate',
          memberId: id,
          basePath: '/platform/base-products',
          imageUrl: rows.find((r) => r.id === id)?.image_url ?? null,
          stamp: rows.find((r) => r.id === id)?.modified_at,
          onChanged: (updated) => {
            setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...(updated as BaseProduct) } : r)));
          },
        }}
        requiresGymStorage={false}
        label={(key) => t(key as any)}
      />
    </div>
  );

  const actions = (
    <>
      {error && <div style={formErrorStyle} role="alert">{error}</div>}
      <div style={inlineActionsRowStyle}>
        <button style={primaryBtnSmall()} disabled={saving} onClick={save}>{t('save')}</button>
        <button style={secondaryBtnSmall} disabled={saving} onClick={() => { setForm(null); setError(null); }}>{t('cancel')}</button>
      </div>
    </>
  );

  const statusToggle = (value: BaseProduct['status'], onChange: (next: BaseProduct['status']) => void, disabled = false) => (
    <StatusToggle
      tone="theme"
      ariaLabel={tp('label_status')}
      options={[{ value: 'active', label: t('active') }, { value: 'inactive', label: t('inactive') }]}
      value={value}
      onChange={(next) => onChange(next as BaseProduct['status'])}
      disabled={disabled}
    />
  );

  // #4018: the toggle in the expanded card's top-right corner, only while expanded.
  const statusCorner = (p: BaseProduct) => (
    <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
      {statusToggle(
        form?.id === p.id ? form.status : p.status,
        (next) => changeStatus(p, next),
        statusSavingId === p.id || (form?.id === p.id && saving),
      )}
    </div>
  );

  // Status is set by the toggle (`setByToggle`), so it is never a form control:
  // the create card draws the toggle in its cell, an edited row shows its draft.
  const statusCell = (f: Form | null, p: BaseProduct | null) => {
    if (f && f.id == null) return statusToggle(f.status, (next) => set('status', next));
    return <div style={productValueStyle}>{tStatus(f ? f.status : p!.status)}</div>;
  };

  const layoutFor = (f: Form | null, p: BaseProduct | null) => (
    <ProductLayout
      sections={sectionsFor(f?.type ?? p!.type)}
      editing={!!f}
      sectionTitle={(sec) => tp(sec.titleKey as any)}
      fieldLabel={(field) => tp(field.labelKey as any)}
      renderField={(field) => renderControl(f!, field)}
      renderValue={(field) => (field.key === 'status'
        ? statusCell(f, p)
        : renderValue(f ? ({ ...p } as BaseProduct) : p!, field))}
    />
  );

  // Create card: the same layout, an empty draft as the "row" being edited.
  const newEditor = form?.id === null && (
    <div style={{ ...productCardStyle, marginBottom: 12 }}>
      <div style={productExpandedBodyStyle}>
        <div style={inlineEditorTitleStyle}>{t('add')}</div>
        {layoutFor(form, null)}
        {extras(form, null)}
        {actions}
      </div>
    </div>
  );

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 8 }}>
        <h1 style={{ margin: 0, fontSize: 22 }}>{t('title')}</h1>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <ExerciseViewToggle value={view} onChange={setView} />
        <button style={primaryBtnStyle()} disabled={form?.id === null} onClick={() => openForm(null)}>{t('add')}</button>
        </div>
      </div>
      <p style={{ margin: '0 0 16px', fontSize: 13, color: '#666' }}>{t('subtitle')}</p>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
        <FormInput style={{ width: 220 }} placeholder={t('search')} value={q} onChange={(e) => setQ(e.target.value)} aria-label={t('search')} />
        <StatusFilter
          value={status}
          onChange={setStatus}
          allLabel={t('all_statuses')}
          options={[{ value: 'active', label: t('active') }, { value: 'inactive', label: t('inactive') }]}
        />
      </div>

      {newEditor}

      {loading ? <p style={{ padding: 16 }}>…</p> : rows.length === 0 ? <p style={{ padding: 16 }}>{t('empty')}</p> : view === 'cards' ? (
        <>
        <ProductSortLabels t={tp as any} list="base" sort={sort} onSort={toggleSort} />
        <CardGrid>
          {rows.map((p) => (
            <div key={p.id} style={productCardStyle}>
              <ProductCardHeader
                item={{ ...rowData(p), name: shownName(p) }}
                isExpanded={expanded.has(p.id)}
                text={listText}
                onToggle={() => toggleExpand(p.id)}
                menuItems={[
                  { kind: 'edit' as const, label: t('edit'), onClick: () => { setView('list'); setExpanded((prev) => new Set(prev).add(p.id)); openForm(p); } },
                  { kind: 'details' as const, label: t('details'), onClick: () => setDetails(p) },
                  { kind: 'delete' as const, label: t('delete'), onClick: () => setDeleting(p), danger: true },
                ]}
              />
              {expanded.has(p.id) && (
                <div style={productExpandedBodyStyle}>
                  {statusCorner(p)}
                  {layoutFor(null, p)}
                  {extras(null, p)}
                </div>
              )}
            </div>
          ))}
        </CardGrid>
        </>
      ) : (
      <ProductListFrame showHeader t={tp as any} list="base" sort={sort} onSort={toggleSort}>
        {(
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: form?.id === null ? 12 : 0 }}>
            {rows.map((p) => (
              <div key={p.id} style={productCardStyle}>
                <ProductListRow
                  item={{ ...rowData(p), name: shownName(p) }}
                  isExpanded={expanded.has(p.id) || form?.id === p.id}
                  sessionNote={null}
                  text={listText}
                  onToggle={() => toggleExpand(p.id)}
                  onImageClick={() => setImageOf(p)}
                  menuItems={[
                    { kind: 'edit' as const, label: t('edit'), onClick: () => { setExpanded((prev) => new Set(prev).add(p.id)); openForm(p); } },
                    { kind: 'details' as const, label: t('details'), onClick: () => setDetails(p) },
                    { kind: 'delete' as const, label: t('delete'), onClick: () => setDeleting(p), danger: true },
                  ]}
                />
                {(expanded.has(p.id) || form?.id === p.id) && (
                  <div style={productExpandedBodyStyle}>
                    {statusCorner(p)}
                    {form?.id === p.id ? layoutFor(form, p) : layoutFor(null, p)}
                    {extras(form?.id === p.id ? form : null, p)}
                    {form?.id === p.id ? (
                      <>
                        {mediaFor(p.id)}
                        {actions}
                      </>
                    ) : null}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </ProductListFrame>
      )}

      <FieldTranslationsModal
        open={langModal !== null}
        title={langModal ? tp('translations_title', { field: textFieldLabel(langModal.field) }) : ''}
        locales={langLocales}
        values={langModal
          ? productTextValues(
              form && (langModal.product == null || form.id === langModal.product.id) ? form : formFor(langModal.product),
              langModal.field,
            )
          : {}}
        multiline={langModal?.field === 'description'}
        readOnly={!(langModal && form && (langModal.product == null || form.id === langModal.product.id))}
        saveLabel={tp('save')}
        cancelLabel={tp('cancel')}
        closeLabel={tp('translations_close')}
        emptyLabel="—"
        onClose={() => setLangModal(null)}
        onSave={(vals) => {
          if (langModal) setForm((f) => f && { ...f, ...applyProductTextValues(f, langModal.field, vals) });
          setLangModal(null);
        }}
      />
      <CrudModal
        open={!!details}
        title={details ? shownName(details) : ''}
        hideSave
        cancelLabel={t('close')}
        saveLabel=""
        onCancel={() => setDetails(null)}
        onSave={() => {}}
        extraFooter={details ? <ViewAuditLogButton entityType="base_product" entityId={details.id} /> : null}
      >
        {details && (
          <div style={{ fontSize: 14 }}>
            <p><strong>{t('type')}:</strong> {t(`type_${details.type}`)}</p>
            <p><strong>{t('units')}:</strong> {details.units ?? dash}</p>
            <p><strong>{t('amount')}:</strong> {price(details)}</p>
            <p><strong>{t('billing_frequency')}:</strong> {billingFrequencyLabel(details.billing_frequency, tFreq) ?? '—'}</p>
            <p><strong>{t('status')}:</strong> {t(details.status)}</p>
            <p><strong>{t('enrollment_status')}:</strong> {t(details.enrollment_status === 'public' ? 'enrollment_public' : 'enrollment_staff_only')}</p>
            <p><strong>{t('tax_behavior')}:</strong> {t(`tax_behavior_${details.tax_behavior}`)}</p>
            <p><strong>{t('description')}:</strong> {shownDescription(details) ?? dash}</p>
            <p><strong>{t('package_information')}:</strong> {details.package_information ?? dash}</p>
            <p><strong>{t('notes')}:</strong> {details.notes ?? dash}</p>
            <p><strong>{t('validity_days')}:</strong> {details.validity_days ?? dash}</p>
            <MemberImagePreview src={memberImagePreviewSrc(details.image_url, details.modified_at)} emptyLabel={t('image_none')} />
            <p><strong>{t('mandatory')}:</strong> {details.mandatory ? t('yes') : t('no')}</p>
            <p><strong>{t('one_time_purchase')}:</strong> {details.one_time_purchase ? t('yes') : t('no')}</p>
            <p><strong>{t('one_per_member')}:</strong> {details.one_per_member ? t('yes') : t('no')}</p>
            <p><strong>{t('sharing_type')}:</strong> {productSharingLabelKey(details) === 'sharing_by_service' ? tp('sharing_by_service') : details.sharing_type === 'shared' ? t('sharing_shared') : t('sharing_individual')}</p>
            <p><strong>{t('created_at')}:</strong> {when(details.created_at)}</p>
            <p><strong>{t('created_by')}:</strong> {details.created_by ?? dash}</p>
            <p><strong>{t('modified_at')}:</strong> {when(details.modified_at)}</p>
            <p><strong>{t('modified_by')}:</strong> {details.modified_by ?? dash}</p>
          </div>
        )}
      </CrudModal>

      <ProfessionalServiceImageModal
        target={imageOf ? { name: shownName(imageOf), imageUrl: imageOf.image_url, description: shownDescription(imageOf), version: imageOf.modified_at } : null}
        onClose={() => setImageOf(null)}
        closeLabel={t('close')}
        noImageLabel={t('image_none')}
        noDescriptionLabel={t('no_description')}
      />

      <ConfirmDialog
        open={!!deleting}
        message={t('delete_confirm', { name: deleting ? shownName(deleting) : '' })}
        confirmLabel={t('delete')}
        cancelLabel={t('cancel')}
        onConfirm={remove}
        onCancel={() => setDeleting(null)}
      />
    </div>
  );
}
