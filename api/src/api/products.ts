import { Request, Response, Router } from 'express';
import { staffOnlyMandatoryConflictBody } from '../domain/promotionEnrollment';
import { conflictsFromProductChange } from './promotion-enrollment-guard';
import { resolveRequestActor } from '../domain/auditActor';
import { decideProductSharingType, normalizeProductSharingType, professionalServiceRequirement, sessionsProductSharingType } from '../domain/productSharingType';
import { db } from '../infra/db';
import { getTenantContext, requireRole } from '../infra/tenantContext';
import { recordAudit } from '../infra/audit';
import { handleDupEntry } from '../infra/db-helpers';
import {
  loadProfessionalServicesMap,
  replaceProfessionalServices,
  validateProfessionalServiceIds,
  type LinkedProfessionalService,
} from '../domain/productProfessionalServices';
import { classifyProduct } from '../domain/productClassification';
import { getRequestLocale } from '../infra/locale';
import { attachProductTranslations, clearedLocales, copyProductTranslations, parseProductTranslations, writeProductTranslations } from './product-translations';
import { productFrequencyWriteError } from '../domain/productFrequency';
import { productFallbackName, productNameSql } from '../domain/productDisplayName';
import { translationNames } from '../domain/planDisplayName';
import { decideProductValidityDays, productValidityDaysAllowed } from '../domain/productValidity';
import { PRODUCT_SHARING_TYPES } from '../domain/baseProducts';
import { importBaseProducts, listBaseProductsForGym } from './gym-default-products';
import {
  gymStorageFolderPrefix, isMemberImageRefusal, memberImageBodyParser, memberImageUploadRateLimit,
  parseMemberImageRequest, STORAGE_NOT_INITIALIZED,
} from './member-image-storage';
import {
  clearProductImage, migrateProductImageOnRename, PRODUCT_IMAGE_COLUMNS, storeProductImage,
} from './product-image-storage';
import { parseListSort } from '../domain/listSort';
import { PRODUCT_SORT } from '../domain/productSort';
import { decideProductOnlineFlags } from '../domain/productOnlineFlags';
import { nextProductPosition, reorderProducts } from './product-display-order';
import { isDeletableProduct } from '../domain/productDeletion';
import { getReferences } from '../domain/references';
import { deactivateDependentsOfProduct } from './product-dependency-status';

export const productsRouter = Router();

const SELECT = `
  SELECT
    gc.id,
    gc.gym_id,
    gc.charge_type_id,
    gc.base_product_id,
    ct.code            AS charge_type_code,
    ct.name            AS charge_type_name,
    gc.name,
    gc.type,
    gc.units,
    gc.status,
    gc.enrollment_status,
    gc.is_system,
    gc.mandatory,
    gc.one_time_purchase,
    gc.sharing_type,
    gc.one_per_member,
    gc.online_product,
    gc.mandatory_online,
    gc.description,
    gc.amount,
    gc.currency,
    gc.billing_frequency,
    gc.availability,
    gc.notes,
    gc.package_information,
    gc.validity_days,
    gc.tax_rate_id,
    gc.tax_behavior,
    tr.name            AS tax_rate_name,
    tr.rate_percent    AS tax_rate_percent,
    gc.deleted_at,
    gc.class_package_id,
    gc.created_at,
    gc.modified_at,
    gc.created_by,
    gc.modified_by,
    gc.deleted_by,
    gc.image_url,
    gc.image_thumbnail_url
  FROM products gc
  LEFT JOIN charge_types ct ON ct.id = gc.charge_type_id
  LEFT JOIN tax_rates tr ON tr.id = gc.tax_rate_id
`;

const VALID_TYPES = ['fee', 'service', 'sessions', 'merchandise', 'other'] as const;
const VALID_STATUSES = ['active', 'inactive'] as const;
const VALID_ENROLLMENT_STATUSES = ['public', 'staff_only'] as const;
// #821: the accepted set is no longer a list here — `domain/productFrequency.ts`
// owns it, because "what may be configured" and "what may be stored" are now two
// different answers ('week' is read and billed but never selectable).
const VALID_TAX_BEHAVIORS = ['inclusive', 'exclusive'] as const;

function validateUnits(units: any): string | null {
  if (units === undefined || units === null) return null;
  const n = Number(units);
  if (!Number.isInteger(n) || n <= 0) return 'units must be a positive integer';
  return null;
}

// #832: the checkbox sends a real boolean, so anything else is a client bug
// rather than a value to coerce — `"false"` is truthy in JS and would silently
// mark an item mandatory. 0/1 are accepted because they are what the column
// stores and what every GET returns.
function validateMandatory(mandatory: any): string | null {
  if (mandatory === undefined || mandatory === null) return null;
  if (typeof mandatory === 'boolean' || mandatory === 0 || mandatory === 1) return null;
  return 'mandatory must be a boolean';
}

/** #3743: the two online flags take Mandatory's input shape (boolean or 0/1). */
function validateOnlineFlagInputs(onlineProduct: unknown, mandatoryOnline: unknown): string | null {
  return validateMandatory(onlineProduct)?.replace('mandatory', 'online_product')
    ?? validateMandatory(mandatoryOnline)?.replace('mandatory', 'mandatory_online')
    ?? null;
}

export async function validateTaxRateId(gymId: string, taxRateId: any): Promise<string | null> {
  if (taxRateId === undefined || taxRateId === null || taxRateId === '') return null;
  const n = Number(taxRateId);
  if (!Number.isInteger(n)) return 'tax_rate_id must be an integer';
  const { rows } = await db.query(
    'SELECT id FROM tax_rates WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
    [n, gymId],
  );
  if (rows.length === 0) return 'tax_rate_id does not reference a valid tax rate for this gym';
  return null;
}

export function computePriceFields(row: any) {
  const amount = row.amount != null ? parseFloat(row.amount) : null;
  const rate = row.tax_rate_percent != null ? parseFloat(row.tax_rate_percent) : null;
  const behavior = row.tax_behavior ?? 'inclusive';

  if (amount == null || rate == null) {
    return { amount_excl_tax: null, amount_incl_tax: null, applied_tax_rate: rate };
  }

  const factor = 1 + rate / 100;
  const amount_excl_tax = behavior === 'inclusive'
    ? parseFloat((amount / factor).toFixed(2))
    : parseFloat(amount.toFixed(2));
  const amount_incl_tax = behavior === 'exclusive'
    ? parseFloat((amount * factor).toFixed(2))
    : parseFloat(amount.toFixed(2));

  return { amount_excl_tax, amount_incl_tax, applied_tax_rate: rate };
}

function attachPriceFields(row: any) {
  return { ...row, ...computePriceFields(row) };
}

// #550: exposes the single source of truth for how a Product classifies
// into a Promotion benefit section, so Promotions can filter/group by this
// server-computed field instead of re-deriving the type/frequency rules.
function attachBenefitCategory(row: any) {
  return { ...row, benefit_category: classifyProduct(row) };
}

// #546: Professional Services can only be linked to Session-type ('sessions') items.
const SESSION_TYPE = 'sessions';

function attachProfessionalServices(row: any, map: Record<number, LinkedProfessionalService[]>) {
  const services = map[row.id] ?? [];
  // #4557: a sessions Product's Sharing Type reads from its linked service(s);
  // `null` for any other type, whose `sharing_type` is its own.
  return {
    ...row,
    professional_services: services,
    service_sharing_type: row.type === SESSION_TYPE ? sessionsProductSharingType(services) : null,
  };
}

/** Shapes product rows for a response, with translations and the request locale's display values (#2254). */
async function shapeRows(req: Request, rows: any[], psMap: Record<number, LinkedProfessionalService[]>) {
  // #3992: whether `⋮ → Delete` is offered is the API's answer, not the page's.
  const shaped = rows.map((r) => ({
    ...attachBenefitCategory(attachProfessionalServices(attachPriceFields(r), psMap)),
    deletable: isDeletableProduct(r),
  }));
  return attachProductTranslations('product', shaped, getRequestLocale(req));
}

// ─── GET / ────────────────────────────────────────────────────────────────────

productsRouter.get('/', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const type = typeof req.query.type === 'string' ? req.query.type : null;
  const status = typeof req.query.status === 'string' ? req.query.status : null;
  const enrollmentStatus = typeof req.query.enrollment_status === 'string' ? req.query.enrollment_status : null;
  // legacy filter kept for backward compat
  const availability = typeof req.query.availability === 'string' ? req.query.availability : null;
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : null;

  if (type && !VALID_TYPES.includes(type as any)) {
    return res.status(400).json({ error: `type must be one of: ${VALID_TYPES.join(', ')}` });
  }
  if (status && !VALID_STATUSES.includes(status as any)) {
    return res.status(400).json({ error: `status must be one of: ${VALID_STATUSES.join(', ')}` });
  }
  if (enrollmentStatus && !VALID_ENROLLMENT_STATUSES.includes(enrollmentStatus as any)) {
    return res.status(400).json({ error: `enrollment_status must be one of: ${VALID_ENROLLMENT_STATUSES.join(', ')}` });
  }

  try {
    const params: unknown[] = [gymId];
    let sql = `${SELECT} WHERE gc.gym_id = ? AND gc.deleted_at IS NULL`;
    if (type) { sql += ' AND gc.type = ?'; params.push(type); }
    if (status) { sql += ' AND gc.status = ?'; params.push(status); }
    if (enrollmentStatus) { sql += ' AND gc.enrollment_status = ?'; params.push(enrollmentStatus); }
    if (availability) {
      const mapped = availability === 'available' ? 'active' : 'inactive';
      sql += ' AND gc.status = ?'; params.push(mapped);
    }
    if (q) {
      // Matches the base text or any stored translation (#2254).
      sql += ` AND (gc.name LIKE ? OR gc.description LIKE ? OR EXISTS (
        SELECT 1 FROM product_translations pts WHERE pts.product_id = gc.id AND (pts.name LIKE ? OR pts.description LIKE ?)))`;
      params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
    }
    // #3697: the clicked header's column, through the one list-sort parser; with
    // none, the custom order staff set by dragging (#3990).
    sql += ` ORDER BY ${parseListSort(req.query as Record<string, unknown>, PRODUCT_SORT).orderBy}`;
    const { rows } = await db.query(sql, params);
    const psMap = await loadProfessionalServicesMap(rows.map((r: any) => r.id));
    res.json(await shapeRows(req, rows, psMap));
  } catch (err) { next(err); }
});

// ─── GET /base — System Products available to import (#1851) ──────────────────
// Registered before `/:id`. A read of the global `base_products` templates with
// the current gym's import state; it writes nothing.

productsRouter.get('/base', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  try {
    const listed = (await listBaseProductsForGym(gymId, q || undefined)).map((r) => ({ ...r, description: r.description ?? null }));
    const rows = await attachProductTranslations('base', listed, getRequestLocale(req));
    res.json(rows.map((r) => ({
      translations: r.translations,
      display_name: r.display_name,
      display_description: r.display_description,
      id: r.id,
      charge_type_code: r.charge_type_code,
      name: r.name,
      type: r.type,
      units: r.units,
      amount: r.amount === null ? null : Number(r.amount),
      billing_frequency: r.billing_frequency,
      status: r.status,
      enrollment_status: r.enrollment_status,
      mandatory: Boolean(r.mandatory),
      validity_days: r.validity_days,
      one_time_purchase: Boolean(r.one_time_purchase),
      sharing_type: r.sharing_type,
      one_per_member: Boolean(r.one_per_member),
      imported: r.imported,
      imported_product_id: r.imported_product_id,
    })));
  } catch (err) { next(err); }
});

// ─── POST /import — Import System Products (#1851) ─────────────────────────────
// Creates gym-owned Products from the chosen templates. Never updates a Product
// the gym already has; a template it already has is reported as skipped.

productsRouter.post('/import', requireRole('admin'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const ids = req.body?.base_product_ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 200
    || !ids.every((v: unknown) => Number.isInteger(v) && (v as number) > 0)) {
    return res.status(400).json({ error: 'base_product_ids must be a non-empty array of positive integers' });
  }
  try {
    const result = await importBaseProducts(ctx.gymId, [...new Set<number>(ids)], resolveRequestActor(ctx));
    for (const baseId of result.imported) {
      recordAudit(req, {
        action: 'create',
        entityType: 'product',
        entityName: 'Import System Product',
        next: { base_product_id: baseId },
      });
    }
    res.json(result);
  } catch (err) { next(err); }
});

// ─── POST /:id/resync — Resync with System (#2253) ────────────────────────────
// Selectively refreshes name, description and (only when missing) the image of
// an imported Product from its originating Base Product. Everything else is the
// gym's own and is never written. Products have no translation junction, so
// name and description are the base columns.

productsRouter.post('/:id/resync', requireRole('admin'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const actor = resolveRequestActor(ctx);
  try {
    const { rows } = await db.query(
      'SELECT id, name, type, description, image_url, base_product_id, sharing_type, one_per_member FROM products WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [req.params.id, ctx.gymId],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
    const prod = rows[0];
    if (prod.base_product_id == null) {
      return res.status(409).json({ error: 'not_imported', message: 'This Product was not imported from a System Product' });
    }
    const { rows: baseRows } = await db.query(
      'SELECT name, description, image_url, image_thumbnail_url, sharing_type, one_per_member FROM base_products WHERE id = ? AND deleted_at IS NULL',
      [prod.base_product_id],
    );
    if (baseRows.length === 0) {
      return res.status(409).json({ error: 'base_product_unavailable', message: 'The originating System Product is no longer available' });
    }
    const base = baseRows[0];
    const changed: Record<string, { previous: unknown; next: unknown }> = {};
    const sets: string[] = [];
    const params: unknown[] = [];
    if ((base.name ?? null) !== null && base.name !== prod.name) {
      sets.push('name = ?'); params.push(base.name);
      changed.name = { previous: prod.name, next: base.name };
    }
    if ((base.description ?? null) !== (prod.description ?? null)) {
      sets.push('description = ?'); params.push(base.description ?? null);
      changed.description = { previous: prod.description ?? null, next: base.description ?? null };
    }
    // #2393: the Base Product's sharing type is System metadata, like the name.
    if (base.one_per_member !== undefined && Boolean(base.one_per_member) !== Boolean(prod.one_per_member)) {
      sets.push('one_per_member = ?'); params.push(base.one_per_member ? 1 : 0);
      changed.one_per_member = { previous: Boolean(prod.one_per_member), next: Boolean(base.one_per_member) };
    }
    // #3689: a One per Member Product is Individual, whatever a legacy template
    // holds; #4493 stage 3: any other sessions Product is Family.
    const nextOnePerMember = base.one_per_member !== undefined ? base.one_per_member : prod.one_per_member;
    const nextSharing = normalizeProductSharingType(base.sharing_type, { onePerMember: nextOnePerMember, type: prod.type });
    if (nextSharing && nextSharing !== prod.sharing_type) {
      sets.push('sharing_type = ?'); params.push(nextSharing);
      changed.sharing_type = { previous: prod.sharing_type, next: nextSharing };
    }
    // Image: copied by reference (as Import and Duplicate do) and only when the
    // gym's Product has none — a gym-customised image is never overwritten.
    if (!prod.image_url && base.image_url) {
      sets.push('image_url = ?', 'image_thumbnail_url = ?');
      params.push(base.image_url, base.image_thumbnail_url ?? null);
      changed.image_url = { previous: null, next: base.image_url };
    }
    // #2254: the Base Product's current translations replace the Product's own
    // (name and description move together, as the base columns do above).
    const baseTr = await db.query<any>(
      'SELECT locale, name, description FROM base_product_translations WHERE base_product_id = ? ORDER BY locale',
      [prod.base_product_id],
    );
    const ownTr = await db.query<any>(
      'SELECT locale, name, description FROM product_translations WHERE product_id = ? ORDER BY locale',
      [prod.id],
    );
    const norm = (r: any[]) => JSON.stringify(r.map((t) => [t.locale, t.name, t.description ?? null]));
    const translationsChanged = norm(baseTr.rows) !== norm(ownTr.rows);
    if (translationsChanged) {
      changed.translations = { previous: ownTr.rows, next: baseTr.rows };
    }
    if (sets.length === 0 && !translationsChanged) return res.json({ updated: false, changed: [] });
    await db.transaction(async (tx) => {
      if (sets.length > 0) {
        await tx.query(
          `UPDATE products SET ${sets.join(', ')}, modified_at = UTC_TIMESTAMP(), modified_by = ?
           WHERE id = ? AND gym_id = ?`,
          [...params, actor, prod.id, ctx.gymId],
        );
      }
      if (translationsChanged) {
        await copyProductTranslations('base', 'product', tx, prod.base_product_id, prod.id, true);
      }
    });
    recordAudit(req, {
      action: 'update',
      entityType: 'product',
      entityId: String(prod.id),
      entityName: 'Resync with System',
      previous: Object.fromEntries(Object.entries(changed).map(([k, v]) => [k, v.previous])),
      next: Object.fromEntries(Object.entries(changed).map(([k, v]) => [k, v.next])),
    });
    res.json({ updated: true, changed: Object.keys(changed) });
  } catch (err) { next(err); }
});

// ─── GET /:id/references — what configures this Product (#3992) ───────────────
// The live Membership Plans and Promotions whose benefit sections name it, for
// the dependency warning shown before a delete. Reads only; a delete never
// rewrites them (a soft-deleted Product stays where it is configured).

productsRouter.get('/:id/references', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const { rows } = await db.query(
      'SELECT id FROM products WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [req.params.id, gymId],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
    res.json(await getReferences('product', gymId, Number(req.params.id)));
  } catch (err) { next(err); }
});

// ─── GET /:id ─────────────────────────────────────────────────────────────────

productsRouter.get('/:id', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const { rows } = await db.query(
      `${SELECT} WHERE gc.id = ? AND gc.gym_id = ?`,
      [req.params.id, gymId],
    );
    if (rows.length === 0) return res.status(404).json({ error: 'Not found' });
    const psMap = await loadProfessionalServicesMap([rows[0].id]);
    res.json((await shapeRows(req, [rows[0]], psMap))[0]);
  } catch (err) { next(err); }
});

// ─── POST / — create custom product ─────────────────────────────────────

productsRouter.post('/', requireRole('admin'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId, gymMembershipId } = ctx;
  const actor = resolveRequestActor(ctx);
  const {
    name, type, units, description, amount, billing_frequency, status, enrollment_status, notes,
    package_information, validity_days, tax_rate_id, tax_behavior, professional_service_ids,
    mandatory, sharing_type, one_time_purchase, one_per_member, online_product, mandatory_online,
  } = req.body;

  if (name !== undefined && name !== null && typeof name !== 'string') {
    return res.status(400).json({ error: 'name must be a string' });
  }
  if (!type || !VALID_TYPES.includes(type)) return res.status(400).json({ error: `type must be one of: ${VALID_TYPES.join(', ')}` });
  // #821: a new item has no stored frequency to carry through, so a legacy
  // value ('week') is refused here as flatly as an unknown one.
  const freqErr = productFrequencyWriteError(billing_frequency, null);
  if (freqErr) return res.status(400).json({ error: freqErr });
  // #2948: the create form is the edit form, so it sends Status too.
  if (status && !VALID_STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${VALID_STATUSES.join(', ')}` });
  }
  if (enrollment_status && !VALID_ENROLLMENT_STATUSES.includes(enrollment_status)) {
    return res.status(400).json({ error: `enrollment_status must be one of: ${VALID_ENROLLMENT_STATUSES.join(', ')}` });
  }
  if (tax_behavior && !VALID_TAX_BEHAVIORS.includes(tax_behavior)) {
    return res.status(400).json({ error: `tax_behavior must be one of: ${VALID_TAX_BEHAVIORS.join(', ')}` });
  }
  const unitsErr = validateUnits(units);
  if (unitsErr) return res.status(400).json({ error: unitsErr });
  const mandatoryErr = validateMandatory(mandatory);
  if (mandatoryErr) return res.status(400).json({ error: mandatoryErr });
  // #2948: One-time Purchase and One per Member are set on create as on edit (#2606/#2607).
  const oneTimeErr = validateMandatory(one_time_purchase)?.replace('mandatory', 'one_time_purchase') ?? null;
  if (oneTimeErr) return res.status(400).json({ error: oneTimeErr });
  const onePerMemberErr = validateMandatory(one_per_member)?.replace('mandatory', 'one_per_member') ?? null;
  if (onePerMemberErr) return res.status(400).json({ error: onePerMemberErr });
  // #3743: Online product / Mandatory online, judged with Mandatory by one rule.
  const onlineFlagsErr = validateOnlineFlagInputs(online_product, mandatory_online);
  if (onlineFlagsErr) return res.status(400).json({ error: onlineFlagsErr });
  const onlineFlags = decideProductOnlineFlags({ mandatory, online_product, mandatory_online });
  if (!onlineFlags.ok) return res.status(400).json({ error: onlineFlags.error, code: onlineFlags.code });
  // #4092: Validity (days) is a Once Product's alone; any other frequency stores none.
  const validity = decideProductValidityDays({ billingFrequency: billing_frequency || null, requested: validity_days });
  if (!validity.ok) return res.status(400).json({ error: validity.error });
  if (sharing_type !== undefined && sharing_type !== null && !(PRODUCT_SHARING_TYPES as readonly string[]).includes(sharing_type)) {
    return res.status(400).json({ error: `sharing_type must be one of: ${PRODUCT_SHARING_TYPES.join(', ')}` });
  }
  let translations: Record<string, { name: string; description: string | null }> = {};
  if (req.body.translations !== undefined) {
    const p = parseProductTranslations(req.body.translations);
    if ('error' in p) return res.status(400).json({ error: p.error });
    translations = p.value;
  }
  // #4397 stage 3 (Option A): the base (English) Name may stay empty when another
  // language names the Product; a Product named in no language is refused.
  const baseName = typeof name === 'string' ? name.trim() : '';
  if (productFallbackName(baseName, translationNames(translations)) === null) {
    return res.status(400).json({ error: 'name is required' });
  }

  try {
    const taxRateErr = await validateTaxRateId(gymId, tax_rate_id);
    if (taxRateErr) return res.status(400).json({ error: taxRateErr });

    // #546: Professional Services only apply to Session-type items — for any
    // other type, ids passed in are silently ignored rather than persisted
    // (requirement 3: "must not be required" / not applicable for other types).
    if (type === SESSION_TYPE) {
      const psErr = await validateProfessionalServiceIds(gymId, professional_service_ids);
      if (psErr) return res.status(400).json(psErr);
    }
    // #4493 stage 3: a sessions Product's sharing follows the Professional Service.
    const linkedOnCreate = type === SESSION_TYPE && Array.isArray(professional_service_ids)
      ? new Set(professional_service_ids).size : 0;
    const sharingDecision = decideProductSharingType({
      requested: sharing_type, type, linkedServiceCount: linkedOnCreate, onePerMember: Boolean(one_per_member),
    });
    if (!sharingDecision.ok) return res.status(400).json({ error: sharingDecision.error, code: sharingDecision.code });
    // #4557: a sessions Product is created with a Professional Service linked.
    const serviceRequirement = professionalServiceRequirement({
      type, onePerMember: Boolean(one_per_member), linkedServiceCount: linkedOnCreate,
    });
    if (!serviceRequirement.ok) return res.status(400).json({ error: serviceRequirement.error, code: serviceRequirement.code });

    const { insertId } = await db.transaction(async (tx) => {
      const { insertId } = await tx.query(
        `INSERT INTO products
           (gym_id, name, type, units, description, amount, currency, billing_frequency, status, enrollment_status,
            is_system, mandatory, one_time_purchase, sharing_type, one_per_member, online_product, mandatory_online,
            notes, package_information, validity_days, tax_rate_id, tax_behavior,
            created_by, position)
         VALUES (?, ?, ?, ?, ?, ?, 'EUR', ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          gymId,
          baseName,
          type,
          units != null ? Number(units) : null,
          description?.trim() || null,
          amount != null ? parseFloat(amount) : null,
          billing_frequency || null,
          status || 'active',
          enrollment_status || 'public',
          // #832: absent means non-mandatory — the ticket's default for a new
          // item and for every row that existed before the column did.
          onlineFlags.value.mandatory ? 1 : 0,
          one_time_purchase ? 1 : 0,
          sharingDecision.value || 'individual',
          one_per_member ? 1 : 0,
          onlineFlags.value.online_product ? 1 : 0,
          onlineFlags.value.mandatory_online ? 1 : 0,
          notes?.trim() || null,
          package_information?.trim() || null,
          validity.value ?? null,
          tax_rate_id != null ? Number(tax_rate_id) : null,
          tax_behavior || 'inclusive',
          actor,
          // #3990: a new Product goes after the gym's last one.
          await nextProductPosition(tx, gymId),
        ],
      );
      await replaceProfessionalServices(
        tx, gymId, insertId,
        type === SESSION_TYPE && Array.isArray(professional_service_ids) ? professional_service_ids : [],
        gymMembershipId,
      );
      await writeProductTranslations('product', tx, insertId, translations);
      return { insertId };
    });
    const { rows } = await db.query(`${SELECT} WHERE gc.id = ?`, [insertId]);
    const psMap = await loadProfessionalServicesMap([insertId]);
    recordAudit(req, {
      action: 'create',
      entityType: 'product',
      entityId: String(insertId),
      entityName: productFallbackName(baseName, translationNames(translations)) ?? '',
      next: { name: baseName, type, units, amount, billing_frequency, status, enrollment_status, tax_rate_id, tax_behavior, professional_service_ids, mandatory: onlineFlags.value.mandatory ? 1 : 0, online_product: onlineFlags.value.online_product ? 1 : 0, mandatory_online: onlineFlags.value.mandatory_online ? 1 : 0 },
    });
    res.status(201).json((await shapeRows(req, [rows[0]], psMap))[0]);
  } catch (err: any) {
    handleDupEntry(err, res, next, 'A product with this name already exists.');
  }
});

// ─── POST /:id/duplicate — duplicate an existing product ────────────────

productsRouter.post('/:id/duplicate', requireRole('admin'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId, gymMembershipId } = ctx;
  const actor = resolveRequestActor(ctx);
  try {
    const { rows: origRows } = await db.query(
      'SELECT * FROM products WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [req.params.id, gymId],
    );
    if (origRows.length === 0) return res.status(404).json({ error: 'Not found' });
    const orig = origRows[0];
    // #4397 stage 3: a Product with no English name keeps it empty on the copy;
    // its other languages' names carry the prefix instead (below).
    const hasBaseName = Boolean(orig.name?.trim());
    const name = hasBaseName ? `Copy of ${orig.name}`.trim() : '';

    // #546 requirement 11: copy the source item's linked Professional
    // Services onto the duplicate. `orig` was already fetched scoped to
    // `gym_id = gymId` above, and every link it carries was itself validated
    // against this same gym (or a global system service) when it was
    // originally attached — so duplication, which always stays within one
    // gym, can never carry over another tenant's relationships.
    let linkedServiceIds: number[] = [];
    if (orig.type === SESSION_TYPE) {
      const origMap = await loadProfessionalServicesMap([orig.id]);
      linkedServiceIds = (origMap[orig.id] ?? []).map((s) => s.id);
    }

    const { insertId } = await db.transaction(async (tx) => {
      const { insertId } = await tx.query(
        `INSERT INTO products
           (gym_id, name, type, units, description, amount, currency, billing_frequency, status, enrollment_status,
            is_system, mandatory, one_time_purchase, sharing_type, one_per_member, online_product, mandatory_online,
            notes, package_information, validity_days, tax_rate_id, tax_behavior,
            image_url, image_thumbnail_url, created_by, position)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          gymId,
          name,
          orig.type,
          orig.units,
          orig.description,
          orig.amount,
          orig.currency,
          // #821: a faithful copy, legacy 'week' included. Duplicate is not the
          // dropdown — nulling or re-mapping the frequency here would change a
          // price's period behind the staff user's back, which is the one thing
          // the ticket asks not to happen to existing weekly items.
          orig.billing_frequency,
          orig.status,
          orig.enrollment_status,
          // #832: Duplicate is a copy, not the form — the flag comes over as it
          // stands, the same rule the frequency above follows.
          orig.mandatory,
          // #1349: copied as it stands, like the flag above.
          orig.one_time_purchase,
          // #3689: a One per Member copy is Individual, unless the copy keeps a
          // Professional Service link — then it is copied as it stands; #4493
          // stage 3: any other sessions copy is Family.
          linkedServiceIds.length > 0 ? orig.sharing_type : normalizeProductSharingType(orig.sharing_type, { onePerMember: orig.one_per_member, type: orig.type }),
          orig.one_per_member,
          // #3743: copied as they stand, like Mandatory.
          orig.online_product,
          orig.mandatory_online,
          orig.notes,
          orig.package_information,
          orig.validity_days,
          orig.tax_rate_id,
          orig.tax_behavior,
          // #1715: the copy inherits the source's image *references*. No object
          // is copied or uploaded and nothing is processed — both rows point at
          // the same assets, which the sweep therefore never deletes while shared.
          orig.image_url ?? null,
          orig.image_thumbnail_url ?? null,
          actor,
          // #3990: the copy goes after the gym's last Product.
          await nextProductPosition(tx, gymId),
        ],
      );
      if (linkedServiceIds.length > 0) {
        await replaceProfessionalServices(tx, gymId, insertId, linkedServiceIds, gymMembershipId);
      }
      // #2254: the copy keeps the source's translations.
      await copyProductTranslations('product', 'product', tx, orig.id, insertId);
      if (!hasBaseName) {
        await tx.query(
          `UPDATE product_translations SET name = CONCAT('Copy of ', name)
            WHERE product_id = ? AND TRIM(COALESCE(name, '')) <> ''`,
          [insertId],
        );
      }
      return { insertId };
    });
    const { rows } = await db.query(`${SELECT} WHERE gc.id = ?`, [insertId]);
    const psMap = await loadProfessionalServicesMap([insertId]);
    recordAudit(req, {
      action: 'create',
      entityType: 'product',
      entityId: String(insertId),
      entityName: name,
      next: { name, type: orig.type, duplicated_from: Number(req.params.id), professional_service_ids: linkedServiceIds, mandatory: orig.mandatory },
    });
    res.status(201).json((await shapeRows(req, [rows[0]], psMap))[0]);
  } catch (err: any) {
    handleDupEntry(err, res, next, 'A product with this name already exists.');
  }
});

// ─── PUT /:id ─────────────────────────────────────────────────────────────────

// ─── Display order (#3990) ───────────────────────────────────────────────────

/**
 * #3990: staff drag a Product to a new place in the Products section (#3989's
 * Plans order, one table over). `order` is the ids of the Products the page
 * shows, in their new order (a filtered view sends only what it shows);
 * `reorderPositions()` writes that order into the slots those Products already
 * hold, so a Product the view hides never moves. Registered before
 * `PUT /:id`, which would read `order` as an id. Answers the gym's live
 * Products' `{ id, position }` in the new order.
 */
productsRouter.put('/order', requireRole('admin'), async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    const result = await db.transaction((tx) => reorderProducts(tx, gymId, req.body?.order));
    if (result.kind === 'error') return res.status(400).json({ error: result.error });
    const { rows } = await db.query<{ id: number; position: number }>(
      'SELECT id, position FROM products WHERE gym_id = ? AND deleted_at IS NULL ORDER BY position ASC, id ASC',
      [gymId],
    );
    res.json(rows);
  } catch (err) {
    next(err);
  }
});

productsRouter.put('/:id', requireRole('admin'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId, gymMembershipId } = ctx;
  const actor = resolveRequestActor(ctx);
  const {
    description, amount, billing_frequency, notes, name, type, units, status, enrollment_status,
    package_information, validity_days, tax_rate_id, tax_behavior, professional_service_ids,
    mandatory, sharing_type, one_time_purchase, one_per_member, online_product, mandatory_online,
  } = req.body;

  if (type && !VALID_TYPES.includes(type)) {
    return res.status(400).json({ error: `type must be one of: ${VALID_TYPES.join(', ')}` });
  }
  if (status && !VALID_STATUSES.includes(status)) {
    return res.status(400).json({ error: `status must be one of: ${VALID_STATUSES.join(', ')}` });
  }
  if (enrollment_status && !VALID_ENROLLMENT_STATUSES.includes(enrollment_status)) {
    return res.status(400).json({ error: `enrollment_status must be one of: ${VALID_ENROLLMENT_STATUSES.join(', ')}` });
  }
  if (tax_behavior && !VALID_TAX_BEHAVIORS.includes(tax_behavior)) {
    return res.status(400).json({ error: `tax_behavior must be one of: ${VALID_TAX_BEHAVIORS.join(', ')}` });
  }
  const unitsErr = validateUnits(units);
  if (unitsErr) return res.status(400).json({ error: unitsErr });
  const mandatoryErr = validateMandatory(mandatory);
  if (mandatoryErr) return res.status(400).json({ error: mandatoryErr });
  // #832: a partial update leaves the flag alone, but `false` is a value the
  // user chose and has to reach the column — so what decides whether the
  // column moves is whether the request supplied the field, not its truthiness
  // (a COALESCE on the value itself could never persist an unchecked box).
  if (sharing_type !== undefined && sharing_type !== null && !(PRODUCT_SHARING_TYPES as readonly string[]).includes(sharing_type)) {
    return res.status(400).json({ error: `sharing_type must be one of: ${PRODUCT_SHARING_TYPES.join(', ')}` });
  }
  const mandatoryProvided = mandatory !== undefined && mandatory !== null;
  // #2606: One-time Purchase is edited like Mandatory — absent keeps, a boolean or 0/1 sets.
  const oneTimeErr = validateMandatory(one_time_purchase)?.replace('mandatory', 'one_time_purchase') ?? null;
  if (oneTimeErr) return res.status(400).json({ error: oneTimeErr });
  const oneTimeProvided = one_time_purchase !== undefined && one_time_purchase !== null;
  // #2607: One per Member is edited like One-time Purchase — absent keeps, a boolean or 0/1 sets.
  const onePerMemberErr = validateMandatory(one_per_member)?.replace('mandatory', 'one_per_member') ?? null;
  if (onePerMemberErr) return res.status(400).json({ error: onePerMemberErr });
  const onePerMemberProvided = one_per_member !== undefined && one_per_member !== null;
  // #3743: Online product / Mandatory online, decided with Mandatory against the stored row below.
  const onlineFlagsErr = validateOnlineFlagInputs(online_product, mandatory_online);
  if (onlineFlagsErr) return res.status(400).json({ error: onlineFlagsErr });
  // #2254: absent keeps the stored translations; a locale given blank clears it.
  let translations: Record<string, { name: string; description: string | null }> | null = null;
  let cleared: string[] = [];
  if (req.body.translations !== undefined) {
    const p = parseProductTranslations(req.body.translations);
    if ('error' in p) return res.status(400).json({ error: p.error });
    translations = p.value;
    cleared = clearedLocales(req.body.translations, p.value);
  }

  try {
    const taxRateErr = await validateTaxRateId(gymId, tax_rate_id);
    if (taxRateErr) return res.status(400).json({ error: taxRateErr });

    const { rows: existing } = await db.query(
      `SELECT id, is_system, name AS current_name, type AS current_type,
              billing_frequency AS current_billing_frequency,
              one_per_member AS current_one_per_member,
              mandatory AS current_mandatory,
              online_product AS current_online_product,
              mandatory_online AS current_mandatory_online
         FROM products WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [req.params.id, gymId],
    );
    if (existing.length === 0) return res.status(404).json({ error: 'Not found' });
    // #821: checked against the row rather than a bare list, because an item
    // stored as 'week' must stay editable — its form submits that value back
    // untouched — while nothing may be moved onto it.
    const freqErr = productFrequencyWriteError(billing_frequency, existing[0].current_billing_frequency);
    if (freqErr) return res.status(400).json({ error: freqErr });
    const isSystem = existing[0].is_system;
    // #4092: judged against the frequency the row has after this write (the
    // UPDATE below writes `billing_frequency` as sent). Leaving Once clears the
    // value on every row, a System one included; setting one stays a custom
    // row's alone (the System row's form offers no field).
    const validity = decideProductValidityDays({ billingFrequency: billing_frequency ?? null, requested: validity_days });
    if (!validity.ok) return res.status(400).json({ error: validity.error });
    const writeValidity = validity.value !== undefined
      && (!isSystem || !productValidityDaysAllowed(billing_frequency ?? null));
    const onlineFlags = decideProductOnlineFlags(
      { mandatory, online_product, mandatory_online },
      {
        mandatory: Boolean(existing[0].current_mandatory),
        online_product: Boolean(existing[0].current_online_product),
        mandatory_online: Boolean(existing[0].current_mandatory_online),
      },
    );
    if (!onlineFlags.ok) return res.status(400).json({ error: onlineFlags.error, code: onlineFlags.code });
    // System items can never change type (the UPDATE below no-ops `type` when
    // isSystem), so their effective type after this write is always the
    // current one; custom items take the requested type if given.
    const effectiveType = isSystem ? existing[0].current_type : (type || existing[0].current_type);

    // #546 requirement 12/13: Professional Services only apply while the
    // item's (post-update) type is 'sessions'. If it isn't, any
    // professional_service_ids sent are ignored and existing links are
    // cleared below — moving a Session item to another type must not leave
    // a stale relationship attached. This is a safe clear: the join table
    // only records a catalog association, never a booking/purchase/billing
    // record, so nothing downstream references it — no confirmation step
    // is needed (see docs/architecture.md Products entry for the
    // rationale, matching the issue's "pick the simplest safe option"
    // guidance since no existing confirm-before-destructive-change pattern
    // applies to this relationship).
    let professionalServiceIdsToPersist: number[] | undefined;
    if (effectiveType !== SESSION_TYPE) {
      professionalServiceIdsToPersist = [];
    } else if (Array.isArray(professional_service_ids)) {
      const { rows: currentPs } = await db.query<{ professional_service_id: number }>(
        'SELECT professional_service_id FROM product_professional_services WHERE product_id = ?',
        [req.params.id],
      );
      const psErr = await validateProfessionalServiceIds(
        gymId, professional_service_ids, currentPs.map((r) => Number(r.professional_service_id)),
      );
      if (psErr) return res.status(400).json(psErr);
      professionalServiceIdsToPersist = professional_service_ids;
    } // else: type is/stays 'sessions' and the request didn't touch the field — leave existing links untouched.

    // #3689: a One per Member Product cannot keep a link; an untouched link set
    // is read from the table.
    let linkedAfterWrite: number;
    if (professionalServiceIdsToPersist !== undefined) {
      linkedAfterWrite = new Set(professionalServiceIdsToPersist).size;
    } else {
      const { rows: kept } = await db.query<{ n: number }>(
        'SELECT COUNT(*) AS n FROM product_professional_services WHERE product_id = ? AND gym_id = ?',
        [req.params.id, gymId],
      );
      linkedAfterWrite = Number(kept[0]?.n ?? 0);
    }
    // #3689: One per Member after this write (absent keeps the stored flag) forces Individual.
    const onePerMemberAfterWrite = onePerMemberProvided ? Boolean(one_per_member) : Boolean(existing[0].current_one_per_member);
    const sharingDecision = decideProductSharingType({
      requested: sharing_type, type: effectiveType, linkedServiceCount: linkedAfterWrite, onePerMember: onePerMemberAfterWrite,
    });
    if (!sharingDecision.ok) return res.status(400).json({ error: sharingDecision.error, code: sharingDecision.code });
    // #4557: a save that sets the links (the form always sends them) or makes
    // the Product a sessions one must leave a service linked. A partial update
    // that touches neither leaves a legacy unlinked Product editable.
    const savesServiceSelection = effectiveType === SESSION_TYPE
      && (Array.isArray(professional_service_ids) || existing[0].current_type !== SESSION_TYPE);
    if (savesServiceSelection) {
      const serviceRequirement = professionalServiceRequirement({
        type: effectiveType, onePerMember: onePerMemberAfterWrite, linkedServiceCount: linkedAfterWrite,
      });
      if (!serviceRequirement.ok) return res.status(400).json({ error: serviceRequirement.error, code: serviceRequirement.code });
    }

    // #3620: a Product that is a Mandatory line of a Public Product Promotion
    // cannot become Staff Only; the change is refused and both statuses kept.
    const enrollmentConflicts = await conflictsFromProductChange(gymId, Number(req.params.id), enrollment_status ?? null);
    if (enrollmentConflicts.length > 0) {
      return res.status(409).json(staffOnlyMandatoryConflictBody(enrollmentConflicts));
    }

    const { rowCount } = await db.transaction(async (tx) => {
      const { rowCount } = await tx.query(
        `UPDATE products SET
         description               = COALESCE(?, description),
         amount                    = ?,
         billing_frequency         = ?,
         availability              = COALESCE(
           CASE WHEN ? = 'active' THEN 'available' WHEN ? = 'inactive' THEN 'unavailable' ELSE NULL END,
           availability
         ),
         status                    = COALESCE(?, status),
         enrollment_status         = COALESCE(?, enrollment_status),
         -- #832: written for a System item as readily as for a custom one — the
         -- ticket requires the flag to be editable on both kinds — so it is
         -- deliberately not wrapped in the IF(? = 0, ...) is_system guard the
         -- catalogue-shape columns below carry. Its value, with online_product
         -- and mandatory_online, is decideProductOnlineFlags()' (#3743), which
         -- keeps the stored flag when the request does not name it.
         mandatory                 = ?,
         one_time_purchase         = IF(?, ?, one_time_purchase),
         one_per_member            = IF(?, ?, one_per_member),
         online_product            = ?,
         mandatory_online          = ?,
         sharing_type              = COALESCE(?, sharing_type),
         notes                     = ?,
         name                      = COALESCE(IF(? = 0, ?, NULL), name),
         type                      = COALESCE(IF(? = 0, ?, NULL), type),
         units                     = IF(? = 0 AND ? IS NOT NULL, ?, units),
         package_information       = IF(? = 0, ?, package_information),
         validity_days             = IF(?, ?, validity_days),
         tax_rate_id               = COALESCE(?, tax_rate_id),
         tax_behavior              = COALESCE(?, tax_behavior),
         modified_at               = UTC_TIMESTAMP(),
         modified_by               = ?
       WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [
        description ?? null,
        amount ?? null,
        billing_frequency ?? null,
        status ?? null, status ?? null,
        status ?? null,
        enrollment_status ?? null,
        // #3743: the three flags after `decideProductOnlineFlags()` — absent kept the stored value.
        onlineFlags.value.mandatory ? 1 : 0,
        oneTimeProvided ? 1 : 0, one_time_purchase ? 1 : 0,
        onePerMemberProvided ? 1 : 0, one_per_member ? 1 : 0,
        onlineFlags.value.online_product ? 1 : 0,
        onlineFlags.value.mandatory_online ? 1 : 0,
        sharingDecision.value,
        notes ?? null,
        isSystem, name?.trim() ?? null,
        isSystem, type ?? null,
        isSystem, units != null ? Number(units) : null, units != null ? Number(units) : null,
        isSystem, package_information ?? null,
        writeValidity ? 1 : 0, validity.value ?? null,
        tax_rate_id != null ? Number(tax_rate_id) : null,
        tax_behavior ?? null,
          actor,
          req.params.id,
          gymId,
        ],
      );
      if (professionalServiceIdsToPersist !== undefined) {
        await replaceProfessionalServices(tx, gymId, Number(req.params.id), professionalServiceIdsToPersist, gymMembershipId);
      }
      if (translations && (rowCount ?? 0) > 0) {
        await writeProductTranslations('product', tx, Number(req.params.id), translations, cleared);
      }
      // #4397 stage 3: the base (English) Name may be emptied while another language
      // still names the Product; a save that leaves it named in no language is refused.
      // A System Product's name is frozen (and its Charge Type names it), so it is not asked.
      if ((rowCount ?? 0) > 0 && !isSystem) {
        const { rows: named } = await tx.query<{ n: string | null }>(
          `SELECT ${productNameSql('p')} AS n FROM products p WHERE p.id = ? AND p.gym_id = ?`,
          [req.params.id, gymId],
        );
        if (!named[0]?.n) throw Object.assign(new Error('name is required'), { status: 400 });
      }
      return { rowCount };
    });
    if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Not found' });

    // #1715: the image key carries the product's name, so a rename moves it.
    {
      const { rows: imgRows } = await db.query(
        `SELECT ${PRODUCT_IMAGE_COLUMNS} FROM products WHERE id = ? AND gym_id = ?`,
        [req.params.id, gymId],
      );
      if (imgRows[0]?.image_url) {
        await migrateProductImageOnRename(gymId, await gymStorageFolderPrefix(gymId), imgRows[0]);
      }
    }

    const { rows } = await db.query(`${SELECT} WHERE gc.id = ? AND gc.gym_id = ?`, [req.params.id, gymId]);
    const psMap = await loadProfessionalServicesMap([Number(req.params.id)]);
    recordAudit(req, {
      action: 'update',
      entityType: 'product',
      entityId: String(req.params.id),
      entityName: rows[0]?.name ?? rows[0]?.charge_type_name,
      next: { description, amount, billing_frequency, notes, name, type, units, status, enrollment_status, tax_rate_id, tax_behavior, ...(translations ? { translations } : {}), professional_service_ids: professionalServiceIdsToPersist, mandatory: mandatoryProvided ? (mandatory ? 1 : 0) : undefined, online_product: online_product ?? undefined, mandatory_online: mandatory_online ?? undefined },
    });
    res.json((await shapeRows(req, [rows[0]], psMap))[0]);
  } catch (err: any) {
    handleDupEntry(err, res, next, 'A product with this name already exists.');
  }
});

// ─── POST /:id/activate ───────────────────────────────────────────────────────

productsRouter.post('/:id/activate', requireRole('admin'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  try {
    const { rowCount } = await db.query(
      `UPDATE products
       SET status = 'active', availability = 'available',
           modified_at = UTC_TIMESTAMP(), modified_by = ?
       WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [actor, req.params.id, gymId],
    );
    if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Not found' });
    const { rows } = await db.query(`${SELECT} WHERE gc.id = ? AND gc.gym_id = ?`, [req.params.id, gymId]);
    const psMap = await loadProfessionalServicesMap([rows[0].id]);
    recordAudit(req, { action: 'activate', entityType: 'product', entityId: String(req.params.id), entityName: rows[0]?.name ?? rows[0]?.charge_type_name });
    res.json((await shapeRows(req, [rows[0]], psMap))[0]);
  } catch (err) { next(err); }
});

// ─── POST /:id/deactivate ─────────────────────────────────────────────────────

productsRouter.post('/:id/deactivate', requireRole('admin'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  try {
    const { rowCount } = await db.query(
      `UPDATE products
       SET status = 'inactive', availability = 'unavailable',
           modified_at = UTC_TIMESTAMP(), modified_by = ?
       WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [actor, req.params.id, gymId],
    );
    if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Not found' });
    const { rows } = await db.query(`${SELECT} WHERE gc.id = ? AND gc.gym_id = ?`, [req.params.id, gymId]);
    const psMap = await loadProfessionalServicesMap([rows[0].id]);
    recordAudit(req, { action: 'deactivate', entityType: 'product', entityId: String(req.params.id), entityName: rows[0]?.name ?? rows[0]?.charge_type_name });
    res.json((await shapeRows(req, [rows[0]], psMap))[0]);
  } catch (err) { next(err); }
});

// ─── Image (#1715) ────────────────────────────────────────────────────────────
// `POST`/`DELETE /:id/image` are the only writers of `products.image_url` /
// `image_thumbnail_url` (besides Duplicate, which inherits the references). They
// touch nothing else of the product. A System product is a per-gym row, so it is
// handled like any other. Processing and limits are the Member photo's.

async function loadProductForImage(req: Request, res: Response, requirePrefix: boolean) {
  const { gymId } = getTenantContext(req);
  const { rows } = await db.query(
    `SELECT ${PRODUCT_IMAGE_COLUMNS} FROM products WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
    [req.params.id, gymId],
  );
  const row = rows[0];
  if (!row) { res.status(404).json({ error: 'Not found' }); return null; }
  const folderPrefix = await gymStorageFolderPrefix(gymId);
  if (!folderPrefix && requirePrefix) {
    res.status(STORAGE_NOT_INITIALIZED.status).json(STORAGE_NOT_INITIALIZED.body);
    return null;
  }
  return {
    gymId, folderPrefix,
    product: { id: row.id, name: row.name, image_url: row.image_url, image_thumbnail_url: row.image_thumbnail_url },
  };
}

async function readProductForImageAnswer(gymId: string, id: number | string) {
  const { rows } = await db.query(`${SELECT} WHERE gc.id = ? AND gc.gym_id = ?`, [id, gymId]);
  const psMap = await loadProfessionalServicesMap([Number(id)]);
  return attachBenefitCategory(attachProfessionalServices(attachPriceFields(rows[0]), psMap));
}

productsRouter.post('/:id/image', requireRole('admin'), memberImageUploadRateLimit, memberImageBodyParser, async (req, res, next) => {
  try {
    const parsed = await parseMemberImageRequest(req);
    if (isMemberImageRefusal(parsed)) return res.status(parsed.status).json(parsed.body);
    const context = await loadProductForImage(req, res, true);
    if (!context) return;
    const { gymId, product } = context;
    const stored = await storeProductImage({
      gymId, folderPrefix: context.folderPrefix as string, product, images: parsed,
      modifiedBy: resolveRequestActor(getTenantContext(req)),
    });
    if (isMemberImageRefusal(stored)) return res.status(stored.status).json(stored.body);
    recordAudit(req, {
      action: 'update', entityType: 'product', entityId: String(product.id), entityName: product.name,
      previous: { image_url: product.image_url }, next: { image_url: stored.image_url },
    });
    res.json(await readProductForImageAnswer(gymId, product.id));
  } catch (err) { next(err); }
});

productsRouter.delete('/:id/image', requireRole('admin'), async (req, res, next) => {
  try {
    const context = await loadProductForImage(req, res, false);
    if (!context) return;
    const { gymId, folderPrefix, product } = context;
    await clearProductImage({ gymId, folderPrefix, product, modifiedBy: resolveRequestActor(getTenantContext(req)) });
    recordAudit(req, {
      action: 'update', entityType: 'product', entityId: String(product.id), entityName: product.name,
      previous: { image_url: product.image_url }, next: { image_url: null },
    });
    res.json(await readProductForImageAnswer(gymId, product.id));
  } catch (err) { next(err); }
});

// ─── DELETE /:id — soft delete (#3992: custom and imported Products) ─────────

productsRouter.delete('/:id', requireRole('admin'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  try {
    const { rows: existing } = await db.query(
      'SELECT id, is_system, base_product_id, name FROM products WHERE id = ? AND gym_id = ? AND deleted_at IS NULL',
      [req.params.id, gymId],
    );
    if (existing.length === 0) return res.status(404).json({ error: 'Not found' });
    if (!isDeletableProduct(existing[0])) return res.status(403).json({ error: 'System products cannot be deleted.' });

    // #4033: the delete and the deactivation of what configures the Product
    // commit together — the live Plans become Inactive and the Active Promotions
    // are deactivated, so a cancelled confirmation (no request) changes nothing.
    const deactivated = await db.transaction(async (tx) => {
      await tx.query(
        `UPDATE products
         SET deleted_at = UTC_TIMESTAMP(), deleted_by = ?,
             modified_at = UTC_TIMESTAMP(), modified_by = ?
         WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
        [actor, actor, req.params.id, gymId],
      );
      return deactivateDependentsOfProduct(tx, gymId, Number(req.params.id), actor);
    });
    recordAudit(req, {
      action: 'delete',
      entityType: 'product',
      entityId: String(req.params.id),
      entityName: existing[0].name,
    });
    for (const plan of deactivated.plans) {
      recordAudit(req, {
        action: 'update', entityType: 'membership_plan', entityId: String(plan.id), entityName: plan.name,
        previous: { lifecycle_status: plan.previous_status }, next: { lifecycle_status: 'inactive', enrollment_status: 'staff_only' },
      });
    }
    for (const promo of deactivated.promotions) {
      recordAudit(req, {
        action: 'update', entityType: 'promotion', entityId: String(promo.id), entityName: promo.name,
        previous: { lifecycle_status: promo.previous_status }, next: { lifecycle_status: 'inactive' },
      });
    }
    res.status(204).send();
  } catch (err) { next(err); }
});
