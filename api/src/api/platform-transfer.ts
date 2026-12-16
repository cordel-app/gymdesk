import express, { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { db } from '../infra/db';
import { requireSuperadmin } from '../infra/tenantContext';
import { apiRateLimitKey } from '../domain/apiRateLimit';
import {
  StorageOperationError,
  describeStorageError,
  buildStorageObjectUrl,
  getStorageObject,
  isStorageConfigured,
  storageKeyFromObjectUrl,
} from '../infra/storage';
import {
  TRANSFER_ENTITY_TYPES,
  TRANSFER_IMAGE_RATE_LIMIT_WINDOW_MS,
  TransferAction,
  isTransferableObjectKey,
  BASE_PAYMENT_METHOD_TRANSFER_FIELDS,
  BASE_PROFESSIONAL_SERVICE_TRANSFER_FIELDS,
  BASE_NUTRITION_GOAL_TRANSFER_FIELDS,
  BASE_FOOD_TRANSFER_FIELDS,
  BASE_EXERCISE_TRANSFER_FIELDS,
  exerciseGenderFromSlot,
  isValidExerciseSlug,
  parseLookupSlugs,
  BASE_PERSONAL_GOAL_TRANSFER_FIELDS,
  isValidGoalSlug,
  PAYMENT_PROVIDER_TRANSFER_FIELDS,
  isValidEntitySlug,
  isValidMuscleSlug,
  muscleSexFromSlot,
  parseSlugTransferRecord,
  parseMuscleTransferRecord,
  transferImageRateLimitMax,
  GYM_TRANSFER_FIELDS,
  BASE_MEAL_TRANSFER_FIELDS,
  isValidThemeTransferSlug,
  parseBaseThemeTransferRecord,
  themeMembersSlotFromTransferSlot,
} from '../domain/entityTransfer';
import {
  createBaseTheme,
  loadBaseTheme,
  removeBaseThemeHomeImage,
  removeBaseThemeLogo,
  removeBaseThemeLogoSymbol,
  removeBaseThemeMembersImage,
  updateBaseTheme,
  uploadBaseThemeHomeImage,
  uploadBaseThemeLogo,
  uploadBaseThemeLogoSymbol,
  uploadBaseThemeMembersImage,
} from './themes';
import { loadPlatformMemberImagesByTheme } from './theme-member-images';
import { MEMBER_IMAGE_MIME_TYPES, MEMBER_IMAGE_SLOTS, bytesMatchImageMime } from '../domain/themeMemberImages';
import { LOGO_SYMBOL_MAX_BYTES } from './theme-logo-symbol';
import { createGym, loadPlatformGym, updateGym } from './gyms';
import {
  createBaseMeal,
  loadBaseMeal,
  loadBaseMealForImage,
  storeBaseMealImageFromRequest,
  updateBaseMeal,
} from './platform-base-meals';
import { muscleImageMaxBytes } from '../domain/muscleImages';
import { muscleTranslationsExpr, withMuscleTranslations } from '../domain/muscleTranslations';
import {
  MuscleRow,
  createMuscle,
  readMuscle,
  storeMuscleImage,
  updateMuscleContent,
} from './platform-muscles';
import { logger } from '../lib/logger';
import { ProviderRow, createPaymentProvider, loadProvider, shapeProvider, updatePaymentProvider } from './payment-providers';
import {
  createBasePaymentMethod,
  loadAllBasePaymentMethods,
  loadBasePaymentMethod,
  storeBasePaymentMethodImage,
  updateBasePaymentMethod,
} from './platform-base-payment-methods';
import { memberImageBodyParser } from './member-image-storage';
import {
  createBaseProfessionalService,
  loadBaseProfessionalService,
  storeBaseProfessionalServiceImage,
  updateBaseProfessionalService,
} from './platform-professional-services';
import { attachTranslations } from './professional-service-translations';
import {
  createBasePersonalGoal,
  loadBasePersonalGoal,
  storeBasePersonalGoalImage,
  updateBasePersonalGoal,
} from './platform-base-personal-goals';
import {
  createBaseNutritionGoal,
  loadBaseNutritionGoal,
  storeBaseNutritionGoalImage,
  updateBaseNutritionGoal,
} from './platform-base-nutrition-goals';
import { BASE_LOCALE } from '../infra/locale';
import { loadCategoriesMap, loadQualitiesMap, loadTranslationsMap, BASE_FOOD_TABLES } from '../domain/nutritionLibrary';
import { loadDescriptionTranslationsMap } from '../domain/nutritionDescriptionTranslations';
import {
  createBaseFood,
  loadBaseFood,
  storeBaseFoodImage,
  updateBaseFood,
} from './platform-base-nutrition-library';
import { nutritionImageBodyParser } from './nutrition-image-storage';
import {
  baseExerciseMedia,
  createBaseExercise,
  loadBaseExercise,
  updateBaseExercise,
} from './platform-exercises';
import { respondMetricRemoval } from './exercise-result-types';
import { exerciseImageMaxBytes } from '../domain/exerciseGenderMedia';
import { BASE_EXERCISE_TABLES as BX } from '../domain/exerciseTables';
import { MUSCLE_SLUG_SQL } from './exercise-muscles';

/**
 * #2952 — Cordel → Export / Import, the API half (superadmin only). The Admin
 * builds and reads the ZIP itself, one entity at a time, so it can show progress
 * and keep going past a failed entity; these routes are what it calls:
 *
 *  - `GET /types` — the entity types that can be moved (the Admin's checkboxes).
 *  - `GET /<type>` — every entity of a type as an export record: `slug`, the
 *    entity's own content and the stored URL of each image.
 *  - `GET /object?url=` — the bytes of one exported image, read back through the
 *    API (a platform object only), so the archive carries the files themselves.
 *  - `POST /<type>` — one imported entity, upserted by `slug`: created through the
 *    entity's own creator when no row carries the slug, otherwise its content
 *    written through the entity's own updater. Relationships are never touched.
 *  - `POST /<type>/:slug/image/:slot` — one imported image, processed and stored
 *    by the entity's own image writer exactly as an editor upload is.
 */
export const platformTransferRouter = Router();

platformTransferRouter.get('/types', requireSuperadmin, (_req, res) => {
  res.json({ types: TRANSFER_ENTITY_TYPES });
});

platformTransferRouter.get('/object', requireSuperadmin, async (req, res, next) => {
  try {
    const url = typeof req.query.url === 'string' ? req.query.url : '';
    const key = storageKeyFromObjectUrl(url);
    if (!isTransferableObjectKey(key)) return res.status(404).json({ error: 'Object not found' });
    if (!isStorageConfigured()) return res.status(503).json({ error: 'Cloudflare storage has not been configured for this deployment' });
    try {
      const object = await getStorageObject(key);
      res.setHeader('Content-Type', object.contentType ?? 'application/octet-stream');
      res.send(object.body);
    } catch (err: any) {
      const details = err instanceof StorageOperationError ? err.details : describeStorageError(err, { operation: 'getStorageObject', key });
      logger.warn({ err, details }, 'Export could not read a stored object');
      return res.status(502).json({ error: `Failed to read image: ${details.message}`, details });
    }
  } catch (err) { next(err); }
});

// ── Muscles ─────────────────────────────────────────────────────────────────

platformTransferRouter.get('/muscles', requireSuperadmin, async (_req, res, next) => {
  try {
    const { rows } = await db.query<any>(
      `SELECT m.*, ${muscleTranslationsExpr('m')} FROM muscles m ORDER BY m.slug ASC`,
    );
    res.json({
      type: 'muscles',
      entities: rows.map((raw: any) => {
        const m = withMuscleTranslations(raw);
        return {
          slug: m.slug,
          data: { name: m.name, translations: m.translations ?? {} },
          images: { male: m.image_male_url ?? null, female: m.image_female_url ?? null },
        };
      }),
    });
  } catch (err) { next(err); }
});

platformTransferRouter.post('/muscles', requireSuperadmin, async (req, res, next) => {
  try {
    const parsed = parseMuscleTransferRecord(req.body);
    if ('error' in parsed) return res.status(400).json({ error: parsed.error });
    const { slug, name, translations } = parsed.record;
    const existing = await db.query<MuscleRow>('SELECT * FROM muscles WHERE slug = ?', [slug]);
    const muscle = existing.rows[0];
    let action: TransferAction;
    let result;
    if (muscle) {
      action = 'updated';
      result = await updateMuscleContent(req, muscle, { name, translations });
    } else {
      action = 'created';
      result = await createMuscle(req, { slug, name, translations });
    }
    if (!result.ok) return res.status(result.status).json(result.body);
    res.status(action === 'created' ? 201 : 200).json({ action, entity: await readMuscle(result.id) });
  } catch (err) { next(err); }
});

/**
 * The import uploads many images in one run, so it has a budget of its own,
 * keyed on the signed-in person exactly as every upload limiter is (#1395).
 * Each image is still decoded and re-encoded by the entity's own processor.
 */
const transferImageLimiter = rateLimit({
  windowMs: TRANSFER_IMAGE_RATE_LIMIT_WINDOW_MS,
  limit: transferImageRateLimitMax(),
  keyGenerator: (req) => apiRateLimitKey(req.headers.authorization, ipKeyGenerator(req.ip ?? '')),
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).json({ error: 'Too many image uploads. Please try again later.' }),
}) as unknown as express.RequestHandler;

const transferImageBodyParser = express.raw({
  type: (req) => (req.headers['content-type'] ?? '').startsWith('image/'),
  limit: muscleImageMaxBytes() + 64 * 1024,
});

platformTransferRouter.post(
  '/muscles/:slug/image/:slot',
  requireSuperadmin,
  transferImageLimiter,
  transferImageBodyParser,
  async (req, res, next) => {
    try {
      const sex = muscleSexFromSlot(String(req.params.slot));
      if (!sex) return res.status(400).json({ error: 'slot must be "male" or "female"' });
      if (!isValidMuscleSlug(req.params.slug)) return res.status(404).json({ error: 'Muscle not found' });
      const mime = req.headers['content-type']?.split(';')[0]?.trim() ?? '';
      if (!mime.startsWith('image/')) {
        return res.status(415).json({ error: 'Unsupported content type. Send the picture as an image/* body' });
      }
      // `req.body` is whatever a parser left there, and a request can make that a
      // string or an array — both carry a `length`, so only a Buffer is image bytes.
      const raw: unknown = req.body;
      if (typeof raw === 'string' || Array.isArray(raw) || !Buffer.isBuffer(raw)) {
        return res.status(400).json({ error: 'Request body must be raw image bytes' });
      }
      const original: Buffer = raw;
      const { rows } = await db.query<MuscleRow>('SELECT * FROM muscles WHERE slug = ?', [req.params.slug]);
      if (!rows[0]) return res.status(404).json({ error: 'Muscle not found' });
      const result = await storeMuscleImage(req, rows[0], sex, original);
      if (!result.ok) return res.status(result.status).json(result.body);
      res.json({ entity: await readMuscle(result.id) });
    } catch (err) { next(err); }
  },
);

/**
 * A row found by an imported slug that was soft-deleted is not restored: an
 * import updates what exists and creates what does not, and the slug of a
 * deleted row is still taken (#2951), so the entity is reported as failed.
 */
const DELETED_REFUSAL = { error: 'An entity with this slug was deleted; restore it before importing' };

// ── Payment Providers (stage 2) ─────────────────────────────────────────────

platformTransferRouter.get('/payment_providers', requireSuperadmin, async (_req, res, next) => {
  try {
    const { rows } = await db.query<ProviderRow>(
      'SELECT * FROM payment_providers WHERE deleted_at IS NULL ORDER BY slug ASC',
    );
    res.json({
      type: 'payment_providers',
      entities: rows.map((p) => ({
        slug: p.slug,
        data: { name: p.name, provider_key: p.provider_key, description: p.description, status: p.status },
        images: {},
      })),
    });
  } catch (err) { next(err); }
});

platformTransferRouter.post('/payment_providers', requireSuperadmin, async (req, res, next) => {
  try {
    const parsed = parseSlugTransferRecord(req.body, PAYMENT_PROVIDER_TRANSFER_FIELDS);
    if ('error' in parsed) return res.status(400).json({ error: parsed.error });
    const { slug, input } = parsed.record;
    const { rows } = await db.query<ProviderRow>('SELECT id, deleted_at FROM payment_providers WHERE slug = ?', [slug]);
    const found = rows[0];
    if (found?.deleted_at) return res.status(409).json(DELETED_REFUSAL);
    let action: TransferAction;
    let result;
    if (found) {
      action = 'updated';
      const existing = await loadProvider(found.id);
      result = await updatePaymentProvider(req, existing!, input);
    } else {
      action = 'created';
      result = await createPaymentProvider(req, input, { slug });
    }
    if (!result.ok) return res.status(result.status).json(result.body);
    const row = await loadProvider(result.id);
    res.status(action === 'created' ? 201 : 200).json({ action, entity: shapeProvider(row!) });
  } catch (err) { next(err); }
});

// ── Base Payment Methods (stage 2) ──────────────────────────────────────────

platformTransferRouter.get('/base_payment_methods', requireSuperadmin, async (_req, res, next) => {
  try {
    const rows = await loadAllBasePaymentMethods(BASE_LOCALE);
    res.json({
      type: 'base_payment_methods',
      entities: rows.filter((m) => !m.deleted_at).map((m) => ({
        slug: m.slug,
        // The stored URLs are informational (#3373): an import never writes them,
        // it restores the images by uploading the archived master through the
        // method's own image writer, which makes the thumbnail again.
        data: {
          code: m.code, status: m.status, translations: m.translations,
          image_url: m.image_url ?? null, image_thumbnail_url: m.image_thumbnail_url ?? null,
        },
        images: { image: m.image_url ?? null },
        thumbnails: { image: m.image_thumbnail_url ?? null },
      })),
    });
  } catch (err) { next(err); }
});

async function findBasePaymentMethodBySlug(slug: string) {
  const { rows } = await db.query<{ id: number; deleted_at: string | null }>(
    'SELECT id, deleted_at FROM base_payment_methods WHERE slug = ?', [slug],
  );
  return rows[0] ?? null;
}

platformTransferRouter.post('/base_payment_methods', requireSuperadmin, async (req, res, next) => {
  try {
    const parsed = parseSlugTransferRecord(req.body, BASE_PAYMENT_METHOD_TRANSFER_FIELDS);
    if ('error' in parsed) return res.status(400).json({ error: parsed.error });
    const { slug, input } = parsed.record;
    const found = await findBasePaymentMethodBySlug(slug);
    if (found?.deleted_at) return res.status(409).json(DELETED_REFUSAL);
    let action: TransferAction;
    let result;
    if (found) {
      action = 'updated';
      const existing = await loadBasePaymentMethod(found.id, BASE_LOCALE);
      // The code is the method's stable identifier (#1663): an update never
      // writes it, and an archive naming another code for this slug is refused.
      result = await updateBasePaymentMethod(req, existing!, input);
    } else {
      action = 'created';
      result = await createBasePaymentMethod(req, input, { slug });
    }
    if (!result.ok) return res.status(result.status).json(result.body);
    res.status(action === 'created' ? 201 : 200)
      .json({ action, entity: await loadBasePaymentMethod(result.id, BASE_LOCALE) });
  } catch (err) { next(err); }
});

platformTransferRouter.post(
  '/base_payment_methods/:slug/image/:slot',
  requireSuperadmin,
  transferImageLimiter,
  memberImageBodyParser,
  async (req, res, next) => {
    try {
      if (req.params.slot !== 'image') return res.status(400).json({ error: 'slot must be "image"' });
      if (!isValidEntitySlug(req.params.slug)) return res.status(404).json({ error: 'Payment method not found' });
      const found = await findBasePaymentMethodBySlug(req.params.slug);
      if (!found || found.deleted_at) return res.status(404).json({ error: 'Payment method not found' });
      const existing = await loadBasePaymentMethod(found.id, BASE_LOCALE);
      const result = await storeBasePaymentMethodImage(req, existing!);
      if (!result.ok) return res.status(result.status).json(result.body);
      res.json({ entity: await loadBasePaymentMethod(found.id, BASE_LOCALE) });
    } catch (err) { next(err); }
  },
);

// ── Base Professional Services (stage 3) ────────────────────────────────────

platformTransferRouter.get('/base_professional_services', requireSuperadmin, async (_req, res, next) => {
  try {
    const { rows } = await db.query<any>(
      `SELECT id, slug, name, description, max_capacity, min_participants, booking_type, sharing_type, image_url
         FROM professional_services
        WHERE gym_id IS NULL AND deleted_at IS NULL
        ORDER BY slug ASC`,
    );
    const shaped = await attachTranslations(rows, BASE_LOCALE);
    res.json({
      type: 'base_professional_services',
      entities: shaped.map((s) => ({
        slug: s.slug,
        data: {
          name: s.name,
          description: s.description,
          max_capacity: s.max_capacity,
          min_participants: s.min_participants,
          booking_type: s.booking_type,
          sharing_type: s.sharing_type,
          translations: s.translations,
        },
        images: { image: s.image_url ?? null },
      })),
    });
  } catch (err) { next(err); }
});

/** The Base catalogue is one slug scope (`gym_id IS NULL`, #2951 stage 4), deleted rows included. */
async function findBaseProfessionalServiceBySlug(slug: string) {
  const { rows } = await db.query<{ id: number; deleted_at: string | null }>(
    'SELECT id, deleted_at FROM professional_services WHERE gym_id IS NULL AND slug = ?', [slug],
  );
  return rows[0] ?? null;
}

platformTransferRouter.post('/base_professional_services', requireSuperadmin, async (req, res, next) => {
  try {
    const parsed = parseSlugTransferRecord(req.body, BASE_PROFESSIONAL_SERVICE_TRANSFER_FIELDS);
    if ('error' in parsed) return res.status(400).json({ error: parsed.error });
    const { slug, input } = parsed.record;
    const found = await findBaseProfessionalServiceBySlug(slug);
    if (found?.deleted_at) return res.status(409).json(DELETED_REFUSAL);
    let action: TransferAction;
    let result;
    if (found) {
      action = 'updated';
      const existing = await loadBaseProfessionalService(found.id, BASE_LOCALE);
      result = await updateBaseProfessionalService(req, existing!, input);
    } else {
      action = 'created';
      result = await createBaseProfessionalService(req, input, { slug });
    }
    if (!result.ok) return res.status(result.status).json(result.body);
    res.status(action === 'created' ? 201 : 200)
      .json({ action, entity: await loadBaseProfessionalService(result.id, BASE_LOCALE) });
  } catch (err) { next(err); }
});

platformTransferRouter.post(
  '/base_professional_services/:slug/image/:slot',
  requireSuperadmin,
  transferImageLimiter,
  memberImageBodyParser,
  async (req, res, next) => {
    try {
      if (req.params.slot !== 'image') return res.status(400).json({ error: 'slot must be "image"' });
      if (!isValidEntitySlug(req.params.slug)) return res.status(404).json({ error: 'Professional service not found' });
      const found = await findBaseProfessionalServiceBySlug(req.params.slug);
      if (!found || found.deleted_at) return res.status(404).json({ error: 'Professional service not found' });
      const existing = await loadBaseProfessionalService(found.id, BASE_LOCALE);
      const result = await storeBaseProfessionalServiceImage(req, existing!);
      if (!result.ok) return res.status(result.status).json(result.body);
      res.json({ entity: await loadBaseProfessionalService(found.id, BASE_LOCALE) });
    } catch (err) { next(err); }
  },
);

// ── Base Goals (stage 4) ────────────────────────────────────────────────────

type GoalWriteResult = { ok: true; id: number } | { ok: false; status: number; body: Record<string, unknown> };

interface BaseGoalTransfer {
  type: 'base_personal_goals' | 'base_nutrition_goals';
  table: 'base_personal_goals' | 'base_nutrition_goals';
  fields: readonly string[];
  /** The archive's `data` for one goal as the reads answer it. */
  data: (goal: any) => Record<string, unknown>;
  load: (id: number) => Promise<any>;
  create: (req: any, body: Record<string, any>, opts: { slug: string }) => Promise<GoalWriteResult>;
  update: (req: any, id: number, body: Record<string, any>) => Promise<GoalWriteResult>;
  storeImage: (req: any, goal: { id: number; name: string; image_url: string | null; image_thumbnail_url: string | null })
    => Promise<GoalWriteResult>;
}

/**
 * A goal's translations as an archive carries them: `{ <locale>: { name, description } }`,
 * the shape the goal writers take back (absent keeps, `{}` clears).
 */
function goalTranslationsForArchive(translations: unknown): Record<string, { name: string; description: string | null }> {
  const out: Record<string, { name: string; description: string | null }> = {};
  if (!translations || typeof translations !== 'object') return out;
  for (const [locale, entry] of Object.entries(translations as Record<string, any>)) {
    if (entry && typeof entry.name === 'string') out[locale] = { name: entry.name, description: entry.description ?? null };
  }
  return out;
}

const BASE_GOAL_TRANSFERS: BaseGoalTransfer[] = [
  {
    type: 'base_personal_goals',
    table: 'base_personal_goals',
    fields: BASE_PERSONAL_GOAL_TRANSFER_FIELDS,
    data: (g) => ({
      name: g.name,
      description: g.description ?? null,
      target_value: g.target_value ?? null,
      target_unit: g.target_unit ?? null,
      target_type: g.target_type ?? 'absolute',
      translations: goalTranslationsForArchive(g.translations),
    }),
    load: (id) => loadBasePersonalGoal(id),
    create: createBasePersonalGoal,
    update: updateBasePersonalGoal,
    storeImage: storeBasePersonalGoalImage,
  },
  {
    type: 'base_nutrition_goals',
    table: 'base_nutrition_goals',
    fields: BASE_NUTRITION_GOAL_TRANSFER_FIELDS,
    data: (g) => ({
      name: g.name,
      description: g.description ?? null,
      translations: goalTranslationsForArchive(g.translations),
    }),
    load: (id) => loadBaseNutritionGoal(id),
    create: createBaseNutritionGoal,
    update: updateBaseNutritionGoal,
    storeImage: storeBaseNutritionGoalImage,
  },
];

/**
 * A Base goal's slug is unique among the Base goals of its kind, deleted rows
 * included (#2951 stage 3); a live row is preferred should an older deleted one
 * share it.
 */
async function findBaseGoalBySlug(table: BaseGoalTransfer['table'], slug: string) {
  const { rows } = await db.query<{ id: number; deleted_at: string | null }>(
    `SELECT id, deleted_at FROM ${table} WHERE slug = ? ORDER BY deleted_at IS NULL DESC, id ASC LIMIT 1`, [slug],
  );
  return rows[0] ?? null;
}

for (const goal of BASE_GOAL_TRANSFERS) {
  platformTransferRouter.get(`/${goal.type}`, requireSuperadmin, async (_req, res, next) => {
    try {
      const { rows } = await db.query<{ id: number }>(
        `SELECT id FROM ${goal.table} WHERE deleted_at IS NULL ORDER BY slug ASC`,
      );
      const entities = [];
      for (const { id } of rows) {
        const g = await goal.load(id);
        if (!g) continue;
        entities.push({ slug: g.slug, data: goal.data(g), images: { image: g.image_url ?? null } });
      }
      res.json({ type: goal.type, entities });
    } catch (err) { next(err); }
  });

  platformTransferRouter.post(`/${goal.type}`, requireSuperadmin, async (req, res, next) => {
    try {
      const parsed = parseSlugTransferRecord(req.body, goal.fields, { goalSlug: true });
      if ('error' in parsed) return res.status(400).json({ error: parsed.error });
      const { slug, input } = parsed.record;
      const found = await findBaseGoalBySlug(goal.table, slug);
      if (found?.deleted_at) return res.status(409).json(DELETED_REFUSAL);
      let action: TransferAction;
      let result: GoalWriteResult;
      if (found) {
        action = 'updated';
        result = await goal.update(req, found.id, input);
      } else {
        action = 'created';
        result = await goal.create(req, input, { slug });
      }
      if (!result.ok) return res.status(result.status).json(result.body);
      res.status(action === 'created' ? 201 : 200).json({ action, entity: await goal.load(result.id) });
    } catch (err) { next(err); }
  });

  platformTransferRouter.post(
    `/${goal.type}/:slug/image/:slot`,
    requireSuperadmin,
    transferImageLimiter,
    memberImageBodyParser,
    async (req, res, next) => {
      try {
        if (req.params.slot !== 'image') return res.status(400).json({ error: 'slot must be "image"' });
        if (!isValidGoalSlug(req.params.slug)) return res.status(404).json({ error: 'Goal not found' });
        const found = await findBaseGoalBySlug(goal.table, req.params.slug);
        if (!found || found.deleted_at) return res.status(404).json({ error: 'Goal not found' });
        const existing = await goal.load(found.id);
        const result = await goal.storeImage(req, {
          id: existing.id, name: existing.name,
          image_url: existing.image_url ?? null, image_thumbnail_url: existing.image_thumbnail_url ?? null,
        });
        if (!result.ok) return res.status(result.status).json(result.body);
        res.json({ entity: await goal.load(found.id) });
      } catch (err) { next(err); }
    },
  );
}

// ── Base Nutrition Library (stage 5) ────────────────────────────────────────

platformTransferRouter.get('/base_nutrition_library', requireSuperadmin, async (_req, res, next) => {
  try {
    const { rows } = await db.query<{ id: number; slug: string; name: string; description: string | null; image_url: string | null }>(
      `SELECT id, slug, name, description, image_url
         FROM base_nutrition_library_items
        WHERE deleted_at IS NULL
        ORDER BY slug ASC`,
    );
    const ids = rows.map((r) => r.id);
    const [categories, qualities, translations, descriptions] = await Promise.all([
      loadCategoriesMap(ids, BASE_FOOD_TABLES), loadQualitiesMap(ids, BASE_FOOD_TABLES),
      loadTranslationsMap(ids, BASE_FOOD_TABLES), loadDescriptionTranslationsMap(ids, BASE_FOOD_TABLES),
    ]);
    res.json({
      type: 'base_nutrition_library',
      entities: rows.map((f) => ({
        slug: f.slug,
        data: {
          name: f.name,
          description: f.description ?? null,
          translations: translations[f.id] ?? {},
          description_translations: descriptions[f.id] ?? {},
          category_slugs: (categories[f.id] ?? []).map((c) => c.slug),
          quality_slugs: (qualities[f.id] ?? []).map((q) => q.slug),
        },
        images: { image: f.image_url ?? null },
      })),
    });
  } catch (err) { next(err); }
});

/** A food's slug is unique among the Base foods, deleted rows included (#2951 stage 5). */
async function findBaseFoodBySlug(slug: string) {
  const { rows } = await db.query<{ id: number; deleted_at: string | null }>(
    'SELECT id, deleted_at FROM base_nutrition_library_items WHERE slug = ?', [slug],
  );
  return rows[0] ?? null;
}

/** Resolves lookup slugs to ids; `{ error }` names the first slug no row carries. */
async function lookupIdsBySlug(
  table: 'nutrition_library_categories' | 'nutritional_qualities',
  slugs: string[],
  field: string,
): Promise<{ ids: number[] } | { error: string }> {
  if (slugs.length === 0) return { ids: [] };
  const { rows } = await db.query<{ id: number; slug: string }>(
    `SELECT id, slug FROM ${table} WHERE slug IN (${slugs.map(() => '?').join(',')})`, slugs,
  );
  const bySlug = new Map(rows.map((r) => [r.slug, r.id]));
  const missing = slugs.find((s) => !bySlug.has(s));
  if (missing) return { error: `${field} names an unknown slug: ${missing}` };
  return { ids: slugs.map((s) => bySlug.get(s)!) };
}

platformTransferRouter.post('/base_nutrition_library', requireSuperadmin, async (req, res, next) => {
  try {
    const parsed = parseSlugTransferRecord(req.body, BASE_FOOD_TRANSFER_FIELDS);
    if ('error' in parsed) return res.status(400).json({ error: parsed.error });
    const { slug, input } = parsed.record;
    const categories = parseLookupSlugs(req.body.category_slugs, 'category_slugs');
    if ('error' in categories) return res.status(400).json({ error: categories.error });
    const qualities = parseLookupSlugs(req.body.quality_slugs, 'quality_slugs');
    if ('error' in qualities) return res.status(400).json({ error: qualities.error });
    const found = await findBaseFoodBySlug(slug);
    if (found?.deleted_at) return res.status(409).json(DELETED_REFUSAL);
    let action: TransferAction;
    let result;
    if (found) {
      // An update writes the food's own content; its categories and qualities are
      // relationships and are left exactly as they are.
      action = 'updated';
      result = await updateBaseFood(req, found.id, input);
    } else {
      action = 'created';
      const categoryIds = await lookupIdsBySlug('nutrition_library_categories', categories.slugs ?? [], 'category_slugs');
      if ('error' in categoryIds) return res.status(400).json({ error: categoryIds.error });
      const qualityIds = await lookupIdsBySlug('nutritional_qualities', qualities.slugs ?? [], 'quality_slugs');
      if ('error' in qualityIds) return res.status(400).json({ error: qualityIds.error });
      result = await createBaseFood(req, { ...input, category_ids: categoryIds.ids, quality_ids: qualityIds.ids }, { slug });
    }
    if (!result.ok) return res.status(result.status).json(result.body);
    res.status(action === 'created' ? 201 : 200)
      .json({ action, entity: await loadBaseFood(result.id, BASE_LOCALE) });
  } catch (err) { next(err); }
});

platformTransferRouter.post(
  '/base_nutrition_library/:slug/image/:slot',
  requireSuperadmin,
  transferImageLimiter,
  nutritionImageBodyParser,
  async (req, res, next) => {
    try {
      if (req.params.slot !== 'image') return res.status(400).json({ error: 'slot must be "image"' });
      if (!isValidEntitySlug(req.params.slug)) return res.status(404).json({ error: 'Food not found' });
      const found = await findBaseFoodBySlug(req.params.slug);
      if (!found || found.deleted_at) return res.status(404).json({ error: 'Food not found' });
      const result = await storeBaseFoodImage(req, found.id);
      if (!result.ok) return res.status(result.status).json(result.body);
      res.json({ entity: await loadBaseFood(found.id, BASE_LOCALE) });
    } catch (err) { next(err); }
  },
);

// ── Base Exercises (stage 6) ────────────────────────────────────────────────

platformTransferRouter.get('/base_exercises', requireSuperadmin, async (req, res, next) => {
  try {
    const { rows } = await db.query<{ id: number; slug: string }>(
      `SELECT id, slug FROM ${BX.exercises} WHERE status != 'deleted' ORDER BY slug ASC`,
    );
    const ids = rows.map((r) => r.id);
    const muscles = new Map<number, { key: string; role: string }[]>();
    const resultTypes = new Map<number, string[]>();
    if (ids.length > 0) {
      const marks = ids.map(() => '?').join(',');
      const { rows: muscleRows } = await db.query<{ exercise_id: number; key: string; role: string }>(
        `SELECT em.exercise_id, ${MUSCLE_SLUG_SQL} AS \`key\`, em.role
           FROM ${BX.muscles} em WHERE em.exercise_id IN (${marks}) ORDER BY em.exercise_id, em.role, \`key\``,
        ids,
      );
      for (const m of muscleRows) {
        if (!m.key) continue;
        muscles.set(m.exercise_id, [...(muscles.get(m.exercise_id) ?? []), { key: m.key, role: m.role }]);
      }
      const { rows: metricRows } = await db.query<{ exercise_id: number; slug: string }>(
        `SELECT eart.exercise_id, rt.slug
           FROM ${BX.resultTypes} eart JOIN result_types rt ON rt.id = eart.result_type_id
          WHERE eart.exercise_id IN (${marks}) ORDER BY eart.exercise_id, rt.id`,
        ids,
      );
      for (const m of metricRows) resultTypes.set(m.exercise_id, [...(resultTypes.get(m.exercise_id) ?? []), m.slug]);
    }
    const entities = [];
    for (const { id } of rows) {
      const e: any = await loadBaseExercise(req, id);
      if (!e) continue;
      entities.push({
        slug: e.slug,
        data: {
          name: e.name,
          description: e.description ?? null,
          short_description: e.short_description ?? null,
          category: e.category ?? null,
          equipment: e.equipment ?? null,
          min_reps_default: e.min_reps_default ?? null,
          max_reps_default: e.max_reps_default ?? null,
          rest_default_seconds: e.rest_default_seconds ?? null,
          sets_default: e.sets_default ?? null,
          status: e.status,
          translations: e.translations ?? {},
          description_translations: e.description_translations ?? {},
          muscles: muscles.get(id) ?? [],
          result_type_slugs: resultTypes.get(id) ?? [],
        },
        images: { image_male: e.image_male_url ?? null, image_female: e.image_female_url ?? null },
      });
    }
    res.json({ type: 'base_exercises', entities });
  } catch (err) { next(err); }
});

/** A Base Exercise's slug is unique within `base_exercises`, deleted rows included (#2951 stage 2). */
async function findBaseExerciseBySlug(slug: string) {
  const { rows } = await db.query<{ id: number; status: string }>(
    `SELECT id, status FROM ${BX.exercises} WHERE slug = ? ORDER BY id DESC LIMIT 1`, [slug],
  );
  return rows[0] ?? null;
}

/** Resolves Recorded Metric slugs to `result_types` ids; `{ error }` names the first unknown one. */
async function resultTypeIdsBySlug(slugs: string[]): Promise<{ ids: number[] } | { error: string }> {
  if (slugs.length === 0) return { ids: [] };
  const { rows } = await db.query<{ id: number; slug: string }>(
    `SELECT id, slug FROM result_types WHERE slug IN (${slugs.map(() => '?').join(',')})`, slugs,
  );
  const bySlug = new Map(rows.map((r) => [r.slug, r.id]));
  const missing = slugs.find((s) => !bySlug.has(s));
  if (missing) return { error: `result_type_slugs names an unknown slug: ${missing}` };
  return { ids: slugs.map((s) => bySlug.get(s)!) };
}

platformTransferRouter.post('/base_exercises', requireSuperadmin, async (req, res, next) => {
  try {
    const parsed = parseSlugTransferRecord(req.body, BASE_EXERCISE_TRANSFER_FIELDS, { exerciseSlug: true });
    if ('error' in parsed) return res.status(400).json({ error: parsed.error });
    const { slug, input } = parsed.record;
    const metrics = parseLookupSlugs(req.body.result_type_slugs, 'result_type_slugs');
    if ('error' in metrics) return res.status(400).json({ error: metrics.error });
    const found = await findBaseExerciseBySlug(slug);
    if (found?.status === 'deleted') return res.status(409).json(DELETED_REFUSAL);
    let action: TransferAction;
    let result;
    if (found) {
      // An update writes the exercise's own content; its muscles and Recorded
      // Metrics are relationships and are left exactly as they are.
      action = 'updated';
      result = await updateBaseExercise(req, found.id, input);
    } else {
      action = 'created';
      const create: Record<string, unknown> = { ...input };
      if (req.body.muscles !== undefined) create.muscles = req.body.muscles;
      if (metrics.slugs && metrics.slugs.length > 0) {
        const ids = await resultTypeIdsBySlug(metrics.slugs);
        if ('error' in ids) return res.status(400).json({ error: ids.error });
        create.allowed_result_type_ids = ids.ids;
      }
      result = await createBaseExercise(req, create, { slug });
    }
    if (!result.ok) return res.status(result.status).json(result.body);
    res.status(action === 'created' ? 201 : 200).json({ action, entity: await loadBaseExercise(req, result.id) });
  } catch (err) { if (respondMetricRemoval(err, res)) return; next(err); }
});

const exerciseTransferImageBodyParser = express.raw({
  type: (req) => (req.headers['content-type'] ?? '').startsWith('image/'),
  limit: exerciseImageMaxBytes() + 64 * 1024,
});

platformTransferRouter.post(
  '/base_exercises/:slug/image/:slot',
  requireSuperadmin,
  transferImageLimiter,
  exerciseTransferImageBodyParser,
  async (req, res, next) => {
    try {
      const gender = exerciseGenderFromSlot(String(req.params.slot));
      if (!gender) return res.status(400).json({ error: 'slot must be "image_male" or "image_female"' });
      if (!isValidExerciseSlug(req.params.slug)) return res.status(404).json({ error: 'Exercise not found' });
      const raw: unknown = req.body;
      if (typeof raw === 'string' || Array.isArray(raw) || !Buffer.isBuffer(raw) || raw.length === 0) {
        return res.status(400).json({ error: 'Request body must be raw image bytes' });
      }
      const found = await findBaseExerciseBySlug(req.params.slug);
      if (!found || found.status === 'deleted') return res.status(404).json({ error: 'Exercise not found' });
      // The exercise's own image writer: the same processing, keys, sweep and audit
      // row as an editor upload; it answers with the exercise.
      await baseExerciseMedia.storeImage(req, res, found.id, gender, raw);
    } catch (err) { next(err); }
  },
);

// ── Gyms (stage 7) ──────────────────────────────────────────────────────────

/**
 * A gym is moved as its own general fields only. An update writes them through
 * the gym's own updater and never its theme, payment provider, storage prefix,
 * fiscal or localization settings; a created gym is seeded exactly as one made
 * from Cordel → Gyms (default payment provider, a Center, the default Products…).
 */
platformTransferRouter.get('/gyms', requireSuperadmin, async (_req, res, next) => {
  try {
    const { rows } = await db.query<any>(
      'SELECT slug, name, description, plan, status FROM gyms WHERE deleted_at IS NULL ORDER BY slug ASC',
    );
    res.json({
      type: 'gyms',
      entities: rows.map((g: any) => ({
        slug: g.slug,
        data: { name: g.name, description: g.description ?? null, plan: g.plan, status: g.status },
        images: {},
      })),
    });
  } catch (err) { next(err); }
});

platformTransferRouter.post('/gyms', requireSuperadmin, async (req, res, next) => {
  try {
    const parsed = parseSlugTransferRecord(req.body, GYM_TRANSFER_FIELDS);
    if ('error' in parsed) return res.status(400).json({ error: parsed.error });
    const { slug, input } = parsed.record;
    const { rows } = await db.query<{ id: string; deleted_at: string | null }>(
      'SELECT id, deleted_at FROM gyms WHERE slug = ?', [slug],
    );
    const found = rows[0];
    if (found?.deleted_at) return res.status(409).json(DELETED_REFUSAL);
    const { plan, ...content } = input;
    if (content.status !== undefined && !['active', 'inactive'].includes(content.status as string)) {
      return res.status(400).json({ error: "status must be 'active' or 'inactive'" });
    }
    let action: TransferAction;
    let result;
    if (found) {
      action = 'updated';
      result = await updateGym(req, found.id, content);
    } else {
      action = 'created';
      const { status, ...create } = content;
      result = await createGym(req, { ...create, ...(plan !== undefined ? { plan } : {}) }, { slug });
      // A gym is created active; an archive's `inactive` is then written by the updater.
      if (result.ok && status === 'inactive') result = await updateGym(req, result.id, { status });
    }
    if (!result.ok) return res.status(result.status).json(result.body);
    res.status(action === 'created' ? 201 : 200).json({ action, entity: await loadPlatformGym(result.id) });
  } catch (err) { next(err); }
});

// ── Base Meals (#3433) ──────────────────────────────────────────────────────

platformTransferRouter.get('/base_meals', requireSuperadmin, async (_req, res, next) => {
  try {
    const { rows } = await db.query<{ id: number }>(
      'SELECT id FROM base_meals WHERE deleted_at IS NULL ORDER BY slug ASC',
    );
    const entities = [];
    for (const { id } of rows) {
      const m = await loadBaseMeal(id);
      if (!m) continue;
      entities.push({
        slug: m.slug,
        data: {
          name: m.name,
          description: m.description ?? null,
          status: m.status,
          translations: goalTranslationsForArchive(m.translations),
        },
        images: { image: m.image_url ?? null },
      });
    }
    res.json({ type: 'base_meals', entities });
  } catch (err) { next(err); }
});

/** A meal's slug is unique across `base_meals`, deleted rows included (#2951's global scope). */
async function findBaseMealBySlug(slug: string) {
  const { rows } = await db.query<{ id: number; deleted_at: string | null }>(
    'SELECT id, deleted_at FROM base_meals WHERE slug = ?', [slug],
  );
  return rows[0] ?? null;
}

platformTransferRouter.post('/base_meals', requireSuperadmin, async (req, res, next) => {
  try {
    const parsed = parseSlugTransferRecord(req.body, BASE_MEAL_TRANSFER_FIELDS, { goalSlug: true });
    if ('error' in parsed) return res.status(400).json({ error: parsed.error });
    const { slug, input } = parsed.record;
    const found = await findBaseMealBySlug(slug);
    if (found?.deleted_at) return res.status(409).json(DELETED_REFUSAL);
    let action: TransferAction;
    let result;
    if (found) {
      action = 'updated';
      result = await updateBaseMeal(req, found.id, input);
    } else {
      action = 'created';
      result = await createBaseMeal(req, input, { slug });
    }
    if (!result.ok) return res.status(result.status).json(result.body);
    res.status(action === 'created' ? 201 : 200).json({ action, entity: await loadBaseMeal(result.id) });
  } catch (err) { next(err); }
});

platformTransferRouter.post(
  '/base_meals/:slug/image/:slot',
  requireSuperadmin,
  transferImageLimiter,
  memberImageBodyParser,
  async (req, res, next) => {
    try {
      if (req.params.slot !== 'image') return res.status(400).json({ error: 'slot must be "image"' });
      if (!isValidGoalSlug(req.params.slug)) return res.status(404).json({ error: 'Meal not found' });
      const found = await findBaseMealBySlug(req.params.slug);
      if (!found || found.deleted_at) return res.status(404).json({ error: 'Meal not found' });
      const meal = await loadBaseMealForImage(String(found.id));
      if (!meal) return res.status(404).json({ error: 'Meal not found' });
      const result = await storeBaseMealImageFromRequest(req, meal);
      if (!result.ok) return res.status(result.status).json(result.body);
      res.json({ entity: await loadBaseMeal(found.id) });
    } catch (err) { next(err); }
  },
);

// ── Base Themes (#3860, #3917) ──────────────────────────────────────────────

/**
 * A Base Theme's archive is keyed by its persisted slug (#3917): an import updates
 * the Base Theme holding that slug, keeping its own id, and otherwise creates one
 * with the archive's slug under an id of this database's own. The id (a UUID) is
 * each database's and is not part of a record.
 *
 * An image is named by the URL of its stored object, without the `?v=`
 * cache-buster the editor's URLs carry, so `GET /object` can read it back; the
 * archive the Admin builds holds the bytes under the slug, never that URL. A slot
 * with no image is `null`, which an import reads as "remove it". A logo still
 * held as a pre-#829 `logo_bytes` blob has no object to read: its slot is left
 * out, so an import keeps the destination's logo rather than removing it. A
 * theme with no slug (none is expected after migration 535) cannot be named in
 * an archive and is not listed.
 */
platformTransferRouter.get('/base_themes', requireSuperadmin, async (_req, res, next) => {
  try {
    const { rows } = await db.query<any>(
      `SELECT id, slug, name, description, status, logo_contains_gym_name, tokens,
              logo_object_key, logo_bytes IS NOT NULL AS has_logo_bytes,
              logo_symbol_object_key, home_image_object_key
         FROM themes
        WHERE gym_id IS NULL AND deleted_at IS NULL AND slug IS NOT NULL
        ORDER BY created_at ASC, id ASC`,
    );
    const memberImages = await loadPlatformMemberImagesByTheme(rows.map((r: any) => r.id));
    res.json({
      type: 'base_themes',
      entities: rows.map((t: any) => {
        const members = new Map((memberImages.get(t.id) ?? []).map((m) => [m.slot, m.object_key]));
        const images: Record<string, string | null> = {
          ...(!t.logo_object_key && Number(t.has_logo_bytes) ? {} : { logo: buildStorageObjectUrl(t.logo_object_key) }),
          logo_symbol: buildStorageObjectUrl(t.logo_symbol_object_key),
          home_image: buildStorageObjectUrl(t.home_image_object_key),
        };
        for (const slot of MEMBER_IMAGE_SLOTS) images[`members_${slot}`] = buildStorageObjectUrl(members.get(slot));
        return {
          slug: t.slug,
          data: {
            name: t.name,
            description: t.description ?? null,
            status: t.status,
            logo_contains_gym_name: !!t.logo_contains_gym_name,
            tokens: typeof t.tokens === 'string' ? JSON.parse(t.tokens) : (t.tokens ?? null),
          },
          images,
        };
      }),
    });
  } catch (err) { next(err); }
});

/**
 * The Base Theme holding a slug, deleted ones included. Scoped to `gym_id IS NULL`,
 * so a gym's Custom Theme with the same slug (a different scope) is never found
 * and never written by an import.
 */
async function findBaseThemeBySlug(slug: string) {
  const { rows } = await db.query<{ id: string; deleted_at: string | null }>(
    'SELECT id, deleted_at FROM themes WHERE gym_id IS NULL AND slug = ?', [slug],
  );
  return rows[0] ?? null;
}

platformTransferRouter.post('/base_themes', requireSuperadmin, async (req, res, next) => {
  try {
    const parsed = parseBaseThemeTransferRecord(req.body);
    if ('error' in parsed) return res.status(400).json({ error: parsed.error });
    const { slug, input } = parsed.record;
    const found = await findBaseThemeBySlug(slug);
    if (found?.deleted_at) return res.status(409).json(DELETED_REFUSAL);
    let action: TransferAction;
    let result;
    if (found) {
      action = 'updated';
      result = await updateBaseTheme(req, found.id, input);
    } else {
      action = 'created';
      // A Base Theme is created Draft or Active; an archive's `inactive` is then
      // written by the updater, as a Gym's is.
      const { status, ...create } = input;
      result = await createBaseTheme(req, status === 'inactive' ? create : input, { slug });
      if (result.ok && status === 'inactive') result = await updateBaseTheme(req, result.id, { status });
    }
    if (!result.ok) return res.status(result.status).json(result.body);
    res.status(action === 'created' ? 201 : 200).json({ action, entity: await loadBaseTheme(result.id) });
  } catch (err) { next(err); }
});

const themeTransferBodyParser = express.raw({
  type: (req) => (req.headers['content-type'] ?? '').startsWith('image/'),
  limit: LOGO_SYMBOL_MAX_BYTES + 64 * 1024,
});

const THEME_OWN_IMAGE_SLOTS = ['logo', 'logo_symbol', 'home_image'];

/** The live Base Theme an image route names by slug, or null (answered 404). */
async function resolveThemeForImage(slugParam: unknown) {
  if (!isValidThemeTransferSlug(slugParam)) return null;
  const found = await findBaseThemeBySlug(slugParam);
  return found && !found.deleted_at ? found : null;
}

/**
 * One archived image of a Base Theme, stored by the theme's own writer for that
 * asset exactly as the editor's upload is (each judges the bytes, its size and
 * type, and answers with the refreshed theme), under the destination theme's own
 * `<id>-<slug>` folder. A Members App image is always stored as `<slot>.png`
 * whatever it holds, so its type is read from the bytes.
 */
platformTransferRouter.post(
  '/base_themes/:slug/image/:slot',
  requireSuperadmin,
  transferImageLimiter,
  themeTransferBodyParser,
  async (req, res, next) => {
    try {
      const slot = String(req.params.slot);
      const membersSlot = themeMembersSlotFromTransferSlot(slot);
      if (!membersSlot && !THEME_OWN_IMAGE_SLOTS.includes(slot)) {
        return res.status(400).json({ error: 'Unknown Base Theme image slot' });
      }
      const found = await resolveThemeForImage(req.params.slug);
      if (!found) return res.status(404).json({ error: 'Theme not found' });
      const raw: unknown = req.body;
      if (typeof raw === 'string' || Array.isArray(raw) || !Buffer.isBuffer(raw)) {
        return res.status(400).json({ error: 'Request body must be raw image bytes' });
      }
      if (slot === 'logo') return await uploadBaseThemeLogo(req, res, found.id);
      if (slot === 'logo_symbol') return await uploadBaseThemeLogoSymbol(req, res, found.id);
      if (slot === 'home_image') return await uploadBaseThemeHomeImage(req, res, found.id);
      const mime = MEMBER_IMAGE_MIME_TYPES.find((m) => bytesMatchImageMime(m, raw));
      return await uploadBaseThemeMembersImage(req, res, found.id, membersSlot as string, mime);
    } catch (err) { next(err); }
  },
);

/**
 * #3917: an image the archive lists as removed (`null`) is cleared on the
 * destination Base Theme by that asset's own remover, exactly as the editor's
 * Remove does: a logo, logo symbol or Home Image object is deleted before its
 * reference is cleared (a failed delete is a 502 and the row keeps it), and a
 * Members App slot loses its row. A slot that is already empty answers 200.
 */
platformTransferRouter.delete(
  '/base_themes/:slug/image/:slot',
  requireSuperadmin,
  transferImageLimiter,
  async (req, res, next) => {
    try {
      const slot = String(req.params.slot);
      const membersSlot = themeMembersSlotFromTransferSlot(slot);
      if (!membersSlot && !THEME_OWN_IMAGE_SLOTS.includes(slot)) {
        return res.status(400).json({ error: 'Unknown Base Theme image slot' });
      }
      const found = await resolveThemeForImage(req.params.slug);
      if (!found) return res.status(404).json({ error: 'Theme not found' });
      if (slot === 'logo') return await removeBaseThemeLogo(req, res, found.id);
      if (slot === 'logo_symbol') return await removeBaseThemeLogoSymbol(req, res, found.id);
      if (slot === 'home_image') return await removeBaseThemeHomeImage(req, res, found.id);
      return await removeBaseThemeMembersImage(req, res, found.id, membersSlot as string);
    } catch (err) { next(err); }
  },
);
