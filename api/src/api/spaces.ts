import { parseSpaceCapacityInput, SPACE_CAPACITY_ERROR } from '../domain/spaceCapacity';
import { Router, type Request, type Response } from 'express';
import { db } from '../infra/db';
import { getTenantContext, requireRole } from '../infra/tenantContext';
import { resolveCenterId } from '../infra/centerContext';
import { recordAudit } from '../infra/audit';
import { resolveRequestActor } from '../domain/auditActor';
import { gymFetchOne, handleDupEntry, insertAndFetch } from '../infra/db-helpers';
import {
  gymStorageFolderPrefix, isMemberImageRefusal, memberImageBodyParser, memberImageUploadRateLimit,
  parseMemberImageRequest, STORAGE_NOT_INITIALIZED,
} from './member-image-storage';
import { BASE_LOCALE, getRequestLocale } from '../infra/locale';
import { documentLineName } from '../domain/documentLineNames';
import { parseSpaceTranslations, type SpaceTranslations } from '../domain/spaceTranslations';
import {
  attachProductTranslations, clearedLocales, copyProductTranslations, writeProductTranslations,
} from './product-translations';
import {
  SPACE_IMAGE_COLUMNS, clearSpaceImage, migrateSpaceImageOnRename, storeSpaceImage,
} from './space-image-storage';

const STATUSES = ['active', 'inactive', 'under_maintenance'] as const;

const SELECT = `
  SELECT s.*, c.name AS center_name
  FROM spaces s
  LEFT JOIN centers c ON c.id = s.center_id
`;

// #801: a Space carries no Activity Types. `GET`/`PUT /spaces/:id/activity-types`
// and the `space_activity_types` table they served (migration 067 §5, dropped by
// migration 197) are gone — the relation lives on the Activity Type alone, as
// `activity_types.default_space_id`, which the Activity Types router owns. Do
// not reintroduce a Space-side Activity relation here.
export const spacesRouter = Router();

/**
 * #4395: every answer carries the Space's `translations` map and its
 * `display_name` / `display_description` in the request's language (each
 * field falling back to the base one on its own). `name` / `description` stay
 * the base (English) value the edit form submits back.
 */
async function withTranslations<R extends { id: number; name: string; description: string | null }>(req: Request, rows: R[]) {
  const locale = getRequestLocale(req);
  const attached = await attachProductTranslations('space', rows, locale);
  // The request's language, else English (the base text), else the first other
  // language holding a value, alphabetically — #4176's rule, field by field.
  const pick = (r: (typeof attached)[number], field: 'name' | 'description') => documentLineName(
    {
      [BASE_LOCALE]: r[field],
      ...Object.fromEntries(Object.entries(r.translations).map(([l, v]) => [l, (v as any)?.[field] ?? null])),
    },
    locale, [],
  );
  return attached.map((r) => ({ ...r, display_name: pick(r, 'name') ?? r.name, display_description: pick(r, 'description') }));
}

/** `undefined` when the body carries no `translations` (keep them), else the parsed map or a 400. */
function readTranslations(body: any):
  | { value: SpaceTranslations; cleared: string[] } | { error: string } | undefined {
  if (body?.translations === undefined) return undefined;
  const parsed = parseSpaceTranslations(body.translations);
  if ('error' in parsed) return parsed;
  return { value: parsed.value, cleared: clearedLocales(body.translations, parsed.value) };
}

spacesRouter.get('/', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { status, center_id, search, sort } = req.query as Record<string, string | undefined>;
  if (status && !STATUSES.includes(status as any)) {
    return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
  }

  const where: string[] = ['s.gym_id = ?', 's.deleted_at IS NULL'];
  const params: any[] = [gymId];

  if (status) { where.push('s.status = ?'); params.push(status); }
  if (center_id) { where.push('s.center_id = ?'); params.push(center_id); }
  if (search) {
    // #4395: a Space is found by its name or description in any language.
    where.push(`(s.name LIKE ? OR s.description LIKE ? OR c.name LIKE ?
      OR EXISTS (SELECT 1 FROM space_translations st
                  WHERE st.space_id = s.id AND (st.name LIKE ? OR st.description LIKE ?)))`);
    const like = `%${search}%`;
    params.push(like, like, like, like, like);
  }

  const ORDER_MAP: Record<string, string> = {
    name: 's.name ASC',
    center: 'c.name ASC',
    capacity: 's.capacity IS NULL ASC, s.capacity ASC',
    created: 's.created_at DESC',
    status: 's.status ASC',
  };
  const orderBy = ORDER_MAP[sort ?? ''] ?? 's.name ASC';

  const { rows } = await db.query(
    `${SELECT} WHERE ${where.join(' AND ')} ORDER BY ${orderBy}`,
    params,
  );
  res.json(await withTranslations(req, rows));
});

spacesRouter.get('/:id', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { rows } = await db.query(
    `${SELECT} WHERE s.id = ? AND s.gym_id = ?`,
    [req.params.id, gymId],
  );
  if (!rows[0]) return res.status(404).json({ error: 'Space not found' });
  res.json((await withTranslations(req, rows))[0]);
});

spacesRouter.post('/', requireRole('admin'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { name, description, status, center_id, notes, opening_time, closing_time, max_concurrent_groups } = req.body;
  const capInput = parseSpaceCapacityInput(req.body);
  if (!name || capInput.kind === 'absent') return res.status(400).json({ error: 'name and capacity are required' });
  if (capInput.kind === 'invalid') return res.status(400).json({ error: SPACE_CAPACITY_ERROR });
  const cap = capInput.capacity;
  if (status && !STATUSES.includes(status)) return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
  const maxGroups = max_concurrent_groups != null ? parseInt(max_concurrent_groups, 10) : 1;
  if (isNaN(maxGroups) || maxGroups < 1) return res.status(400).json({ error: 'max_concurrent_groups must be a positive integer' });
  const translations = readTranslations(req.body);
  if (translations && 'error' in translations) return res.status(400).json({ error: translations.error });
  try {
    const resolvedCenterId = await resolveCenterId(gymId, req, center_id);
    const created = await insertAndFetch(
      `INSERT INTO spaces
        (name, description, capacity, status, gym_id, center_id, notes, opening_time, closing_time,
         max_concurrent_groups, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        name.trim(), description ?? null, cap, status ?? 'active', gymId, resolvedCenterId,
        notes ?? null, opening_time ?? null, closing_time ?? null,
        maxGroups, actor,
      ],
      `${SELECT} WHERE s.id = ?`,
      (id) => [id],
    );
    if (translations) await writeProductTranslations('space', db, created.id, translations.value);
    const [row] = await withTranslations(req, [created]);
    recordAudit(req, { action: 'create', entityType: 'space', entityId: String(row.id) });
    res.status(201).json(row);
  } catch (err: any) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    handleDupEntry(err, res, next, 'A space with this name already exists.');
  }
});

spacesRouter.put('/:id', requireRole('admin'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { name, description, status, center_id, notes, opening_time, closing_time, max_concurrent_groups } = req.body;
  const capInput = parseSpaceCapacityInput(req.body);
  if (capInput.kind === 'invalid') return res.status(400).json({ error: SPACE_CAPACITY_ERROR });
  if (status && !STATUSES.includes(status)) return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
  const maxGroups = max_concurrent_groups != null ? parseInt(max_concurrent_groups, 10) : null;
  if (maxGroups !== null && (isNaN(maxGroups) || maxGroups < 1)) return res.status(400).json({ error: 'max_concurrent_groups must be a positive integer' });
  // #4395: absent keeps the stored translations; a language given blank is cleared.
  const translations = readTranslations(req.body);
  if (translations && 'error' in translations) return res.status(400).json({ error: translations.error });
  try {
    if (center_id != null) {
      const { rows: centers } = await db.query('SELECT 1 FROM centers WHERE id = ? AND gym_id = ?', [center_id, gymId]);
      if (centers.length === 0) return res.status(400).json({ error: 'center_id not found for this gym' });
    }
    const { rowCount } = await db.query(
      `UPDATE spaces SET
        name                 = COALESCE(?, name),
        description          = IF(?, ?, description),
        capacity             = IF(?, ?, capacity),
        status               = COALESCE(?, status),
        center_id            = IF(?, ?, center_id),
        notes                = IF(?, ?, notes),
        opening_time         = IF(?, ?, opening_time),
        closing_time         = IF(?, ?, closing_time),
        max_concurrent_groups = COALESCE(?, max_concurrent_groups),
        modified_at          = UTC_TIMESTAMP(),
        modified_by          = ?
       WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [
        name?.trim() ?? null,
        'description' in req.body ? 1 : 0, description ?? null,
        capInput.kind === 'value' ? 1 : 0, capInput.kind === 'value' ? capInput.capacity : null,
        status ?? null,
        'center_id' in req.body ? 1 : 0, center_id ?? null,
        'notes' in req.body ? 1 : 0, notes ?? null,
        'opening_time' in req.body ? 1 : 0, opening_time ?? null,
        'closing_time' in req.body ? 1 : 0, closing_time ?? null,
        maxGroups,
        actor,
        req.params.id, gymId,
      ],
    );
    if (rowCount === 0) return res.status(404).json({ error: 'Space not found' });
    if (translations) {
      await writeProductTranslations('space', db, req.params.id as string, translations.value, translations.cleared);
    }
    // #2260: the image key carries the Space's name, so a rename moves it.
    {
      const { rows: imgRows } = await db.query(
        `SELECT ${SPACE_IMAGE_COLUMNS} FROM spaces WHERE id = ? AND gym_id = ?`, [req.params.id, gymId]);
      if (imgRows[0]?.image_url) {
        await migrateSpaceImageOnRename(gymId, await gymStorageFolderPrefix(gymId), imgRows[0]);
      }
    }
    const { rows } = await db.query(`${SELECT} WHERE s.id = ? AND s.gym_id = ?`, [req.params.id, gymId]);
    const [row] = await withTranslations(req, rows);
    recordAudit(req, {
      action: 'update', entityType: 'space', entityId: req.params.id,
      ...(translations ? { next: { translations: translations.value } } : {}),
    });
    res.json(row);
  } catch (err: any) {
    handleDupEntry(err, res, next, 'A space with this name already exists.');
  }
});

// ─── Image (#2260) ────────────────────────────────────────────────────────────
// `POST`/`DELETE /:id/image` are the only writers of `spaces.image_url` /
// `image_thumbnail_url`. Processing and limits are the Member photo's.

async function loadSpaceForImage(req: Request, res: Response, requirePrefix: boolean) {
  const { gymId } = getTenantContext(req);
  const { rows } = await db.query(
    `SELECT ${SPACE_IMAGE_COLUMNS} FROM spaces WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
    [req.params.id, gymId],
  );
  if (rows.length === 0) { res.status(404).json({ error: 'Space not found' }); return null; }
  const prefix = await gymStorageFolderPrefix(gymId);
  if (!prefix && requirePrefix) {
    res.status(STORAGE_NOT_INITIALIZED.status).json(STORAGE_NOT_INITIALIZED.body);
    return null;
  }
  return { gymId, prefix, space: rows[0] };
}

async function readSpaceForImageAnswer(req: Request, gymId: string, id: number | string) {
  const { rows } = await db.query(`${SELECT} WHERE s.id = ? AND s.gym_id = ?`, [id, gymId]);
  return (await withTranslations(req, rows))[0];
}

spacesRouter.post('/:id/image', requireRole('admin'), memberImageUploadRateLimit, memberImageBodyParser, async (req, res, next) => {
  try {
    const parsed = await parseMemberImageRequest(req);
    if (isMemberImageRefusal(parsed)) return res.status(parsed.status).json(parsed.body);
    const context = await loadSpaceForImage(req, res, true);
    if (!context) return;
    const { gymId, space } = context;
    const stored = await storeSpaceImage({
      gymId, prefix: context.prefix as string, space, images: parsed,
      modifiedBy: resolveRequestActor(getTenantContext(req)),
    });
    if (isMemberImageRefusal(stored)) return res.status(stored.status).json(stored.body);
    recordAudit(req, {
      action: 'update', entityType: 'space', entityId: String(space.id), entityName: space.name,
      previous: { image_url: space.image_url }, next: { image_url: stored.image_url },
    });
    res.json(await readSpaceForImageAnswer(req, gymId, space.id));
  } catch (err) { next(err); }
});

spacesRouter.delete('/:id/image', requireRole('admin'), async (req, res, next) => {
  try {
    const context = await loadSpaceForImage(req, res, false);
    if (!context) return;
    const { gymId, prefix, space } = context;
    await clearSpaceImage({ gymId, prefix, space, modifiedBy: resolveRequestActor(getTenantContext(req)) });
    recordAudit(req, {
      action: 'update', entityType: 'space', entityId: String(space.id), entityName: space.name,
      previous: { image_url: space.image_url }, next: { image_url: null },
    });
    res.json(await readSpaceForImageAnswer(req, gymId, space.id));
  } catch (err) { next(err); }
});

spacesRouter.post('/:id/duplicate', requireRole('admin'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const spaceId = String(req.params.id);
  const original = await gymFetchOne('spaces', spaceId, gymId, { softDelete: true });
  if (!original) return res.status(404).json({ error: 'Space not found' });

  try {
    const created = await insertAndFetch(
      `INSERT INTO spaces
        (name, description, capacity, status, gym_id, center_id, notes, opening_time, closing_time,
         created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        `${original.name} (Copy)`, original.description, original.capacity,
        'active', gymId, original.center_id,
        original.notes, original.opening_time, original.closing_time,
        actor,
      ],
      `${SELECT} WHERE s.id = ?`,
      (id) => [id],
    );
    // #4395: a copy keeps the original's translations.
    await copyProductTranslations('space', 'space', db, spaceId, created.id);
    const [row] = await withTranslations(req, [created]);

    recordAudit(req, { action: 'create', entityType: 'space', entityId: String(row.id) });
    res.status(201).json(row);
  } catch (err: any) {
    handleDupEntry(err, res, next, 'A space with this name already exists.');
  }
});

spacesRouter.delete('/:id', requireRole('admin'), async (req, res) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { rowCount } = await db.query(
    `UPDATE spaces SET
       status = 'deleted',
       deleted_at = UTC_TIMESTAMP(),
       deleted_by = ?,
       modified_at = UTC_TIMESTAMP(),
       modified_by = ?
     WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
    [actor, actor, req.params.id, gymId],
  );
  if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Space not found' });
  recordAudit(req, { action: 'soft_delete', entityType: 'space', entityId: req.params.id });
  res.status(204).send();
});
