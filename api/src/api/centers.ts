import { Router, type Request, type Response } from 'express';
import { resolveRequestActor } from '../domain/auditActor';
import { db } from '../infra/db';
import { getTenantContext, requireRole } from '../infra/tenantContext';
import { getCenterContext } from '../infra/centerContext';
import { recordAudit } from '../infra/audit';
import { handleDupEntry } from '../infra/db-helpers';
import { getRequestLocale, type SupportedLocale } from '../infra/locale';
import {
  centerDescriptionTranslationsSql, centerDisplayDescriptionSql, parseCenterDescription,
  parseCenterDescriptionTranslations, replaceCenterDescriptionTranslations, withCenterDescriptionTranslations,
} from '../domain/centerDescriptions';

import {
  gymStorageFolderPrefix, isMemberImageRefusal, memberImageBodyParser, memberImageUploadRateLimit,
  parseMemberImageRequest, STORAGE_NOT_INITIALIZED,
} from './member-image-storage';
import {
  CENTER_IMAGE_COLUMNS, clearCenterImage, migrateCenterImageOnRename, storeCenterImage,
} from './center-image-storage';

const STATUSES = ['active', 'inactive'] as const;

export const centersRouter = Router();

// Tables that reference centers.id — checked before a delete is allowed.
// [table, column, softDeleted, label, extraWhere?] — softDeleted tables are
// only "dependent" via their non-deleted rows; calendar_event_bookings (like
// the legacy `bookings` table it replaced, see #360 stage 3) has no soft
// delete — cancellation is tracked via `status`, not `deleted_at` — so every
// row counts. calendar_events also holds one-off manually created calendar
// entries (`activity_type_id IS NULL`, #503 stage 1); only occurrences of an
// activity type (`activity_type_id IS NOT NULL`) — what used to live in the
// now-merged `class_sessions` table — are a dependency here.
// `rooms` was renamed to `spaces` in migration 067.
const DEPENDENT_TABLES: Array<[string, string, boolean, string, string?]> = [
  ['member_centers', 'center_id', true, 'member centers'],
  ['spaces', 'center_id', true, 'spaces'],
  ['calendar_events', 'center_id', true, 'class sessions', 'activity_type_id IS NOT NULL'],
  ['calendar_event_bookings', 'center_id', false, 'bookings'],
  ['trainer_availability', 'center_id', true, 'trainer availability'],
];

async function firstDependentTable(centerId: number, gymId: string): Promise<string | null> {
  for (const [table, column, softDeleted, label, extraWhere] of DEPENDENT_TABLES) {
    const clause = softDeleted ? 'AND deleted_at IS NULL' : '';
    const extra = extraWhere ? `AND ${extraWhere}` : '';
    const { rows } = await db.query(
      `SELECT 1 FROM ${table} WHERE ${column} = ? AND gym_id = ? ${clause} ${extra} LIMIT 1`,
      [centerId, gymId],
    );
    if (rows.length > 0) return label;
  }
  return null;
}

centersRouter.get('/', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { allowedCenterIds } = getCenterContext(req);
  const status = req.query.status as string | undefined;
  if (status && !STATUSES.includes(status as any)) {
    return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
  }
  const where: string[] = ['c.gym_id = ?', 'c.deleted_at IS NULL'];
  const params: any[] = [gymId];
  if (status) { where.push('c.status = ?'); params.push(status); }
  // #3932: the Name filter. A Center's name is not translated (only its
  // description is), so the base column is every language's name.
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q) { where.push('c.name LIKE ?'); params.push(`%${q}%`); }
  if (allowedCenterIds) {
    if (allowedCenterIds.length === 0) return res.json([]);
    where.push(`c.id IN (${allowedCenterIds.map(() => '?').join(',')})`);
    params.push(...allowedCenterIds);
  }
  const { rows } = await db.query(
    `SELECT c.*,
            ${centerDisplayDescriptionSql('c', getRequestLocale(req))},
            ${centerDescriptionTranslationsSql('c')},
            ct.name   AS theme_name,
            ct.tokens AS theme_tokens,
            gt.name  AS gym_theme_name,
            (SELECT COUNT(*)
               FROM member_centers mc
               JOIN members mem ON mem.id = mc.member_id AND mem.deleted_at IS NULL
              WHERE mc.center_id = c.id AND mc.gym_id = c.gym_id AND mc.deleted_at IS NULL
            ) AS active_member_count
       FROM centers c
       LEFT JOIN themes ct ON ct.id = c.theme_id
       LEFT JOIN gyms g ON g.id = c.gym_id
       LEFT JOIN themes gt ON gt.id = g.theme_id
      WHERE ${where.join(' AND ')}
      ORDER BY c.name ASC`,
    params,
  );
  res.json(rows.map((r: any) => ({
    ...withCenterDescriptionTranslations(r),
    theme_tokens: typeof r.theme_tokens === 'string' ? JSON.parse(r.theme_tokens) : (r.theme_tokens ?? null),
  })));
});

centersRouter.get('/:id', async (req, res) => {
  const { gymId } = getTenantContext(req);
  const { allowedCenterIds } = getCenterContext(req);
  if (allowedCenterIds && !allowedCenterIds.includes(Number(req.params.id))) {
    return res.status(404).json({ error: 'Center not found' });
  }
  const { rows } = await db.query(
    `SELECT c.*,
            ${centerDisplayDescriptionSql('c', getRequestLocale(req))},
            ${centerDescriptionTranslationsSql('c')},
            ct.name   AS theme_name,
            ct.tokens AS theme_tokens,
            gt.name   AS gym_theme_name,
            (SELECT COUNT(*)
               FROM member_centers mc
               JOIN members mem ON mem.id = mc.member_id AND mem.deleted_at IS NULL
              WHERE mc.center_id = c.id AND mc.gym_id = c.gym_id AND mc.deleted_at IS NULL
            ) AS active_member_count
       FROM centers c
       LEFT JOIN themes ct ON ct.id = c.theme_id
       LEFT JOIN gyms g ON g.id = c.gym_id
       LEFT JOIN themes gt ON gt.id = g.theme_id
      WHERE c.id = ? AND c.gym_id = ? AND c.deleted_at IS NULL`,
    [req.params.id, gymId],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Center not found' });
  res.json(withCenterDescriptionTranslations(rows[0]));
});

/** A write's answer: the row with its description (#3342) in the request locale and its translations. */
async function readCenterRow(gymId: string, id: number | string, locale: SupportedLocale) {
  const { rows } = await db.query(
    `SELECT c.*, ${centerDisplayDescriptionSql('c', locale)}, ${centerDescriptionTranslationsSql('c')}
       FROM centers c WHERE c.id = ? AND c.gym_id = ?`,
    [id, gymId],
  );
  return rows[0] ? withCenterDescriptionTranslations(rows[0]) : undefined;
}

centersRouter.post('/', requireRole('admin'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { name, code, address, phone, email, status } = req.body;
  if (!name) return res.status(400).json({ error: 'name is required' });
  if (status && !STATUSES.includes(status)) return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
  const description = parseCenterDescription(req.body);
  if ('error' in description) return res.status(400).json({ error: description.error });
  const translations = parseCenterDescriptionTranslations(req.body);
  if ('error' in translations) return res.status(400).json({ error: translations.error });
  try {
    const id = await db.transaction(async (tx) => {
      const { insertId } = await tx.query(
        `INSERT INTO centers (name, description, code, address, phone, email, status, gym_id, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [name.trim(), 'value' in description ? description.value : null, code ?? null, address ?? null,
          phone ?? null, email ?? null, status ?? 'active', gymId, actor],
      );
      if ('value' in translations) await replaceCenterDescriptionTranslations(tx, insertId, translations.value);
      return insertId;
    });
    const row = await readCenterRow(gymId, id, getRequestLocale(req));
    recordAudit(req, { action: 'create', entityType: 'center', entityId: id, next: row });
    res.status(201).json(row);
  } catch (err: any) {
    handleDupEntry(err, res, next, 'A center with this name already exists.');
  }
});

centersRouter.put('/:id', requireRole('admin'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  const { name, code, address, phone, email, status, theme_id } = req.body;
  if (status && !STATUSES.includes(status)) return res.status(400).json({ error: `status must be one of: ${STATUSES.join(', ')}` });
  const description = parseCenterDescription(req.body);
  if ('error' in description) return res.status(400).json({ error: description.error });
  const translations = parseCenterDescriptionTranslations(req.body);
  if ('error' in translations) return res.status(400).json({ error: translations.error });
  try {
    // Validate theme_id if provided (null clears it; a UUID must reference an accessible theme).
    if (theme_id !== undefined && theme_id !== null) {
      const { rows: themeRows } = await db.query(
        'SELECT id FROM themes WHERE id = ? AND deleted_at IS NULL AND (gym_id IS NULL OR gym_id = ?)',
        [theme_id, gymId],
      );
      if (themeRows.length === 0) return res.status(400).json({ error: 'theme_id must reference an active theme accessible to this gym' });
    }

    const rowCount = await db.transaction(async (tx) => {
      const result = await tx.query(
      `UPDATE centers SET
        name       = COALESCE(?, name),
        description = IF(?, ?, description),
        code       = IF(?, ?, code),
        address    = IF(?, ?, address),
        phone      = IF(?, ?, phone),
        email      = IF(?, ?, email),
        status     = COALESCE(?, status),
        theme_id   = IF(?, ?, theme_id),
        modified_at = UTC_TIMESTAMP(),
        modified_by = ?
       WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [
        name?.trim() ?? null,
        description.provided ? 1 : 0, 'value' in description ? description.value : null,
        'code' in req.body ? 1 : 0, code ?? null,
        'address' in req.body ? 1 : 0, address ?? null,
        'phone' in req.body ? 1 : 0, phone ?? null,
        'email' in req.body ? 1 : 0, email ?? null,
        status ?? null,
        'theme_id' in req.body ? 1 : 0, theme_id ?? null,
        actor,
        req.params.id, gymId,
      ],
      );
      if (result.rowCount > 0 && 'value' in translations) {
        await replaceCenterDescriptionTranslations(tx, String(req.params.id), translations.value);
      }
      return result.rowCount;
    });
    if (rowCount === 0) return res.status(404).json({ error: 'Center not found' });
    // #2261: the image key carries the Center's name, so a rename moves it.
    {
      const { rows: imgRows } = await db.query(
        `SELECT ${CENTER_IMAGE_COLUMNS} FROM centers WHERE id = ? AND gym_id = ?`, [req.params.id, gymId]);
      if (imgRows[0]?.image_url) {
        await migrateCenterImageOnRename(gymId, await gymStorageFolderPrefix(gymId), imgRows[0]);
      }
    }
    const row = await readCenterRow(gymId, String(req.params.id), getRequestLocale(req));
    recordAudit(req, { action: 'update', entityType: 'center', entityId: req.params.id, next: row });
    res.json(row);
  } catch (err: any) {
    handleDupEntry(err, res, next, 'A center with this name already exists.');
  }
});

// ─── Image (#2261) ────────────────────────────────────────────────────────────
// `POST`/`DELETE /:id/image` are the only writers of `centers.image_url` /
// `image_thumbnail_url`. Processing and limits are the Member photo's.

async function loadCenterForImage(req: Request, res: Response, requirePrefix: boolean) {
  const { gymId } = getTenantContext(req);
  const { rows } = await db.query(
    `SELECT ${CENTER_IMAGE_COLUMNS} FROM centers WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
    [req.params.id, gymId],
  );
  if (rows.length === 0) { res.status(404).json({ error: 'Center not found' }); return null; }
  const prefix = await gymStorageFolderPrefix(gymId);
  if (!prefix && requirePrefix) {
    res.status(STORAGE_NOT_INITIALIZED.status).json(STORAGE_NOT_INITIALIZED.body);
    return null;
  }
  return { gymId, prefix, center: rows[0] };
}

async function readCenterForImageAnswer(gymId: string, id: number | string) {
  const { rows } = await db.query('SELECT * FROM centers WHERE id = ? AND gym_id = ?', [id, gymId]);
  return rows[0];
}

centersRouter.post('/:id/image', requireRole('admin'), memberImageUploadRateLimit, memberImageBodyParser, async (req, res, next) => {
  try {
    const parsed = await parseMemberImageRequest(req);
    if (isMemberImageRefusal(parsed)) return res.status(parsed.status).json(parsed.body);
    const context = await loadCenterForImage(req, res, true);
    if (!context) return;
    const { gymId, center } = context;
    const stored = await storeCenterImage({
      gymId, prefix: context.prefix as string, center, images: parsed,
      modifiedBy: resolveRequestActor(getTenantContext(req)),
    });
    if (isMemberImageRefusal(stored)) return res.status(stored.status).json(stored.body);
    recordAudit(req, {
      action: 'update', entityType: 'center', entityId: String(center.id), entityName: center.name,
      previous: { image_url: center.image_url }, next: { image_url: stored.image_url },
    });
    res.json(await readCenterForImageAnswer(gymId, center.id));
  } catch (err) { next(err); }
});

centersRouter.delete('/:id/image', requireRole('admin'), async (req, res, next) => {
  try {
    const context = await loadCenterForImage(req, res, false);
    if (!context) return;
    const { gymId, prefix, center } = context;
    await clearCenterImage({ gymId, prefix, center, modifiedBy: resolveRequestActor(getTenantContext(req)) });
    recordAudit(req, {
      action: 'update', entityType: 'center', entityId: String(center.id), entityName: center.name,
      previous: { image_url: center.image_url }, next: { image_url: null },
    });
    res.json(await readCenterForImageAnswer(gymId, center.id));
  } catch (err) { next(err); }
});

centersRouter.delete('/:id', requireRole('admin'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const actor = resolveRequestActor(ctx);
  try {
    const dependent = await firstDependentTable(Number(req.params.id), gymId);
    if (dependent) {
      return res.status(409).json({ error: `Cannot delete center: it still has ${dependent}.` });
    }
    const { rowCount } = await db.query(
      `UPDATE centers SET deleted_at = UTC_TIMESTAMP(), modified_at = UTC_TIMESTAMP(), modified_by = ?, deleted_by = ?
       WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
      [actor, actor, req.params.id, gymId],
    );
    if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Center not found' });
    recordAudit(req, { action: 'soft_delete', entityType: 'center', entityId: req.params.id });
    res.status(204).send();
  } catch (err) { next(err); }
});
