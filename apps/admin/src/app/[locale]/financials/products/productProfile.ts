import { MULTILINGUAL_LOCALES, MULTILINGUAL_TRANSLATION_LOCALES, hasTextInAnyLanguage, localizedText, rowTextValues, type MultilingualLocale } from '@/lib/multilingualText';

/**
 * #974 — one definition of a Product's own fields, and of the sections
 * they sit in.
 *
 * The expanded card used to render the item as a dense `Label: value` list
 * while `⋮ → Edit` rendered a two-column form over the same five sections, so
 * the two halves agreed on the section names and on nothing else: the read-only
 * view omitted Name, laid its values out on a 160px label column the form has
 * no counterpart for, and showed the Professional Services as a comma-joined
 * sentence where the form shows chips. Every field added since had to be added
 * twice, in two shapes.
 *
 * So the field set, its order, its labels, its placement and which of its
 * fields a System row freezes live here, and both halves render them through
 * `ProductLayout` (#882's rule for the Member Profile, applied to this
 * card). What each half still owns is the *contents* of a cell — a control on
 * one side, the persisted value on the other — which is what the layout's
 * `renderField` / `renderValue` callbacks are for.
 *
 * It is a pure module: no JSX, no `t()`, no endpoint and no permission
 * decision. A label is a key in the `products` namespace and the page
 * resolves it.
 */

/**
 * The three closed option sets a Product's selects offer, beside the
 * field set that renders them: the create card, the inline editor and the
 * read-only card all take their options and their labels from here, so none of
 * them can offer a value the others do not know how to display. The accepted
 * sets themselves are the API's — `VALID_TYPES` in `api/src/api/products.ts`
 * and the `products_*_check` CHECKs beside it.
 *
 * The Billing Frequency is deliberately **not** here: it has two retired values
 * and one place that decides what may be offered (`productFrequency.ts`,
 * #821/#945).
 */
export const PRODUCT_TYPES = ['fee', 'service', 'sessions', 'merchandise', 'other'] as const;
export const PRODUCT_STATUSES = ['active', 'inactive'] as const;
/** #3987: the Status filter the Products section opens on, every time it is entered. */
export const DEFAULT_PRODUCT_STATUS_FILTER: (typeof PRODUCT_STATUSES)[number] = 'active';
export const PRODUCT_ENROLLMENT_STATUSES = ['public', 'staff_only'] as const;

export type ProductType = typeof PRODUCT_TYPES[number];
export type ProductStatus = typeof PRODUCT_STATUSES[number];
export type ProductEnrollmentStatus = typeof PRODUCT_ENROLLMENT_STATUSES[number];

/** The sections of the card, in the order both halves render them. */
export type ProductSectionKey =
  | 'general'
  | 'billing'
  | 'professional_services'
  | 'package_info'
  | 'notes';

export type ProductFieldKey =
  | 'name'
  | 'type'
  | 'description'
  | 'units'
  | 'status'
  | 'enrollment_status'
  | 'mandatory'
  | 'amount'
  | 'billing_frequency'
  | 'validity_days'
  | 'tax_rate_id'
  | 'professional_services'
  | 'package_information'
  | 'notes';

export interface ProductFieldSpec {
  key: ProductFieldKey;
  /**
   * How the field reads, inside the `products` namespace. Absent where
   * the section header already names it — a lone Notes textarea under a
   * `NOTES` heading needs no second label, and the Professional Services chips
   * need none either.
   */
  labelKey?: string;
  /**
   * The Edit form marks this field as required. It is the form's business and
   * not the value's — a `Name *` beside something nobody can change reads as a
   * demand rather than a label — so the layout appends the marker only while
   * the field is being edited, and no second locale key is needed for it.
   */
  required?: true;
  /** Free text that may wrap, so it spans the grid rather than squeezing a cell. */
  fullWidth?: boolean;
  /** A boolean column: a checkbox in the form, Yes/No as a value. */
  checkbox?: true;
  /**
   * A System row (`is_system = 1`) freezes this column — `PUT
   * /products/:id` writes name/type/units only inside its `is_system`
   * guard. The layout renders such a field as a **value in both modes**, so the
   * Edit form cannot grow a control the route would ignore, and the read-only
   * card keeps reporting it (it did before #974, and dropping it to keep the
   * two halves aligned would lose information).
   */
  frozenWhenSystem?: true;
  /**
   * Absent from a System row altogether, in both halves — the column exists but
   * means nothing for a row seeded from `charge_types`.
   */
  hiddenWhenSystem?: true;
  /**
   * #4018 — never a control in the card's form: the value is set by the
   * expanded card's own Status toggle (top-right corner), so the General
   * section reports it as a value in both modes.
   */
  setByToggle?: true;
}

export interface ProductSectionSpec {
  key: ProductSectionKey;
  /** The section heading, in the `products` namespace. */
  titleKey: string;
  fields: readonly ProductFieldSpec[];
  /** #546: Professional Services only apply to a Session-type item. */
  sessionOnly?: true;
  hiddenWhenSystem?: true;
}

/**
 * The card, declared once.
 *
 * The order is the Edit form's own, which is the structure #974 §1 asks the
 * read-only half to adopt. Free text spans the grid (`fullWidth`) rather than
 * sharing a row with a number input — #882's rule for the Member Profile's
 * Notes, for the same reason: a textarea in a half-width cell is unreadable in
 * the form and a wrapped paragraph stretches the card in the value.
 */
export const PRODUCT_SECTIONS: readonly ProductSectionSpec[] = [
  {
    key: 'general',
    titleKey: 'section_general',
    fields: [
      { key: 'name', labelKey: 'label_name', required: true, frozenWhenSystem: true },
      { key: 'type', labelKey: 'label_type', frozenWhenSystem: true },
      { key: 'description', labelKey: 'label_description', fullWidth: true },
      { key: 'units', labelKey: 'label_units', frozenWhenSystem: true },
      // #4018: set by the card's Status toggle (top-right of the expanded card), never by a form control.
      { key: 'status', labelKey: 'label_status', setByToggle: true },
      { key: 'enrollment_status', labelKey: 'label_enrollment_status' },
      // #832: deliberately not frozen — a System item's Mandatory flag is
      // editable, which is why `PUT /:id` writes it outside the `is_system`
      // guard that still freezes the three fields above.
      // #2623: no `labelKey` — the cell is the product settings group, whose
      // rows carry their own labels inline (`ProductFlagRow`), so a label above
      // it would name Mandatory twice. Full width so the group is one block.
      { key: 'mandatory', checkbox: true, fullWidth: true },
    ],
  },
  {
    key: 'billing',
    titleKey: 'section_billing',
    fields: [
      { key: 'amount', labelKey: 'label_price' },
      { key: 'billing_frequency', labelKey: 'label_frequency' },
      { key: 'validity_days', labelKey: 'label_validity_days', hiddenWhenSystem: true },
      { key: 'tax_rate_id', labelKey: 'label_tax_rate' },
    ],
  },
  {
    key: 'professional_services',
    titleKey: 'section_professional_services',
    sessionOnly: true,
    fields: [{ key: 'professional_services', fullWidth: true }],
  },
  {
    key: 'package_info',
    titleKey: 'section_package_info',
    hiddenWhenSystem: true,
    fields: [{ key: 'package_information', fullWidth: true }],
  },
  {
    key: 'notes',
    titleKey: 'section_notes',
    fields: [{ key: 'notes', fullWidth: true }],
  },
];

/** The section order, for the test that pins it and for a reader of this file. */
export const PRODUCT_SECTION_ORDER: readonly ProductSectionKey[] =
  PRODUCT_SECTIONS.map((s) => s.key);

/** A field as the layout renders it: the spec, plus whether this row may edit it. */
export interface VisibleProductField extends ProductFieldSpec {
  /**
   * False for a column this row freezes, which is what makes the Edit form
   * render it as a value rather than remembering to skip it.
   */
  editable: boolean;
}

export interface VisibleProductSection extends ProductSectionSpec {
  fields: readonly VisibleProductField[];
}

/**
 * The sections this row shows, with the fields it shows in each.
 *
 * Called by **both** halves with the same two flags, so a section or a field
 * can never be present in one and missing from the other — which is the whole
 * of #974 §1/§3. A section left with no visible field is dropped rather than
 * rendered as an empty heading.
 */
export function visibleProductSections(
  { isSystem, isSessionType }: { isSystem: boolean; isSessionType: boolean },
): readonly VisibleProductSection[] {
  return PRODUCT_SECTIONS
    .filter((section) => !(section.sessionOnly && !isSessionType))
    .filter((section) => !(section.hiddenWhenSystem && isSystem))
    .map((section) => ({
      ...section,
      fields: section.fields
        .filter((field) => !(field.hiddenWhenSystem && isSystem))
        .map((field) => ({ ...field, editable: !(isSystem && field.frozenWhenSystem) && !field.setByToggle })),
    }))
    .filter((section) => section.fields.length > 0);
}

/** #2254: the non-base languages a Product's name and description are translated into. */
export const PRODUCT_TRANSLATION_LOCALES = MULTILINGUAL_TRANSLATION_LOCALES;
export type ProductTranslationLocale = typeof PRODUCT_TRANSLATION_LOCALES[number];

/** The `translations` payload of a save: a blank name clears that language. */
export function toTranslationsPayload(tr: ProductFormValues['tr']) {
  return Object.fromEntries(PRODUCT_TRANSLATION_LOCALES.map((l) => [
    l, { name: tr[l].name.trim(), description: tr[l].description.trim() || null },
  ]));
}

/** How an unset value reads. One spelling, so no cell invents its own. */
export const EMPTY_VALUE = '—';

/** The persisted columns the form reads and writes back. */
export interface ProductFormRow {
  name: string;
  type: ProductType;
  units: number | null;
  description: string | null;
  translations?: Partial<Record<ProductTranslationLocale, { name: string; description: string | null }>>;
  amount: string | null;
  billing_frequency: string | null;
  status: ProductStatus;
  enrollment_status: ProductEnrollmentStatus;
  notes: string | null;
  package_information: string | null;
  validity_days: number | null;
  tax_rate_id: number | null;
  mandatory: number;
  /** #2606: 0/1 from MySQL. */
  one_time_purchase?: number;
  one_per_member?: number;
  /** #3743: 0/1 from MySQL. */
  online_product?: number | boolean;
  mandatory_online?: number | boolean;
  sharing_type?: ProductSharingType;
  professional_services?: { id: number }[];
}

/** The Edit form's values, keyed the way the controls bind to them. */
export interface ProductFormValues {
  name: string;
  type: ProductType;
  units: string;
  description: string;
  tr: Record<ProductTranslationLocale, { name: string; description: string }>;
  amount: string;
  billing_frequency: string;
  status: ProductStatus;
  enrollment_status: ProductEnrollmentStatus;
  notes: string;
  package_information: string;
  validity_days: string;
  tax_rate_id: string;
  mandatory: boolean;
  one_time_purchase: boolean;
  one_per_member: boolean;
  online_product: boolean;
  mandatory_online: boolean;
  sharing_type: ProductSharingType;
  professionalServiceIds: number[];
}

/**
 * The persisted row → form values mapping, beside the field set it fills, so a
 * field added above cannot be left out of the form the context menu opens
 * (#800).
 */
export function toProductFormValues(item: ProductFormRow): ProductFormValues {
  return {
    name: item.name,
    type: item.type,
    units: item.units != null ? String(item.units) : '',
    description: item.description ?? '',
    tr: {
      es: { name: item.translations?.es?.name ?? '', description: item.translations?.es?.description ?? '' },
      ca: { name: item.translations?.ca?.name ?? '', description: item.translations?.ca?.description ?? '' },
    },
    amount: item.amount != null ? parseFloat(item.amount).toString() : '',
    billing_frequency: item.billing_frequency ?? '',
    status: item.status,
    enrollment_status: item.enrollment_status,
    notes: item.notes ?? '',
    package_information: item.package_information ?? '',
    validity_days: item.validity_days != null ? String(item.validity_days) : '',
    tax_rate_id: item.tax_rate_id != null ? String(item.tax_rate_id) : '',
    mandatory: Boolean(item.mandatory),
    one_time_purchase: Boolean(item.one_time_purchase),
    one_per_member: Boolean(item.one_per_member),
    online_product: Boolean(item.online_product),
    mandatory_online: Boolean(item.mandatory_online),
    sharing_type: item.sharing_type ?? 'individual',
    professionalServiceIds: item.professional_services?.map((s) => s.id) ?? [],
  };
}

/** #2606: how a Product is shared between Members; the API's `PRODUCT_SHARING_TYPES`. */
export type ProductSharingType = 'individual' | 'shared';

/**
 * #4493 stage 3: a sessions Product has no sharing type of its own — how a
 * family's attendance spends its units is the Sharing Type of the Professional
 * Service each booking is made through. The API decides the stored value
 * (`decideProductSharingType()`: Family, or Individual under One per Member);
 * the form shows no Sharing Type select for such a Product.
 */
export function sharingTypeFollowsService(form: Pick<ProductFormValues, 'type' | 'one_per_member'>): boolean {
  return form.type === 'sessions' && !form.one_per_member;
}

export { productSharingLabelKey, selectedServicesSharingLabelKey } from '@/lib/productSharing';

/**
 * #3689: a One per Member Product is always Individual. The API normalizes it
 * (`decideProductSharingType()`); the form mirrors it so Family is never
 * offered while the flag is on. Shared by the gym and Base Product forms.
 */
export function sharingTypeLockedToIndividual(form: { one_per_member: boolean }): boolean {
  return form.one_per_member;
}

/**
 * #3689: the form change that toggling One per Member makes — enabling it sets
 * Sharing Type to Individual; disabling it leaves Sharing Type as it is,
 * editable again.
 */
export function onePerMemberChange(enabled: boolean): { one_per_member: boolean; sharing_type?: ProductSharingType } {
  return enabled ? { one_per_member: true, sharing_type: 'individual' } : { one_per_member: false };
}

/**
 * The sharing type the form shows and submits: Individual while One per Member
 * locks it (#3689), Family for any other sessions Product (#4493 stage 3, the
 * value the API stores), otherwise the form's own.
 */
export function effectiveSharingType(
  form: Pick<ProductFormValues, 'type' | 'sharing_type' | 'one_per_member'>,
): ProductSharingType {
  if (sharingTypeLockedToIndividual(form)) return 'individual';
  if (sharingTypeFollowsService(form)) return 'shared';
  return form.sharing_type;
}

/** #2334: the languages a Product's name and description exist in; English is the base text. */
export const PRODUCT_TEXT_LOCALES = MULTILINGUAL_LOCALES;
export type ProductTextField = 'name' | 'description';

interface ProductTexts {
  name: string;
  description: string;
  tr: Record<ProductTranslationLocale, { name: string; description: string }>;
}

/** #3988: the language the main Name / Description control edits, per field. */
export type ProductTextLocales = Record<ProductTextField, MultilingualLocale>;

/**
 * #3988: the text a read-only surface shows for a Product's Name or Description:
 * the staff member's language, else English, else the first language with text
 * (`pickTextLocale()`, the rule Membership Plans use, #3983). '' when none.
 */
export function shownProductText(
  row: Pick<ProductFormRow, 'name' | 'description' | 'translations'>,
  field: ProductTextField,
  profileLocale: string,
): string {
  return localizedText(rowTextValues(row, field), profileLocale);
}

/** `{ locale: value }` of one field across every language, for the translations modal. */
export function productTextValues(v: ProductTexts, field: ProductTextField): Record<string, string> {
  return {
    en: v[field],
    es: v.tr.es[field],
    ca: v.tr.ca[field],
  };
}

/** The form patch that applies one field's values from the translations modal. */
export function applyProductTextValues(v: ProductTexts, field: ProductTextField, values: Record<string, string>): Pick<ProductTexts, 'name' | 'description' | 'tr'> {
  return {
    name: field === 'name' ? values.en ?? '' : v.name,
    description: field === 'description' ? values.en ?? '' : v.description,
    tr: {
      es: { ...v.tr.es, [field]: values.es ?? '' },
      ca: { ...v.tr.ca, [field]: values.ca ?? '' },
    },
  };
}

/**
 * #2948: the values `+ Add Product` opens with. The create card is the Edit
 * form (same layout, same controls, same validation), so it needs a starting
 * point for every field the edit form binds: these are the API's own defaults
 * for a new row (`POST /products`), so an untouched field saves exactly what
 * leaving it out of the body did before.
 */
/** #3615 — a new Product starts on the gym's default tax rate (`defaultTaxRateId`, '' when none). */
export function newProductFormValues(defaultTaxRateId = ''): ProductFormValues {
  return {
    name: '',
    type: 'fee',
    units: '',
    description: '',
    tr: { es: { name: '', description: '' }, ca: { name: '', description: '' } },
    amount: '',
    billing_frequency: '',
    status: 'active',
    enrollment_status: 'public',
    notes: '',
    package_information: '',
    validity_days: '',
    tax_rate_id: defaultTaxRateId,
    mandatory: false,
    one_time_purchase: false,
    one_per_member: false,
    online_product: false,
    mandatory_online: false,
    sharing_type: 'individual',
    professionalServiceIds: [],
  };
}

/**
 * #2948: the one client-side check both the create card and the inline editor
 * run before saving — the locale key of the first problem, or null. A System
 * row's name is frozen (and not submitted), so it is not required there.
 * #4397 stage 3: a Name is required in any language, not specifically in
 * English (the API's rule: the base Name may stay empty).
 */
export function productFormErrorKey(form: ProductFormValues, { isSystem }: { isSystem: boolean }): string | null {
  if (!isSystem && !hasTextInAnyLanguage(form, 'name')) return 'error_name_required';
  if (!form.type) return 'error_type_required';
  // #4557: a sessions Product is saved with a Professional Service, as the API
  // requires (`professionalServiceRequirement()`); One per Member cannot hold one (#3689).
  if (sharingTypeFollowsService(form) && form.professionalServiceIds.length === 0) {
    return 'error_professional_service_required';
  }
  if (form.units !== '') {
    const n = Number(form.units);
    if (isNaN(n) || !Number.isInteger(n) || n <= 0) return 'error_units_positive';
  }
  return null;
}

/**
 * #4092 — Validity (days) is editable only for a Once Product, mirroring the
 * API's `productValidityDaysAllowed()`; an empty value means no expiry (—).
 */
export function validityDaysEnabled(billingFrequency: string): boolean {
  return billingFrequency === 'once';
}

/** #4092 — choosing a frequency other than Once clears a typed validity. */
export function billingFrequencyChange(billingFrequency: string): Pick<ProductFormValues, 'billing_frequency'> & Partial<Pick<ProductFormValues, 'validity_days'>> {
  return validityDaysEnabled(billingFrequency)
    ? { billing_frequency: billingFrequency }
    : { billing_frequency: billingFrequency, validity_days: '' };
}

/**
 * #2948: the body both `POST /products` and `PUT /products/:id` receive, built
 * from the one form. `sessionType` is the Type that carries Professional
 * Services (#546), passed in so this module keeps its single spelling elsewhere.
 */
export function toProductPayload(form: ProductFormValues, sessionType: string) {
  return {
    // #4397 stage 3: an emptied English Name is sent as '' (the API keeps it when
    // another language names the Product); a System row's name is ignored by the API.
    name: form.name.trim(),
    type: form.type || undefined,
    units: form.units !== '' ? parseInt(form.units, 10) : null,
    description: form.description.trim() || null,
    translations: toTranslationsPayload(form.tr),
    amount: form.amount !== '' ? parseFloat(form.amount) : null,
    billing_frequency: form.billing_frequency || null,
    status: form.status,
    enrollment_status: form.enrollment_status,
    notes: form.notes.trim() || null,
    package_information: form.package_information.trim() || null,
    // #4092: only a Once Product carries a validity; any other frequency sends none.
    validity_days: validityDaysEnabled(form.billing_frequency) && form.validity_days !== ''
      ? parseInt(form.validity_days, 10) : null,
    tax_rate_id: form.tax_rate_id !== '' ? parseInt(form.tax_rate_id, 10) : null,
    one_time_purchase: form.one_time_purchase,
    one_per_member: form.one_per_member,
    online_product: form.online_product,
    // #3743: what the toggles show is what is sent, already consistent.
    mandatory: form.mandatory && !form.online_product,
    mandatory_online: form.mandatory_online && form.online_product,
    sharing_type: effectiveSharingType(form),
    professional_service_ids: form.type === sessionType ? form.professionalServiceIds : undefined,
  };
}

/**
 * #3743 — the Online product / Mandatory online / Mandatory toggles, mirroring
 * the API's `decideProductOnlineFlags()` so the form never shows a combination
 * the save would refuse:
 *
 * * Enabling Online product clears Mandatory, which stays disabled while it is on.
 * * Mandatory online is available only while Online product is on; turning
 *   Online product off clears it.
 * * Mandatory and Mandatory online are mutually exclusive: enabling one clears the other.
 */
export type ProductOnlineFlagsForm = Pick<ProductFormValues, 'mandatory' | 'online_product' | 'mandatory_online'>;

export function onlineProductChange(enabled: boolean): ProductOnlineFlagsForm {
  return enabled
    ? { online_product: true, mandatory: false, mandatory_online: false }
    : { online_product: false, mandatory: false, mandatory_online: false };
}

export function mandatoryOnlineChange(enabled: boolean): Partial<ProductOnlineFlagsForm> {
  return enabled ? { mandatory_online: true, mandatory: false } : { mandatory_online: false };
}

export function mandatoryChange(enabled: boolean): Partial<ProductOnlineFlagsForm> {
  return enabled ? { mandatory: true, mandatory_online: false } : { mandatory: false };
}

/** Mandatory online can be set only on an Online product. */
export function mandatoryOnlineDisabled(form: Pick<ProductFormValues, 'online_product'>): boolean {
  return !form.online_product;
}

/** An Online product is never Mandatory (it uses Mandatory online instead). */
export function mandatoryDisabled(form: Pick<ProductFormValues, 'online_product'>): boolean {
  return form.online_product;
}
