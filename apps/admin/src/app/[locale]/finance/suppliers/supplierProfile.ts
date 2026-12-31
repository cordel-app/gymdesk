/**
 * #4828 stage 3 — the one declaration of a Supplier's fields: their sections and order, their
 * labels, and the mapping from the row to the form and from the form to the request. The
 * read-only card and the form both render it, through `SupplierLayout`.
 */
import type { ExpensePaymentMethod } from '../expenses/expenseModel';

export const SUPPLIER_TYPES = ['company', 'individual'] as const;
export type SupplierType = (typeof SUPPLIER_TYPES)[number];
export const SUPPLIER_STATUSES = ['active', 'inactive'] as const;
export type SupplierStatus = (typeof SUPPLIER_STATUSES)[number];

export interface Supplier {
  id: number;
  supplier_type: SupplierType;
  name: string;
  legal_name: string | null;
  tax_id: string | null;
  tax_country_code: string | null;
  email: string | null;
  phone: string | null;
  website: string | null;
  address_line_1: string | null;
  address_line_2: string | null;
  postal_code: string | null;
  city: string | null;
  region: string | null;
  country_code: string | null;
  category_id: number | null;
  category_name: string | null;
  default_payment_method: ExpensePaymentMethod | null;
  payment_terms_days: number | null;
  currency_code: string | null;
  notes: string | null;
  status: SupplierStatus;
  created_at: string;
  created_by: string | null;
  modified_at: string | null;
  modified_by: string | null;
}

/** `GET /suppliers/options`: what the form's lists offer. */
export interface SupplierOptions {
  countries: string[];
  currencies: string[];
  categories: { id: number; name: string; status: SupplierStatus }[];
}

export type SupplierFieldKey =
  | 'supplier_type' | 'name' | 'legal_name' | 'tax_id' | 'tax_country_code' | 'email' | 'phone' | 'website'
  | 'address_line_1' | 'address_line_2' | 'postal_code' | 'city' | 'region' | 'country_code'
  | 'category_id' | 'default_payment_method' | 'payment_terms_days' | 'currency_code' | 'notes';

export type SupplierFieldKind =
  | 'text' | 'email' | 'tel' | 'website' | 'multiline' | 'days' | 'type' | 'country' | 'category' | 'currency' | 'payment_method';

export interface SupplierField {
  key: SupplierFieldKey;
  /** In the `suppliers_page` namespace. */
  labelKey: string;
  kind: SupplierFieldKind;
  required?: boolean;
  maxLength?: number;
  fullWidth?: boolean;
}

export interface SupplierSection { titleKey: string; fields: SupplierField[] }

export const SUPPLIER_SECTIONS: SupplierSection[] = [
  {
    titleKey: 'section_general',
    fields: [
      { key: 'name', labelKey: 'label_name', kind: 'text', required: true, maxLength: 255 },
      { key: 'supplier_type', labelKey: 'label_type', kind: 'type', required: true },
      { key: 'legal_name', labelKey: 'label_legal_name', kind: 'text', maxLength: 255 },
      { key: 'tax_id', labelKey: 'label_tax_id', kind: 'text', maxLength: 50 },
      { key: 'tax_country_code', labelKey: 'label_tax_country', kind: 'country' },
    ],
  },
  {
    titleKey: 'section_contact',
    fields: [
      { key: 'email', labelKey: 'label_email', kind: 'email', maxLength: 255 },
      { key: 'phone', labelKey: 'label_phone', kind: 'tel', maxLength: 50 },
      { key: 'website', labelKey: 'label_website', kind: 'website', maxLength: 255 },
    ],
  },
  {
    titleKey: 'section_address',
    fields: [
      { key: 'address_line_1', labelKey: 'label_address_1', kind: 'text', maxLength: 255 },
      { key: 'address_line_2', labelKey: 'label_address_2', kind: 'text', maxLength: 255 },
      { key: 'postal_code', labelKey: 'label_postal_code', kind: 'text', maxLength: 20 },
      { key: 'city', labelKey: 'label_city', kind: 'text', maxLength: 100 },
      { key: 'region', labelKey: 'label_region', kind: 'text', maxLength: 100 },
      { key: 'country_code', labelKey: 'label_country', kind: 'country' },
    ],
  },
  {
    titleKey: 'section_purchasing',
    fields: [
      { key: 'category_id', labelKey: 'label_category', kind: 'category' },
      { key: 'default_payment_method', labelKey: 'label_payment_method', kind: 'payment_method' },
      { key: 'payment_terms_days', labelKey: 'label_payment_terms', kind: 'days' },
      { key: 'currency_code', labelKey: 'label_currency', kind: 'currency' },
      { key: 'notes', labelKey: 'label_notes', kind: 'multiline', maxLength: 5000, fullWidth: true },
    ],
  },
];

const FIELDS = SUPPLIER_SECTIONS.flatMap((s) => s.fields);

/** The form's values: every control is controlled, so an empty field is `''`. */
export type SupplierFormValues = Record<SupplierFieldKey, string>;

export function emptySupplierForm(): SupplierFormValues {
  const blank = Object.fromEntries(FIELDS.map((f) => [f.key, ''])) as SupplierFormValues;
  return { ...blank, supplier_type: 'company' };
}

export function toSupplierForm(row: Supplier): SupplierFormValues {
  return Object.fromEntries(FIELDS.map((f) => [f.key, row[f.key] === null ? '' : String(row[f.key])])) as SupplierFormValues;
}

/** The body of the POST and of the PUT. An emptied field is cleared with `null`. */
export function toSupplierPayload(values: SupplierFormValues): Record<string, string | number | null> {
  return Object.fromEntries(FIELDS.map(({ key, kind }) => {
    const value = values[key].trim();
    if (value === '') return [key, null];
    return [key, kind === 'days' || kind === 'category' ? Number(value) : value];
  }));
}

/** The categories the form offers: the active ones, and the one the supplier already has. */
export function offeredCategories(options: SupplierOptions | null, supplier: Pick<Supplier, 'category_id' | 'category_name'> | null) {
  const active = (options?.categories ?? []).filter((c) => c.status === 'active' || c.id === supplier?.category_id);
  if (supplier?.category_id && !active.some((c) => c.id === supplier.category_id)) {
    return [...active, { id: supplier.category_id, name: supplier.category_name ?? `#${supplier.category_id}`, status: 'inactive' as const }];
  }
  return active;
}
