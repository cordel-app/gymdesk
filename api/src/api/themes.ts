import { Router } from 'express';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { db } from '../infra/db';
import { requireSuperadmin } from '../infra/tenantContext';
import { svgUploadProblem, SVG_PROBLEM_MESSAGES, THEME_LOGO_CSP } from '../domain/svgSafety';
import { resolvePlatformActor } from '../domain/auditActor';
import { recordAudit } from '../infra/audit';
import { defaultTokens, validateTokens } from '../domain/themeTokens';
import {
  bytesMatchImageMime,
  buildThemeMemberImageKey,
  isMemberImageSlot,
  MEMBER_IMAGE_MAX_BYTES,
  MEMBER_IMAGE_MIME_TYPES,
  MEMBER_IMAGE_SLOTS,
  memberImageUrls,
  themeMemberFolderKeys,
  type MemberImageRow,
} from '../domain/themeMemberImages';
import { allocateThemeSlug } from './entity-slugs';
import { themeRootFolderKeys, themeFolderIdentifier, themeStorageFolderKeys } from '../domain/themeFolders';
import { buildThemeLogoKey, themeLogoFolderKeys, themeLogoUrl } from '../domain/themeLogo';
import { themeLogoSymbolUrl } from '../domain/themeLogoSymbol';
import { themeHomeImageUrl } from '../domain/themeHomeImage';
import { homeImageBodyParser, removeHomeImage, uploadHomeImage, type HomeImageScope } from './theme-home-image';
import { logoSymbolBodyParser, removeLogoSymbol, uploadLogoSymbol, type LogoSymbolScope } from './theme-logo-symbol';
import { folderStageForKey, themeFolderStageForKey } from '../domain/storageFailureStage';
import { storageCauseFromDetails } from '../domain/storageFailureCause';
import { loadPlatformMemberImagesByTheme } from './theme-member-images';
import {
  deleteStorageObject,
  describeStorageError,
  ensureStorageFolders,
  getMissingStorageConfigKeys,
  getStorageDiagnostics,
  getStorageObject,
  isStorageConfigured,
  PLATFORM_STORAGE_ROOT,
  StorageOperationError,
  uploadStorageObject,
} from '../infra/storage';
import { logger } from '../lib/logger';

// ─── Superadmin CRUD ──────────────────────────────────────────────────────────

export const themesRouter = Router();

// ─── Public logo endpoint (no auth) ──────────────────────────────────────────

export const themesPublicRouter = Router();

const ALLOWED_MIME_TYPES = ['image/png', 'image/svg+xml', 'image/jpeg', 'image/webp'];
const LOGO_MAX_BYTES = 512 * 1024; // 512 KB

/**
 * The columns every single-theme response is built from. `logo_object_key` joined
 * them with #829, which moved a Base Theme logo out of `themes.logo_bytes` and
 * into the platform's own R2 folder: `shapeTheme()` derives `logo_url` from it,
 * so a list or a write that forgot the column would report a logo-less theme.
 */
const THEME_SELECT_COLS = 'id, gym_id, is_system_default, name, slug, description, status, logo_mime, '
  + 'logo_updated_at, logo_object_key, logo_symbol_object_key, home_image_object_key, logo_contains_gym_name, tokens, created_at, created_by, modified_at, modified_by';

/**
 * `memberImages` are this theme's `theme_member_images` rows (#732), passed in
 * rather than fetched here so a list of N themes costs one query, not N — #732
 * asks for the Members configuration inside the existing Theme payload and
 * explicitly not as six requests of its own.
 */
function shapeTheme(row: any, memberImages: MemberImageRow[] = []) {
  const { logo_bytes: _lb, logo_object_key: _lk, logo_symbol_object_key: _ls, home_image_object_key: _hk, ...rest } = row;
  return {
    ...rest,
    // #732: always all six fields; `null` is "this slot is not configured", and
    // the Members App answers it with the theme's background colour — it
    // resolves no fallback of its own, here or anywhere.
    members_images: memberImageUrls(memberImages),
    type: row.gym_id === null ? 'system' : 'custom',
    has_logo: !!row.logo_mime,
    // #829: where the binary actually is. A Base Theme logo is an object in the
    // platform's own folder now, so this is the URL a browser can read it from
    // directly; it is null for a row uploaded before #829, whose logo is still a
    // `logo_bytes` blob served by `GET /themes/:id/logo` — the fallback every
    // consumer keeps.
    logo_url: themeLogoUrl(row),
    // #2157: the symbol-only logo, used as the favicon. Null when none is uploaded.
    logo_symbol_url: themeLogoSymbolUrl(row),
    home_image_url: themeHomeImageUrl(row),
    is_system_default: !!row.is_system_default,
    logo_contains_gym_name: !!row.logo_contains_gym_name,
    tokens: typeof row.tokens === 'string' ? JSON.parse(row.tokens) : (row.tokens ?? null),
  };
}

/** The Members image rows of one Base Theme, for single-theme responses (#732). */
async function loadThemeMemberImages(themeId: string): Promise<MemberImageRow[]> {
  return (await loadPlatformMemberImagesByTheme([themeId])).get(themeId) ?? [];
}

async function checkThemeProtected(id: string): Promise<{ isGymDefault: boolean; centerCount: number }> {
  const { rows: gymRefs } = await db.query<{ cnt: number }>(
    'SELECT COUNT(*) AS cnt FROM gyms WHERE theme_id = ?',
    [id],
  );
  const { rows: centerRefs } = await db.query<{ cnt: number }>(
    'SELECT COUNT(*) AS cnt FROM centers WHERE theme_id = ? AND deleted_at IS NULL',
    [id],
  );
  return {
    isGymDefault: Number(gymRefs[0].cnt) > 0,
    centerCount: Number(centerRefs[0].cnt),
  };
}

// ─── List ─────────────────────────────────────────────────────────────────────

themesRouter.get('/', requireSuperadmin, async (req, res) => {
  const status = req.query.status as string | undefined;
  const params: any[] = [];

  let whereClause = '1=1';
  if (status) {
    whereClause += ' AND t.status = ?';
    params.push(status);
  } else {
    whereClause += ' AND t.deleted_at IS NULL';
  }

  // usage_count: distinct orgs using this base theme as their default or via center assignment
  const sql = `
    SELECT
      t.id, t.gym_id, t.is_system_default, t.name, t.slug, t.description, t.status,
      t.logo_mime, t.logo_updated_at, t.logo_object_key, t.logo_symbol_object_key, t.home_image_object_key, t.logo_contains_gym_name, t.tokens, t.created_at, t.created_by, t.modified_at, t.modified_by, t.deleted_at, t.deleted_by,
      (
        SELECT COUNT(DISTINCT gg.id)
        FROM gyms gg
        LEFT JOIN centers cc ON cc.gym_id = gg.id AND cc.deleted_at IS NULL
        WHERE gg.theme_id = t.id OR cc.theme_id = t.id
      ) AS usage_count
    FROM themes t
    WHERE t.gym_id IS NULL AND ${whereClause}
    ORDER BY t.created_at ASC
  `;
  const { rows } = await db.query(sql, params);
  const memberImages = await loadPlatformMemberImagesByTheme(rows.map((r: any) => r.id));
  res.json(rows.map((r: any) => ({
    ...shapeTheme(r, memberImages.get(r.id) ?? []),
    usage_count: Number(r.usage_count),
  })));
});

// ─── Get single ───────────────────────────────────────────────────────────────

themesRouter.get('/:id', requireSuperadmin, async (req, res) => {
  const { rows } = await db.query(
    `SELECT t.id, t.gym_id, t.is_system_default, t.name, t.slug, t.description, t.status,
            t.logo_mime, t.logo_updated_at, t.logo_object_key, t.logo_symbol_object_key, t.home_image_object_key, t.logo_contains_gym_name, t.tokens, t.created_at, t.created_by, t.modified_at, t.modified_by, t.deleted_at, t.deleted_by,
            (
              SELECT COUNT(DISTINCT gg.id) FROM gyms gg
              LEFT JOIN centers cc ON cc.gym_id = gg.id AND cc.deleted_at IS NULL
              WHERE gg.theme_id = t.id OR cc.theme_id = t.id
            ) AS usage_count
     FROM themes t
     WHERE t.id = ? AND t.gym_id IS NULL`,
    [req.params.id],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Theme not found', cause: 'not_found' });

  const row = rows[0];
  res.json({
    ...shapeTheme(row, await loadThemeMemberImages(row.id)),
    usage_count: Number(row.usage_count),
  });
});

// ─── Create ───────────────────────────────────────────────────────────────────

export type BaseThemeWriteResult =
  | { ok: true; id: string }
  | { ok: false; status: number; body: Record<string, unknown> };

const refuseTheme = (status: number, body: Record<string, unknown>): BaseThemeWriteResult => ({ ok: false, status, body });

/** A Base Theme as every single-theme response shapes it, or null. */
export async function loadBaseTheme(id: string) {
  const { rows } = await db.query(
    `SELECT ${THEME_SELECT_COLS} FROM themes WHERE id = ? AND gym_id IS NULL`,
    [id],
  );
  if (rows.length === 0) return null;
  return shapeTheme(rows[0], await loadThemeMemberImages(id));
}

/**
 * Creates a Base Theme. The editor's `POST /` and the Base Theme import both write
 * through this. `opts.slug` is the import's (#3917): the archive's slug is the theme's
 * identity across databases, so the new row takes it as it is (the caller has
 * established that no Base Theme holds it) under an id of this database's own.
 */
export async function createBaseTheme(
  req: express.Request,
  body: Record<string, any>,
  opts: { slug?: string } = {},
): Promise<BaseThemeWriteResult> {
  const { name, description, tokens, status, logo_contains_gym_name } = body ?? {};
  if (typeof name !== 'string' || !name.trim()) return refuseTheme(400, { error: 'name is required' });
  if (description !== undefined && description !== null && typeof description !== 'string') {
    return refuseTheme(400, { error: 'description must be a string' });
  }

  const ALLOWED_CREATE_STATUSES = ['draft', 'active'];
  const resolvedStatus = status ?? 'draft';
  if (!ALLOWED_CREATE_STATUSES.includes(resolvedStatus)) {
    return refuseTheme(400, { error: `status must be one of: ${ALLOWED_CREATE_STATUSES.join(', ')}` });
  }

  if (logo_contains_gym_name !== undefined && typeof logo_contains_gym_name !== 'boolean') {
    return refuseTheme(400, { error: 'logo_contains_gym_name must be a boolean' });
  }

  // Enforce name uniqueness among non-deleted rows.
  const { rows: existing } = await db.query(
    "SELECT id FROM themes WHERE name = ? AND deleted_at IS NULL",
    [name.trim()],
  );
  if (existing.length > 0) return refuseTheme(409, { error: 'A theme with this name already exists' });

  const mergedTokens = tokens ?? defaultTokens();
  const err = validateTokens(mergedTokens);
  if (err) return refuseTheme(400, { error: err });

  const id = randomUUID();
  await db.query(
    'INSERT INTO themes (id, gym_id, is_system_default, name, slug, description, status, logo_contains_gym_name, tokens, created_at, created_by) VALUES (?, NULL, 0, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?)',
    [id, name.trim(), opts.slug ?? await allocateThemeSlug(null, name), description?.trim() ?? null, resolvedStatus, logo_contains_gym_name ?? true, JSON.stringify(mergedTokens), resolvePlatformActor(req.superadminName)],
  );
  const { rows } = await db.query(
    `SELECT ${THEME_SELECT_COLS} FROM themes WHERE id = ?`,
    [id],
  );
  recordAudit(req, { action: 'create', entityType: 'theme', entityId: id, next: shapeTheme(rows[0]) });
  return { ok: true, id };
}

themesRouter.post('/', requireSuperadmin, async (req, res) => {
  const result = await createBaseTheme(req, req.body);
  if (!result.ok) return res.status(result.status).json(result.body);
  const { rows } = await db.query(`SELECT ${THEME_SELECT_COLS} FROM themes WHERE id = ?`, [result.id]);
  res.status(201).json(shapeTheme(rows[0]));
});

// ─── Update name / tokens / status ───────────────────────────────────────────

/** Updates a Base Theme's own content (the editor's `PUT /:id` and #3860's import). */
export async function updateBaseTheme(
  req: express.Request,
  themeId: string,
  body: Record<string, any>,
): Promise<BaseThemeWriteResult> {
  const { name, description, tokens, status, logo_contains_gym_name } = body ?? {};
  const ALLOWED_STATUSES = ['draft', 'active', 'inactive'];
  if (status !== undefined && !ALLOWED_STATUSES.includes(status)) {
    return refuseTheme(400, { error: `status must be one of: ${ALLOWED_STATUSES.join(', ')}` });
  }
  if (logo_contains_gym_name !== undefined && typeof logo_contains_gym_name !== 'boolean') {
    return refuseTheme(400, { error: 'logo_contains_gym_name must be a boolean' });
  }
  if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
    return refuseTheme(400, { error: 'name must be a non-empty string' });
  }
  if (description !== undefined && description !== null && typeof description !== 'string') {
    return refuseTheme(400, { error: 'description must be a string' });
  }

  const { rows: existingRows } = await db.query(
    'SELECT id, name, status, tokens, logo_mime, logo_updated_at, logo_contains_gym_name, deleted_at FROM themes WHERE id = ? AND gym_id IS NULL',
    [themeId],
  );
  if (existingRows.length === 0) return refuseTheme(404, { error: 'Theme not found', cause: 'not_found' });
  const current = existingRows[0];
  if (current.deleted_at) return refuseTheme(409, { error: 'Theme is deleted' });

  // Block status downgrade when theme is assigned
  if (status === 'draft' || status === 'inactive') {
    const { isGymDefault, centerCount } = await checkThemeProtected(themeId);
    if (isGymDefault) {
      return refuseTheme(409, {
        error: `This Theme cannot be marked as ${status === 'draft' ? 'Draft' : 'Inactive'} because it is configured as the Gym Default Theme.`,
      });
    }
    if (centerCount > 0) {
      return refuseTheme(409, {
        error: `This Theme cannot be marked as ${status === 'draft' ? 'Draft' : 'Inactive'} because it is assigned to one or more Centers.`,
      });
    }
  }

  if (name !== undefined && name.trim() !== current.name) {
    const { rows: nameConflict } = await db.query(
      'SELECT id FROM themes WHERE name = ? AND deleted_at IS NULL AND id != ?',
      [name.trim(), themeId],
    );
    if (nameConflict.length > 0) return refuseTheme(409, { error: 'A theme with this name already exists' });
  }

  let tokensMerged = typeof current.tokens === 'string' ? JSON.parse(current.tokens) : current.tokens;
  if (tokens !== undefined) {
    tokensMerged = tokens;
    const err = validateTokens(tokensMerged);
    if (err) return refuseTheme(400, { error: err });
  }

  await db.query(
    `UPDATE themes SET
       name                   = COALESCE(?, name),
       description            = CASE WHEN ? IS NOT NULL THEN ? ELSE description END,
       status                 = COALESCE(?, status),
       logo_contains_gym_name = COALESCE(?, logo_contains_gym_name),
       tokens                 = ?,
       modified_at            = UTC_TIMESTAMP(),
       modified_by            = ?
     WHERE id = ?`,
    [name?.trim() ?? null, description !== undefined ? description : null, description ?? null, status ?? null, logo_contains_gym_name ?? null, JSON.stringify(tokensMerged), resolvePlatformActor(req.superadminName), themeId],
  );
  const { rows } = await db.query(
    `SELECT ${THEME_SELECT_COLS} FROM themes WHERE id = ?`,
    [themeId],
  );
  recordAudit(req, { action: 'update', entityType: 'theme', entityId: themeId, previous: shapeTheme(current), next: shapeTheme(rows[0]) });
  return { ok: true, id: themeId };
}

themesRouter.put('/:id', requireSuperadmin, async (req, res) => {
  const result = await updateBaseTheme(req, String(req.params.id), req.body);
  if (!result.ok) return res.status(result.status).json(result.body);
  const { rows } = await db.query(`SELECT ${THEME_SELECT_COLS} FROM themes WHERE id = ?`, [result.id]);
  res.json(shapeTheme(rows[0]));
});

// ─── Logo upload ──────────────────────────────────────────────────────────────
//
// #829: a Base Theme logo is an object in the *platform's* own folder, under
// `cordel/themes/<theme_id>-<sanitized name>/logo/logo.<ext>` — the same shape a
// Custom Theme's has had since #824, off `PLATFORM_STORAGE_ROOT` rather than a
// gym's `storage_folder_prefix`, because a Base Theme is a `gym_id IS NULL` row
// that hangs off no gym. It replaces the `themes.logo_bytes` MEDIUMBLOB #824
// deliberately left in place: the reason for the blob was that the platform had
// nowhere to upload to, and `cordel/` has been a real root since #732.
//
// The columns are the Custom Theme's own, not a second set (#829's answer on the
// thread): `logo_object_key` holds the key, `logo_bytes` is cleared in the same
// statement — migration 180's `chk_themes_logo_storage` forbids a row carrying
// both — and the URL is *derived* from the key by `themeLogoUrl()` rather than
// stored. Rows uploaded before this keep their blob and still render, because
// `GET /themes/:id/logo` prefers the object and falls back to the bytes; they
// move the next time the logo is replaced, the same rule #824 used.
//
// Neither the folder nor the key comes from the request: the prefix is the
// `cordel` constant and the theme is looked up with `gym_id IS NULL`, so a
// Custom Theme is simply 404 here (§8) and an upload cannot be aimed at another
// theme's storage. The extension comes from the server-validated MIME type — the
// uploaded file's name reaches the key at no point (§2).
//
// The failure modes and their `stage`/`path` diagnostics are the gym route's
// (#824), minus the 409: the platform folder is a constant rather than a per-gym
// row, so no gym's bucket gates it and its markers are written on demand here.

/**
 * Stores a Base Theme logo (the editor's `POST /:id/logo` and #3860's import).
 * Sends the response itself, like every handler of this router.
 */
export async function uploadBaseThemeLogo(req: express.Request, res: express.Response, themeId: string) {
  // A request can repeat the header, so what Node leaves here is not
  // necessarily the string its type says: an array would reach
  // `buildThemeLogoKey()` below as the stored object's extension
  // (CodeQL `js/type-confusion-through-parameter-tampering`), so it is
  // narrowed here rather than asserted.
  const rawContentType: unknown = req.headers['content-type'];
  const mime = typeof rawContentType === 'string' ? rawContentType.split(';')[0]?.trim() : undefined;
  if (!mime || !ALLOWED_MIME_TYPES.includes(mime)) {
    return res.status(415).json({ error: `Unsupported image type. Allowed: ${ALLOWED_MIME_TYPES.join(', ')}`, cause: 'invalid_file' });
  }
  // `req.body` is whatever a parser left there, and a request can make that a
  // string or an array — both of which carry a `length` and numeric indices,
  // so they would flow into the size check and the stored object below as if
  // they were bytes (CodeQL `js/type-confusion-through-parameter-tampering`).
  const raw: unknown = req.body;
  if (typeof raw === 'string' || Array.isArray(raw) || !Buffer.isBuffer(raw)) {
    return res.status(400).json({ error: 'Request body must be raw image bytes', cause: 'invalid_file' });
  }
  const body: Buffer = raw;
  if (body.length === 0) return res.status(400).json({ error: 'Request body is empty', cause: 'invalid_file' });
  if (body.length > LOGO_MAX_BYTES) {
    return res.status(413).json({ error: 'Logo exceeds 512 KB limit', cause: 'invalid_file' });
  }
  const svgProblem = mime === 'image/svg+xml' ? svgUploadProblem(body) : null;
  if (svgProblem) return res.status(400).json({ error: SVG_PROBLEM_MESSAGES[svgProblem], cause: 'invalid_file' });

  if (!isStorageConfigured()) {
    const missingConfig = getMissingStorageConfigKeys();
    return res.status(503).json({
      error: `Cloudflare storage has not been configured for this deployment (missing: ${missingConfig.join(', ')})`,
      stage: 'resolve_path',
      cause: 'not_configured',
      missingConfig,
      diagnostics: getStorageDiagnostics(),
    });
  }

  // The theme's slug names its folder (#3917), so a rename moves nothing; a key
  // the row still holds from another layout or file type is swept below.
  const { rows: existing } = await db.query<{ id: string; name: string; slug: string | null; logo_object_key: string | null }>(
    'SELECT id, name, slug, logo_object_key FROM themes WHERE id = ? AND gym_id IS NULL AND deleted_at IS NULL',
    [themeId],
  );
  if (existing.length === 0) return res.status(404).json({ error: 'Theme not found', cause: 'not_found' });
  const theme = existing[0];

  const key = buildThemeLogoKey(PLATFORM_STORAGE_ROOT, theme.id, themeFolderIdentifier(theme), mime);

  // `cordel/`, `cordel/themes/`, the theme's own folder and its `logo/` leaf,
  // created on demand — the same chain the Base Theme Members upload writes
  // (#732), because no Gym Bucket Initialization owns the platform root.
  // Idempotent: every key ends in `/`, so what it overwrites is always another
  // zero-byte marker and never a file.
  const logoFolderKeys = [
    ...themeRootFolderKeys(PLATFORM_STORAGE_ROOT),
    ...themeLogoFolderKeys(PLATFORM_STORAGE_ROOT, theme.id, themeFolderIdentifier(theme)),
  ];
  try {
    await ensureStorageFolders(logoFolderKeys);
  } catch (err: any) {
    const details = err instanceof StorageOperationError
      ? err.details
      : describeStorageError(err, { operation: 'ensureStorageFolders', key });
    logger.error(
      { err, details, diagnostics: getStorageDiagnostics(), cause: storageCauseFromDetails(details), actor: (req as any).auth?.userId ?? null, themeId: theme.id },
      'Cloudflare R2 base theme logo folder creation failed',
    );
    return res.status(502).json({
      error: `Failed to create the theme logo folder: ${details.message}`,
      stage: folderStageForKey(details.key, logoFolderKeys, 'create_logo_folder'),
      path: details.key ?? key,
      cause: storageCauseFromDetails(details),
      details,
    });
  }

  try {
    await uploadStorageObject(key, mime, body);
  } catch (err: any) {
    const details = err instanceof StorageOperationError
      ? err.details
      : describeStorageError(err, { operation: 'uploadStorageObject', key });
    logger.error(
      { err, details, diagnostics: getStorageDiagnostics(), cause: storageCauseFromDetails(details), actor: (req as any).auth?.userId ?? null, themeId: theme.id },
      'Cloudflare R2 base theme logo upload failed',
    );
    return res.status(502).json({
      error: `Failed to upload logo: ${details.message}`,
      stage: 'upload_logo',
      path: key,
      cause: storageCauseFromDetails(details),
      details,
    });
  }

  // One logo per theme: `logo.png` and `logo.svg` are different keys, and so
  // are two folders of a renamed theme, so whatever this theme pointed at
  // before is removed. Best-effort *after* the new logo is safely stored — the
  // upload has already succeeded and is what was asked for, so a failure here
  // is an orphan to sweep, not a failed save. No sibling theme is touched: the
  // key names this theme's own folder.
  const previousKey = theme.logo_object_key;
  if (previousKey && previousKey !== key) {
    try {
      await deleteStorageObject(previousKey);
    } catch (err: any) {
      const details = err instanceof StorageOperationError
        ? err.details
        : describeStorageError(err, { operation: 'deleteStorageObject', key: previousKey });
      logger.warn(
        { err, details, themeId: theme.id },
        'Replaced base theme logo left an orphaned object in Cloudflare R2',
      );
    }
  }

  // `logo_bytes = NULL`: R2 is the source of the binary now, and leaving the
  // old blob behind would be a second copy the readers could prefer.
  await db.query(
    'UPDATE themes SET logo_bytes = NULL, logo_object_key = ?, logo_mime = ?, logo_updated_at = UTC_TIMESTAMP(), modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ?',
    [key, mime, resolvePlatformActor(req.superadminName), theme.id],
  );
  const { rows } = await db.query(
    `SELECT ${THEME_SELECT_COLS} FROM themes WHERE id = ?`,
    [theme.id],
  );
  res.json(shapeTheme(rows[0], await loadThemeMemberImages(theme.id)));
}

themesRouter.post(
  '/:id/logo',
  requireSuperadmin,
  express.raw({ type: (req: any) => (req.headers['content-type'] ?? '').startsWith('image/'), limit: '600kb' }),
  (req, res) => uploadBaseThemeLogo(req, res, String(req.params.id)),
);

// ─── Logo delete ──────────────────────────────────────────────────────────────

/** Removes a Base Theme's logo. The editor's `DELETE` and the import's removal (#3917) share it. */
export async function removeBaseThemeLogo(req: express.Request, res: express.Response, themeId: string) {
  const { rows: existing } = await db.query<{ id: string; logo_object_key: string | null }>(
    'SELECT id, logo_object_key FROM themes WHERE id = ? AND gym_id IS NULL AND deleted_at IS NULL',
    [themeId],
  );
  if (existing.length === 0) return res.status(404).json({ error: 'Theme not found', cause: 'not_found' });

  // #829, as the gym route has done since #713: an R2-backed logo leaves the
  // bucket first, and unlike the orphan sweep on replace this failure is
  // reported (502) with the row left alone — clearing the reference while the
  // file survives would strand an object nothing points at any more. A row that
  // is still a blob has no object, so there is nothing to delete for it.
  const key: string | null = existing[0].logo_object_key ?? null;
  if (key) {
    try {
      await deleteStorageObject(key);
    } catch (err: any) {
      const details = err instanceof StorageOperationError
        ? err.details
        : describeStorageError(err, { operation: 'deleteStorageObject', key });
      logger.error(
        { err, details, diagnostics: getStorageDiagnostics(), cause: storageCauseFromDetails(details), actor: (req as any).auth?.userId ?? null, themeId: themeId },
        'Cloudflare R2 base theme logo delete failed',
      );
      return res.status(502).json({
        error: `Failed to remove logo: ${details.message}`,
        stage: 'remove_logo',
        path: key,
        cause: storageCauseFromDetails(details),
        details,
      });
    }
  }

  await db.query(
    'UPDATE themes SET logo_bytes = NULL, logo_object_key = NULL, logo_mime = NULL, logo_updated_at = NULL, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ?',
    [resolvePlatformActor(req.superadminName), themeId],
  );
  const { rows } = await db.query(
    `SELECT ${THEME_SELECT_COLS} FROM themes WHERE id = ?`,
    [themeId],
  );
  res.json(shapeTheme(rows[0], await loadThemeMemberImages(existing[0].id)));
}

themesRouter.delete('/:id/logo', requireSuperadmin, (req, res) => removeBaseThemeLogo(req, res, String(req.params.id)));

// ─── Members App background images (base themes) ─────────────────────────────
//
// #732: the six fixed slots a Custom Theme has carried since #725, now on a
// Base Theme too — stored in the *platform's* own R2 folder, under
// `cordel/themes/<theme_id>-<name>/members_app/<slot>.png`.
//
// The routes below take neither the folder nor the object key from the request:
// the prefix is the `cordel` constant, the theme is looked up with
// `gym_id IS NULL` (so a Custom Theme is simply 404 here, whoever asks) and the
// key is derived from those two plus the slot. That is what makes "a client
// must not be able to manipulate another Theme's assets by changing the Theme
// ID or storage path" true by construction. `requireSuperadmin` is the same
// authorization every other Base Theme write on this router uses.
//
// The storage failure modes are #417's, as the Custom Theme routes use them:
// 503 when the deployment has no R2, 502 when an R2 call fails. There is no 409
// counterpart — the platform folder is a constant, not a per-gym row, and its
// markers are written by the upload itself.

/** The Base Theme this request may write Members images to, or null (404 sent). */
async function resolveWritableBaseTheme(
  themeId: string,
  res: express.Response,
): Promise<{ id: string; name: string; slug: string | null } | null> {
  const { rows } = await db.query<{ id: string; name: string; slug: string | null }>(
    'SELECT id, name, slug FROM themes WHERE id = ? AND gym_id IS NULL AND deleted_at IS NULL',
    [themeId],
  );
  if (rows.length === 0) {
    res.status(404).json({ error: 'Theme not found', cause: 'not_found' });
    return null;
  }
  return rows[0];
}

/**
 * Stores one Members App image of a Base Theme (the editor's route and #3860's
 * import). `mimeOverride` is the import's: the type it read from the bytes,
 * since an archived `<slot>.png` may hold any of the accepted types.
 */
export async function uploadBaseThemeMembersImage(
  req: express.Request,
  res: express.Response,
  themeId: string,
  slot: string,
  mimeOverride?: string,
) {
  if (!isMemberImageSlot(slot)) {
    return res.status(400).json({ error: `Unknown Members image slot. Allowed: ${MEMBER_IMAGE_SLOTS.join(', ')}` });
  }
  const mime = mimeOverride ?? req.headers['content-type']?.split(';')[0]?.trim();
  if (!mime || !(MEMBER_IMAGE_MIME_TYPES as readonly string[]).includes(mime)) {
    return res.status(415).json({ error: `Unsupported image type. Allowed: ${MEMBER_IMAGE_MIME_TYPES.join(', ')}`, cause: 'invalid_file' });
  }
  // `req.body` is whatever a parser left there, and a request can make that a
  // string or an array — both of which carry a `length` and numeric indices,
  // so they would flow into the size and signature checks below as if they
  // were bytes (CodeQL `js/type-confusion-through-parameter-tampering`).
  const raw: unknown = req.body;
  if (typeof raw === 'string' || Array.isArray(raw) || !Buffer.isBuffer(raw)) {
    return res.status(400).json({ error: 'Request body must be raw image bytes', cause: 'invalid_file' });
  }
  const body: Buffer = raw;
  if (body.length === 0) return res.status(400).json({ error: 'Request body is empty', cause: 'invalid_file' });
  if (body.length > MEMBER_IMAGE_MAX_BYTES) {
    return res.status(413).json({ error: `Image exceeds ${MEMBER_IMAGE_MAX_BYTES / (1024 * 1024)} MB limit`, cause: 'invalid_file' });
  }
  // The header is the client's word; the signature is the file's. #732
  // requires the server to validate independently of the browser.
  if (!bytesMatchImageMime(mime, body)) {
    return res.status(400).json({ error: 'File contents do not match the declared image type', cause: 'invalid_file' });
  }

  if (!isStorageConfigured()) {
    const missingConfig = getMissingStorageConfigKeys();
    return res.status(503).json({
      error: `Cloudflare storage has not been configured for this deployment (missing: ${missingConfig.join(', ')})`,
      // #1042: this answer named neither the step nor the cause, so the
      // admin could say only "something failed" — the same drift as the 502
      // below it.
      stage: 'resolve_path',
      cause: 'not_configured',
      missingConfig,
    });
  }

  const theme = await resolveWritableBaseTheme(themeId, res);
  if (!theme) return;

  const key = buildThemeMemberImageKey(PLATFORM_STORAGE_ROOT, theme.id, themeFolderIdentifier(theme), slot);
  // The row before this upload: it is what stays in place if anything below
  // fails, which is how "the existing image remains available if replacement
  // fails" holds — nothing is written until the new object is in the bucket.
  const { rows: previous } = await db.query<{ object_key: string }>(
    'SELECT object_key FROM theme_member_images WHERE gym_id IS NULL AND theme_id = ? AND slot = ?',
    [theme.id, slot],
  );

  const memberFolderKeys = themeMemberFolderKeys(PLATFORM_STORAGE_ROOT, theme.id, themeFolderIdentifier(theme));
  try {
    await ensureStorageFolders(memberFolderKeys);
    await uploadStorageObject(key, mime, body);
  } catch (err: any) {
    const details = err instanceof StorageOperationError
      ? err.details
      : describeStorageError(err, { operation: 'uploadStorageObject', key });
    logger.error(
      { err, details, diagnostics: getStorageDiagnostics(), cause: storageCauseFromDetails(details), actor: (req as any).auth?.userId ?? null, themeId: theme.id, slot },
      'Cloudflare R2 base theme Members image upload failed',
    );
    return res.status(502).json({
      error: `Failed to upload image: ${details.message}`,
      // #1042: this was the one storage answer in either Theme router that
      // named neither the step nor the object — the Base Themes counterpart
      // of the drift #830 removed from the admin. Two calls share this
      // handler, so the stage is read off the one that actually threw.
      stage: details.operation === 'ensureStorageFolders'
        ? folderStageForKey(details.key, memberFolderKeys, 'create_members_folder')
        : 'upload_members_image',
      path: details.key ?? key,
      cause: storageCauseFromDetails(details),
      details,
    });
  }

  // The key is deterministic, so a replacement normally overwrites the object
  // it replaces and there is nothing to clean up. The exception is a theme
  // renamed since the last upload: its folder moved, so the row's old key is
  // now unreachable. Removing it is best-effort *after* the new object is
  // safely stored — a failure here is an orphan to sweep, not a failed save.
  const staleKey = previous[0]?.object_key;
  if (staleKey && staleKey !== key) {
    try {
      await deleteStorageObject(staleKey);
    } catch (err: any) {
      const details = err instanceof StorageOperationError
        ? err.details
        : describeStorageError(err, { operation: 'deleteStorageObject', key: staleKey });
      logger.warn(
        { err, details, themeId: theme.id, slot },
        'Replaced base theme Members image left an orphaned object in Cloudflare R2',
      );
    }
  }

  // One upsert against `uq_theme_member_images (theme_id, slot)` rather than a
  // branch on the row read above: two uploads of the same slot racing each
  // other would otherwise both see "no row" and the second would fail on the
  // unique key. `modified_at` is assigned explicitly because a replacement
  // writes the *same* key and MySQL skips a row whose assigned values all
  // match — which would freeze the `?v=` cache-buster the Members App reads.
  // `gym_id` is assigned too, so whichever router wrote last also owns the
  // row: the column is what says whether an image is the platform's, and no
  // cross-table CHECK can keep it in step with `themes.gym_id`.
  await db.query(
    `INSERT INTO theme_member_images (gym_id, theme_id, slot, object_key, created_at, modified_at)
     VALUES (NULL, ?, ?, ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())
     ON DUPLICATE KEY UPDATE
       gym_id      = VALUES(gym_id),
       object_key  = VALUES(object_key),
       modified_at = UTC_TIMESTAMP()`,
    [theme.id, slot, key],
  );

  const { rows } = await db.query(
    `SELECT ${THEME_SELECT_COLS} FROM themes WHERE id = ?`,
    [theme.id],
  );
  res.json(shapeTheme(rows[0], await loadThemeMemberImages(theme.id)));
}

themesRouter.post(
  '/:id/members-images/:slot',
  requireSuperadmin,
  express.raw({ type: (req: any) => (req.headers['content-type'] ?? '').startsWith('image/'), limit: MEMBER_IMAGE_MAX_BYTES + 64 * 1024 }),
  (req, res) => uploadBaseThemeMembersImage(req, res, String(req.params.id), String(req.params.slot)),
);

/** Clears one Members App slot of a Base Theme. The editor's `DELETE` and the import's removal (#3917) share it. */
export async function removeBaseThemeMembersImage(req: express.Request, res: express.Response, themeId: string, slot: string) {
  if (!isMemberImageSlot(slot)) {
    return res.status(400).json({ error: `Unknown Members image slot. Allowed: ${MEMBER_IMAGE_SLOTS.join(', ')}` });
  }
  const theme = await resolveWritableBaseTheme(themeId, res);
  if (!theme) return;

  // #732, deliberately unlike the logo: Remove clears the reference and leaves
  // the object in the bucket. The row — not the object — is what makes a slot
  // configured, so the slot reads `null` immediately, and re-uploading later
  // writes the same deterministic key again rather than a second one. Nothing
  // here touches storage, so nothing here can fail on it.
  await db.query(
    'DELETE FROM theme_member_images WHERE gym_id IS NULL AND theme_id = ? AND slot = ?',
    [theme.id, slot],
  );

  const { rows } = await db.query(
    `SELECT ${THEME_SELECT_COLS} FROM themes WHERE id = ?`,
    [theme.id],
  );
  res.json(shapeTheme(rows[0], await loadThemeMemberImages(theme.id)));
}

themesRouter.delete(
  '/:id/members-images/:slot',
  requireSuperadmin,
  (req, res) => removeBaseThemeMembersImage(req, res, String(req.params.id), String(req.params.slot)),
);

// ─── Initialize a Base Theme's Cloudflare storage structure (#828) ────────────

/**
 * Creates (or re-creates) the folders a Base Theme's own assets live in:
 * `cordel/themes/<theme_id>-<sanitized name>/` with its `Logo/` and `Members/`
 * leaves. The same three markers a Custom Theme gets (#827), off
 * `PLATFORM_STORAGE_ROOT` rather than a gym's prefix, because a Base Theme is a
 * `gym_id IS NULL` row with no `storage_folder_prefix` to hang off.
 *
 * There is no `409` counterpart to the Custom Theme route's: the platform folder
 * is a constant, not a per-gym row, so no gym's bucket gates it and nothing has
 * to have been initialized first. A `503` for a deployment with no R2 is still
 * possible, and an R2 failure is a `502` naming the marker that broke.
 *
 * Idempotent (§3), and creation-time initialization deliberately has no
 * counterpart here: `POST /platform/themes` writes no folders (a Base Theme is
 * governed by no gym's bucket), so this manual action is the only way its tree
 * exists before the first upload — which creates its own leaf on demand either
 * way. Nothing here deletes or overwrites an object, and nothing writes to
 * `themes`.
 */
themesRouter.post('/:id/storage/initialize', requireSuperadmin, async (req, res) => {
  if (!isStorageConfigured()) {
    const missingConfig = getMissingStorageConfigKeys();
    return res.status(503).json({
      error: `Cloudflare storage has not been configured for this deployment (missing: ${missingConfig.join(', ')})`,
      stage: 'resolve_path',
      cause: 'not_configured',
      missingConfig,
      diagnostics: getStorageDiagnostics(),
    });
  }

  // A Custom Theme is simply 404 here, whoever asks: its objects live in its
  // gym's own folder and are initialized by
  // `POST /system/themes/:id/storage/initialize`.
  const theme = await resolveWritableBaseTheme(req.params.id as string, res);
  if (!theme) return;

  const folders = themeStorageFolderKeys(PLATFORM_STORAGE_ROOT, theme.id, themeFolderIdentifier(theme));
  try {
    await ensureStorageFolders(folders);
  } catch (err: any) {
    const details = err instanceof StorageOperationError
      ? err.details
      : describeStorageError(err, { operation: 'ensureStorageFolders', key: folders[0] });
    logger.error(
      { err, details, diagnostics: getStorageDiagnostics(), cause: storageCauseFromDetails(details), actor: (req as any).auth?.userId ?? null, themeId: theme.id },
      'Cloudflare R2 base theme folder creation failed',
    );
    return res.status(502).json({
      error: `Failed to create the theme storage folders: ${details.message}`,
      stage: themeFolderStageForKey(details.key, folders),
      path: details.key ?? folders[0],
      cause: storageCauseFromDetails(details),
      details,
    });
  }

  recordAudit(req, {
    action: 'initialize_storage',
    entityType: 'theme',
    entityId: theme.id,
    next: { folders },
  });
  res.json({ initialized: true, folders });
});

// ─── Clone a base theme into a new base theme ────────────────────────────────

themesRouter.post('/clone/:sourceId', requireSuperadmin, async (req, res) => {
  const { rows: source } = await db.query(
    'SELECT id, name, tokens, logo_contains_gym_name FROM themes WHERE id = ? AND gym_id IS NULL AND deleted_at IS NULL',
    [req.params.sourceId],
  );
  if (source.length === 0) return res.status(404).json({ error: 'Theme not found', cause: 'not_found' });

  const src = source[0];
  const baseName = req.body?.name?.trim() || `${src.name} (copy)`;

  const { rows: nameConflict } = await db.query(
    'SELECT id FROM themes WHERE gym_id IS NULL AND name = ? AND deleted_at IS NULL',
    [baseName],
  );
  if (nameConflict.length > 0) return res.status(409).json({ error: 'A theme with this name already exists' });

  const id = randomUUID();
  const tokens = typeof src.tokens === 'string' ? src.tokens : JSON.stringify(src.tokens);
  await db.query(
    "INSERT INTO themes (id, gym_id, is_system_default, name, slug, status, logo_contains_gym_name, tokens, created_at, created_by) VALUES (?, NULL, 0, ?, ?, 'draft', ?, ?, UTC_TIMESTAMP(), ?)",
    [id, baseName, await allocateThemeSlug(null, baseName), src.logo_contains_gym_name, tokens, resolvePlatformActor(req.superadminName)],
  );
  const { rows } = await db.query(
    `SELECT ${THEME_SELECT_COLS} FROM themes WHERE id = ?`,
    [id],
  );
  recordAudit(req, { action: 'clone', entityType: 'theme', entityId: id, next: shapeTheme(rows[0]) });
  res.status(201).json(shapeTheme(rows[0]));
});

// ─── Set system default ───────────────────────────────────────────────────────

themesRouter.put('/:id/set-system-default', requireSuperadmin, async (req, res) => {
  const { rows: existing } = await db.query(
    'SELECT id FROM themes WHERE id = ? AND gym_id IS NULL AND deleted_at IS NULL',
    [req.params.id],
  );
  if (existing.length === 0) return res.status(404).json({ error: 'Theme not found', cause: 'not_found' });

  await db.query('UPDATE themes SET is_system_default = 0 WHERE gym_id IS NULL');
  await db.query(
    'UPDATE themes SET is_system_default = 1, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ?',
    [resolvePlatformActor(req.superadminName), req.params.id],
  );
  recordAudit(req, { action: 'update', entityType: 'theme', entityId: req.params.id, next: { is_system_default: true } });
  res.json({ ok: true });
});

// ─── Soft delete ──────────────────────────────────────────────────────────────

themesRouter.delete('/:id', requireSuperadmin, async (req, res) => {
  const { rows: existing } = await db.query('SELECT id, deleted_at FROM themes WHERE id = ? AND gym_id IS NULL', [req.params.id]);
  if (existing.length === 0) return res.status(404).json({ error: 'Theme not found', cause: 'not_found' });
  if (existing[0].deleted_at) return res.status(409).json({ error: 'Theme is already deleted' });

  const { isGymDefault, centerCount } = await checkThemeProtected(req.params.id as string);
  if (isGymDefault) {
    return res.status(409).json({ error: 'This Theme cannot be deleted because it is configured as the Gym Default Theme.' });
  }
  if (centerCount > 0) {
    return res.status(409).json({ error: 'This Theme cannot be deleted because it is assigned to one or more Centers.' });
  }

  await db.query(
    "UPDATE themes SET status = 'deleted', deleted_at = UTC_TIMESTAMP(), deleted_by = ? WHERE id = ?",
    [resolvePlatformActor(req.superadminName), req.params.id],
  );
  recordAudit(req, { action: 'delete', entityType: 'theme', entityId: req.params.id });
  res.status(204).send();
});

// ─── Public logo endpoint ─────────────────────────────────────────────────────

themesPublicRouter.get('/:id/logo', async (req, res) => {
  // An SVG opened as a page would run its code on this origin, or on the app's whose proxy forwards it.
  res.set('Content-Security-Policy', THEME_LOGO_CSP);
  res.set('X-Content-Type-Options', 'nosniff');
  const { rows } = await db.query(
    'SELECT logo_bytes, logo_mime, logo_object_key FROM themes WHERE id = ? AND deleted_at IS NULL',
    [req.params.id],
  );
  // #713/#829: a theme logo lives in R2 — the gym's folder for a Custom Theme,
  // the platform's for a Base Theme — and this endpoint stays the one logo URL
  // every consumer can use whichever way the binary is stored: it reads the
  // object and returns the bytes, and falls back to the `logo_bytes` blob a row
  // written before its side moved to R2 still holds. Deliberately not a
  // redirect to the bucket: the Payment app loads this URL under
  // `img-src 'self'` (its nginx proxies `/themes/` for exactly that reason) and
  // CSP still matches a redirect's host, so a 302 would be blocked there.
  // Clients that hold the theme shape use its `logo_url` and skip this hop.
  const objectKey: string | null = rows[0]?.logo_object_key ?? null;
  if (objectKey) {
    if (!isStorageConfigured()) return res.status(503).json({ error: 'Cloudflare storage is not configured for this deployment' });
    try {
      const object = await getStorageObject(objectKey);
      res.set('Content-Type', object.contentType ?? rows[0].logo_mime ?? 'application/octet-stream');
      res.set('Cache-Control', 'public, max-age=31536000, immutable');
      return res.send(object.body);
    } catch (err: any) {
      const details = err instanceof StorageOperationError
        ? err.details
        : describeStorageError(err, { operation: 'getStorageObject', key: objectKey });
      // A missing object is a 404 like a missing blob; anything else is the
      // storage layer failing, which an unauthenticated caller gets as a 502
      // without the platform detail (that goes to the log).
      logger.error({ err, details, themeId: req.params.id }, 'Cloudflare R2 theme logo read failed');
      const notFound = details.httpStatusCode === 404 || details.name === 'NoSuchKey';
      return res.status(notFound ? 404 : 502).json({ error: notFound ? 'Logo not found' : 'Failed to read logo' });
    }
  }
  if (rows.length === 0 || !rows[0].logo_bytes || !rows[0].logo_mime) {
    return res.status(404).json({ error: 'Logo not found' });
  }
  res.set('Content-Type', rows[0].logo_mime);
  res.set('Cache-Control', 'public, max-age=31536000, immutable');
  res.send(rows[0].logo_bytes);
});

// #2881: the logo symbol, public and same-origin for the Payment app's tab
// icon (its CSP is `img-src 'self'`, so the R2 URL itself would be blocked).
// The bytes are read and returned, never redirected, for `GET /:id/logo`'s reason.
themesPublicRouter.get('/:id/logo-symbol', async (req, res) => {
  const { rows } = await db.query(
    'SELECT logo_symbol_object_key FROM themes WHERE id = ? AND deleted_at IS NULL',
    [req.params.id],
  );
  const objectKey: string | null = rows[0]?.logo_symbol_object_key ?? null;
  if (!objectKey) return res.status(404).json({ error: 'Logo symbol not found' });
  if (!isStorageConfigured()) return res.status(503).json({ error: 'Cloudflare storage is not configured for this deployment' });
  try {
    const object = await getStorageObject(objectKey);
    res.set('Content-Type', object.contentType ?? 'image/webp');
    res.set('Cache-Control', 'public, max-age=31536000, immutable');
    return res.send(object.body);
  } catch (err: any) {
    const details = err instanceof StorageOperationError
      ? err.details
      : describeStorageError(err, { operation: 'getStorageObject', key: objectKey });
    logger.error({ err, details, themeId: req.params.id }, 'Cloudflare R2 theme logo symbol read failed');
    const notFound = details.httpStatusCode === 404 || details.name === 'NoSuchKey';
    return res.status(notFound ? 404 : 502).json({ error: notFound ? 'Logo symbol not found' : 'Failed to read logo symbol' });
  }
});

// ─── Logo symbol (#2157) ─────────────────────────────────────────────────────

function baseLogoSymbolScope(req: express.Request, res: express.Response): LogoSymbolScope {
  return {
    themeWhere: { sql: 'AND gym_id IS NULL', params: [] },
    // The platform root has no Gym Bucket Initialization: its markers are written on demand.
    resolveRoot: async () => {
      if (!isStorageConfigured()) {
        const missingConfig = getMissingStorageConfigKeys();
        res.status(503).json({
          error: `Cloudflare storage has not been configured for this deployment (missing: ${missingConfig.join(', ')})`,
          stage: 'resolve_path',
          cause: 'not_configured',
          missingConfig,
          diagnostics: getStorageDiagnostics(),
        });
        return null;
      }
      return { prefix: PLATFORM_STORAGE_ROOT, rootFolderKeys: themeRootFolderKeys(PLATFORM_STORAGE_ROOT) };
    },
    actor: () => resolvePlatformActor(req.superadminName),
    respond: async (themeId) => {
      const { rows } = await db.query(`SELECT ${THEME_SELECT_COLS} FROM themes WHERE id = ?`, [themeId]);
      res.json(shapeTheme(rows[0], await loadThemeMemberImages(themeId)));
    },
    logContext: { actor: (req as any).auth?.userId ?? null },
  };
}

themesRouter.post('/:id/logo-symbol', requireSuperadmin, logoSymbolBodyParser, async (req, res, next) => {
  try { await uploadLogoSymbol(baseLogoSymbolScope(req, res), req, res); } catch (err) { next(err); }
});

themesRouter.delete('/:id/logo-symbol', requireSuperadmin, async (req, res, next) => {
  try { await removeLogoSymbol(baseLogoSymbolScope(req, res), req, res); } catch (err) { next(err); }
});

// ─── Home Image (#2287) ──────────────────────────────────────────────────────

function baseHomeImageScope(req: express.Request, res: express.Response): HomeImageScope {
  return { ...baseLogoSymbolScope(req, res) };
}

themesRouter.post('/:id/home-image', requireSuperadmin, homeImageBodyParser, async (req, res, next) => {
  try { await uploadHomeImage(baseHomeImageScope(req, res), req, res); } catch (err) { next(err); }
});

themesRouter.delete('/:id/home-image', requireSuperadmin, async (req, res, next) => {
  try { await removeHomeImage(baseHomeImageScope(req, res), req, res); } catch (err) { next(err); }
});

/** Stores a Base Theme's logo symbol through its own writer (#3860's import). */
export function uploadBaseThemeLogoSymbol(req: express.Request, res: express.Response, themeId: string) {
  return uploadLogoSymbol(baseLogoSymbolScope(req, res), req, res, themeId);
}

/** Stores a Base Theme's Home Image through its own writer (#3860's import). */
export function uploadBaseThemeHomeImage(req: express.Request, res: express.Response, themeId: string) {
  return uploadHomeImage(baseHomeImageScope(req, res), req, res, themeId);
}

/** Removes a Base Theme's logo symbol through its own writer (#3917's import). */
export function removeBaseThemeLogoSymbol(req: express.Request, res: express.Response, themeId: string) {
  return removeLogoSymbol(baseLogoSymbolScope(req, res), req, res, themeId);
}

/** Removes a Base Theme's Home Image through its own writer (#3917's import). */
export function removeBaseThemeHomeImage(req: express.Request, res: express.Response, themeId: string) {
  return removeHomeImage(baseHomeImageScope(req, res), req, res, themeId);
}
