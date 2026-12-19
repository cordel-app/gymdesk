import { ROLES_OF_MEMBERSHIP_SQL, membershipRoles } from '../domain/staffProfiles';
import { applyGymModulesInput, disabledModulesColumn, gymModuleStates, normalizeDisabledModules } from '../domain/gymModules';
import { invalidateGymModulesCache } from '../infra/featureFlags';
import { resolvePlatformActor } from '../domain/auditActor';
import { generateSlug } from '../domain/entitySlug';
import { allocateGlobalSlug } from './entity-slugs';
import { Request, Router } from 'express';
import { randomUUID } from 'node:crypto';
import { db } from '../infra/db';
import { tenantContext, requireRole, requireSuperadmin } from '../infra/tenantContext';
import { recordAudit } from '../infra/audit';
import { insertAndFetch } from '../infra/db-helpers';
import { ASSIGNABLE_ROLES, AppRole } from '../infra/permissions';
import {
  buildGymFolderPrefix,
  describeStorageError,
  getMissingStorageConfigKeys,
  getStorageDiagnostics,
  initializeGymBucket,
  isStorageConfigured,
  StorageOperationError,
} from '../infra/storage';
import { themeLogoUrl } from '../domain/themeLogo';
import { themeLogoSymbolUrl } from '../domain/themeLogoSymbol';
import { logger } from '../lib/logger';
import { isGymWritableStatus, parseGymStatusChange } from '../domain/gymMaintenance';
import {
  EMPTY_GYM_CONTACT,
  GYM_CONTACT_FIELDS,
  mentionsGymContact,
  parseGymContactInput,
  type GymContact,
} from '../domain/gymContact';
import {
  parseTaxProfileInput,
  taxProfileOptions,
  TAX_PROFILE_FIELDS,
  type TaxProfile,
} from '../domain/taxProfile';
import { recordComplianceEvent } from './compliance-audit-events';
import { parseMobileAppIdInput, parseMobileAppSchemeInput } from '../domain/gymMobileApp';
import { parseTermsConditionsUrlInput } from '../domain/gymTermsConditionsUrl';

export const gymsRouter = Router();
export const platformRouter = Router();

// SQL fragment to LEFT JOIN theme data onto a gyms query.
const THEME_JOIN = `
  LEFT JOIN themes t ON t.id = g.theme_id AND t.deleted_at IS NULL
`;
const THEME_SELECT = `
  , t.id AS theme_id_val, t.name AS theme_name, t.status AS theme_status,
    t.logo_mime AS theme_logo_mime, t.logo_updated_at AS theme_logo_updated_at,
    t.logo_object_key AS theme_logo_object_key,
  t.logo_symbol_object_key AS theme_logo_symbol_object_key, t.modified_at AS theme_modified_at,
    t.logo_contains_gym_name AS theme_logo_contains_gym_name,
    t.tokens AS theme_tokens
`;

// #636: the gym's Payment Provider, joined only into the superadmin reads below.
// It is deliberately absent from the user-facing `GET /gyms` (any member of the
// gym can call that): the row carries platform state — the provider's status and
// whether it is the platform default — that belongs to Cordel, not to a member.
// The join stays LEFT although the column is NOT NULL: a read is the wrong place
// to discover that a FK the database enforces has somehow been broken.
const PLATFORM_GYM_JOIN = `
  ${THEME_JOIN}
  LEFT JOIN payment_providers pp ON pp.id = g.payment_provider_id
`;
const PLATFORM_GYM_SELECT = `
  ${THEME_SELECT}
  , pp.id AS payment_provider_id_val, pp.name AS payment_provider_name,
    pp.provider_key AS payment_provider_key, pp.status AS payment_provider_status,
    pp.is_default AS payment_provider_is_default,
    DATE_FORMAT(g.tax_registration_date, '%Y-%m-%d') AS tax_registration_date
`;

// #3931: a new gym's Tax Profile is judged against an empty one, so the
// domain's own completeness rule is what a creation must meet.
const EMPTY_TAX_PROFILE = Object.fromEntries(TAX_PROFILE_FIELDS.map((k) => [k, null])) as unknown as TaxProfile;

/** Whether the body mentions any Tax Profile field. */
function mentionsTaxProfile(body: Record<string, unknown>): boolean {
  return TAX_PROFILE_FIELDS.some((k) => body[k] !== undefined);
}

// #599: gym rows are read with `g.*`, so the website API key hash must be
// dropped before a row is serialised — into a response or an audit payload.
function stripGymSecrets<T extends Record<string, any>>(row: T): Omit<T, 'website_api_key_hash'> {
  const { website_api_key_hash: _hash, ...rest } = row;
  return rest;
}

function attachTheme(row: any) {
  const {
    theme_id_val, theme_name, theme_status, theme_logo_mime, theme_logo_updated_at,
    theme_logo_object_key, theme_logo_symbol_object_key, theme_modified_at, theme_logo_contains_gym_name, theme_tokens,
    payment_provider_id_val, payment_provider_name, payment_provider_key,
    payment_provider_status, payment_provider_is_default,
    ...rest
  } = stripGymSecrets(row);
  // #636: the joined provider, alongside the raw `payment_provider_id` the edit
  // form submits back — same split as `theme_id` / `theme`. Only the superadmin
  // reads select these columns (PLATFORM_GYM_SELECT); the key is left off the
  // response entirely for the ones that don't, rather than serialised as null.
  const selectedProvider = 'payment_provider_id_val' in row;
  const payment_provider = payment_provider_id_val ? {
    id: payment_provider_id_val,
    name: payment_provider_name,
    provider_key: payment_provider_key,
    status: payment_provider_status,
    is_default: !!payment_provider_is_default,
  } : null;
  const theme = theme_id_val ? {
    id: theme_id_val,
    name: theme_name,
    status: theme_status,
    has_logo: !!theme_logo_mime,
    logo_updated_at: theme_logo_updated_at,
    // #713: set when the logo lives in the gym's R2 folder; null for a blob-backed
    // one, which `GET /themes/:id/logo` still serves.
    logo_url: themeLogoUrl({ logo_object_key: theme_logo_object_key, logo_updated_at: theme_logo_updated_at }),
    logo_symbol_url: themeLogoSymbolUrl({ logo_symbol_object_key: theme_logo_symbol_object_key, modified_at: theme_modified_at }),
    logo_contains_gym_name: !!theme_logo_contains_gym_name,
    tokens: typeof theme_tokens === 'string' ? JSON.parse(theme_tokens) : (theme_tokens ?? null),
  } : null;
  // #417: platform-wide flag (same for every gym on this deployment), not a
  // per-row DB column — lets the admin UI disable the init action.
  // #4580: the Application Modules, every one resolved to on/off rather than
  // the stored list of the disabled ones.
  const { disabled_modules, ...restWithoutModules } = rest as Record<string, unknown>;
  return {
    ...restWithoutModules,
    ...('disabled_modules' in rest ? { modules: gymModuleStates(disabled_modules) } : {}),
    theme,
    ...(selectedProvider ? { payment_provider } : {}),
    storage_configured: isStorageConfigured(),
  };
}

/**
 * #636: a gym's Payment Provider is mandatory, so creation resolves the
 * platform default when the caller names none. Returns null when the catalogue
 * has no default at all — the caller turns that into a 400 rather than letting
 * the NOT NULL column fail as a 500.
 */
async function resolveDefaultPaymentProviderId(): Promise<number | null> {
  const { rows } = await db.query<{ id: number }>(
    "SELECT id FROM payment_providers WHERE is_default = 1 AND status = 'active' AND deleted_at IS NULL LIMIT 1",
  );
  return rows[0]?.id ?? null;
}

/** Validates an explicitly supplied provider: it must exist and be active. */
async function assertAssignablePaymentProvider(id: unknown): Promise<number | null> {
  // Numeric strings are accepted (a form field submits one), but nothing else
  // is coerced: `Number(true)` is 1, which would silently re-point the gym at
  // whichever provider happens to be id 1.
  if (typeof id !== 'number' && typeof id !== 'string') return null;
  const numeric = Number(id);
  if (!Number.isInteger(numeric) || numeric <= 0) return null;
  const { rows } = await db.query<{ id: number }>(
    "SELECT id FROM payment_providers WHERE id = ? AND status = 'active' AND deleted_at IS NULL",
    [numeric],
  );
  return rows[0]?.id ?? null;
}

const PAYMENT_PROVIDER_REQUIRED_ERROR =
  'payment_provider_id must reference an active payment provider';

// ─── User-facing: list gyms for the authenticated user ───────────────────────

gymsRouter.get('/', async (req, res) => {
  // /gyms is guarded by the custom requireAuth() (sets req.auth), not Clerk's
  // express middleware — so read req.auth, consistent with every other route.
  // getAuth() here throws (no clerkMiddleware registered) → 500, which broke
  // the admin-app self-heal for freshly-invited non-superadmin users.
  const userId = req.auth?.userId;
  const { rows } = await db.query(
    `SELECT g.* ${THEME_SELECT}, gm.role, ${ROLES_OF_MEMBERSHIP_SQL} AS staff_profiles
     FROM gyms g
     ${THEME_JOIN}
     JOIN gym_memberships gm ON gm.gym_id = g.id
     WHERE gm.user_id = ? AND g.deleted_at IS NULL
     ORDER BY g.created_at ASC`,
    [userId],
  );
  // #4060: `roles` is every role the user holds in that gym (the primary `role`
  // plus one per further staff profile); the Admin's permission checks take it.
  // #4108: this list is the Admin app's, so it holds only the gyms the user
  // works in. A row whose every role is `member` is a Members App login (being
  // a Member is `members.clerk_user_id`, read by `/me/gyms`), and listing it
  // put a member in the Admin shell with every read answering 403. A person who
  // is both Member and Staff keeps the gym through the staff role.
  const gyms = rows.map((r: any) => {
    const { staff_profiles, ...gym } = r;
    return { ...gym, roles: membershipRoles(gym.role, staff_profiles) };
  }).filter((g: any) => g.roles.some((role: string) => role !== 'member'));
  res.json(gyms.map((g: any) => attachTheme(g)));
});

// ─── Gym membership management (admin only within a gym) ─────────────────────

gymsRouter.get('/:gymId/memberships', tenantContext, requireRole('admin'), async (req, res) => {
  const { rows } = await db.query(
    'SELECT * FROM gym_memberships WHERE gym_id = ? ORDER BY created_at ASC',
    [req.params.gymId],
  );
  res.json(rows);
});

gymsRouter.post('/:gymId/memberships', tenantContext, requireRole('admin'), async (req, res) => {
  const { user_id, role } = req.body;
  if (!user_id || !role) return res.status(400).json({ error: 'user_id and role are required' });
  if (!ASSIGNABLE_ROLES.includes(role as AppRole)) {
    return res.status(400).json({ error: `role must be one of: ${ASSIGNABLE_ROLES.join(', ')}` });
  }
  try {
    const row = await insertAndFetch(
      'INSERT INTO gym_memberships (user_id, gym_id, role) VALUES (?, ?, ?)',
      [user_id, req.params.gymId, role],
      'SELECT * FROM gym_memberships WHERE id = ?',
      (id) => [id],
    );
    res.status(201).json(row);
  } catch (err: any) {
    if (err.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'User already a member of this gym' });
    throw err;
  }
});

gymsRouter.delete('/:gymId/memberships/:userId', tenantContext, requireRole('admin'), async (req, res) => {
  const { rowCount } = await db.query(
    'DELETE FROM gym_memberships WHERE gym_id = ? AND user_id = ?',
    [req.params.gymId, req.params.userId],
  );
  if ((rowCount ?? 0) === 0) return res.status(404).json({ error: 'Membership not found' });
  res.status(204).send();
});

// ─── Platform (superadmin only) ───────────────────────────────────────────────

platformRouter.get('/gyms', requireSuperadmin, async (req, res) => {
  const { status } = req.query as { status?: string };
  const conditions: string[] = ['g.deleted_at IS NULL'];
  const params: unknown[] = [];
  if (status && isGymWritableStatus(status)) {
    conditions.push('g.status = ?');
    params.push(status);
  }
  const { rows } = await db.query(
    `SELECT g.* ${PLATFORM_GYM_SELECT} FROM gyms g ${PLATFORM_GYM_JOIN}
     WHERE ${conditions.join(' AND ')}
     ORDER BY g.created_at ASC`,
    params,
  );
  res.json(rows.map(attachTheme));
});

// #3931: the countries and identifier types the Add gym form offers, before the
// gym (and so a tenant to ask `/system/tax-compliance/profile/options`) exists.
platformRouter.get('/gyms/tax-profile-options', requireSuperadmin, (_req, res) => {
  res.json(taxProfileOptions());
});

platformRouter.get('/gyms/:id', requireSuperadmin, async (req, res) => {
  const { rows } = await db.query(
    `SELECT g.* ${PLATFORM_GYM_SELECT} FROM gyms g ${PLATFORM_GYM_JOIN} WHERE g.id = ?`,
    [req.params.id],
  );
  if (rows.length === 0) return res.status(404).json({ error: 'Gym not found' });
  res.json(attachTheme(rows[0]));
});

export type GymWriteResult =
  | { ok: true; id: string; row: any }
  | { ok: false; status: number; body: Record<string, unknown> };

type GymWriteRequest = Request & { superadminName?: string | null };

const refuseGym = (status: number, body: Record<string, unknown>): GymWriteResult => ({ ok: false, status, body });

/** Reads one gym as the superadmin routes answer it (theme and provider joined). */
/** #4629: one app belongs to at most one gym (`gyms_mobile_app_id_unique`). */
const MOBILE_APP_ID_TAKEN = { error: 'This app id already belongs to another gym', code: 'mobile_app_id_taken' };

function isMobileAppIdConflict(err: any): boolean {
  return err?.code === 'ER_DUP_ENTRY' && String(err?.message ?? err?.sqlMessage ?? '').includes('gyms_mobile_app_id_unique');
}

export async function loadPlatformGym(id: string): Promise<any | null> {
  const { rows } = await db.query(
    `SELECT g.* ${PLATFORM_GYM_SELECT} FROM gyms g ${PLATFORM_GYM_JOIN} WHERE g.id = ?`,
    [id],
  );
  return rows[0] ? attachTheme(rows[0]) : null;
}

/**
 * Creates a gym with everything a new gym is seeded with. The one creator of a
 * gym from a request: `POST /platform/gyms` and #2952's import both call it.
 * `opts.slug` is an archive's slug, kept as it is (#2951: a slug is never
 * regenerated); otherwise an explicit `slug` input is normalised by the shared
 * rule and none is allocated from the name.
 */
export async function createGym(
  req: GymWriteRequest,
  input: Record<string, any>,
  opts: { slug?: string; requireRegistration?: boolean } = {},
): Promise<GymWriteResult> {
  const { name, slug: rawSlug, plan, theme_id, description, payment_provider_id } = input ?? {};
  if (!name) return refuseGym(400, { error: 'name is required' });

  // #3931: Cordel's Add gym form collects the Contact Person and the Tax
  // Profile with the gym, and both are required there (`requireRegistration`).
  // The transfer import carries neither, so for it they stay optional.
  const contact = parseGymContactInput(input, EMPTY_GYM_CONTACT, { requireComplete: !!opts.requireRegistration });
  if (!contact.ok) return refuseGym(400, { error: contact.error });
  // #4192: a new gym from Cordel must name its Terms & Conditions URL; the
  // transfer import carries none, so for it the URL stays optional.
  const terms = parseTermsConditionsUrlInput(input?.terms_conditions_url, { required: !!opts.requireRegistration });
  if (!terms.ok) return refuseGym(400, { error: terms.error });
  // #4629: a gym's own native app, optional on creation.
  const appId = parseMobileAppIdInput(input?.mobile_app_id);
  if (!appId.ok) return refuseGym(400, { error: appId.error, code: appId.code });
  const appScheme = parseMobileAppSchemeInput(input?.mobile_app_scheme);
  if (!appScheme.ok) return refuseGym(400, { error: appScheme.error, code: appScheme.code });
  let fiscal: Partial<TaxProfile> = {};
  if (opts.requireRegistration || mentionsTaxProfile(input ?? {})) {
    const parsed = parseTaxProfileInput(input, EMPTY_TAX_PROFILE);
    if (!parsed.ok) return refuseGym(400, { error: parsed.error });
    fiscal = parsed.changes;
  }
  const extra = [
    ...GYM_CONTACT_FIELDS.filter((k) => contact.changes[k] != null).map((k) => [k, contact.changes[k]] as const),
    ...TAX_PROFILE_FIELDS.filter((k) => fiscal[k] != null).map((k) => [k, fiscal[k]] as const),
    ...(terms.value !== undefined ? [['terms_conditions_url', terms.value] as const] : []),
    ...(appId.value != null ? [['mobile_app_id', appId.value] as const] : []),
    ...(appScheme.value != null ? [['mobile_app_scheme', appScheme.value] as const] : []),
  ];

  // #636: pre-populated with the default provider when the caller sends none,
  // so the Cordel "Add gym" form does not have to.
  const providerId = payment_provider_id === undefined || payment_provider_id === null
    ? await resolveDefaultPaymentProviderId()
    : await assertAssignablePaymentProvider(payment_provider_id);
  if (providerId === null) {
    return refuseGym(400, {
      error: payment_provider_id === undefined || payment_provider_id === null
        ? 'No default payment provider is configured. Create one under Cordel → Payment Providers first.'
        : PAYMENT_PROVIDER_REQUIRED_ERROR,
    });
  }

  if (theme_id) {
    const { rows: themeRows } = await db.query(
      "SELECT id FROM themes WHERE id = ? AND status = 'active' AND deleted_at IS NULL",
      [theme_id],
    );
    if (themeRows.length === 0) return refuseGym(400, { error: 'theme_id must reference an active theme' });
  }

  // #2951: generated once from the name by the shared rule and never changed
  // afterwards (PUT does not read it). An explicit slug is still accepted on
  // create, normalised by the same rule, and a taken one is a 409.
  const slug = opts.slug ?? (typeof rawSlug === 'string' && rawSlug.trim()
    ? generateSlug(rawSlug, 'gym')
    : await allocateGlobalSlug('gyms', name));
  const id = randomUUID();
  const actorName = resolvePlatformActor(req.superadminName ?? null);

  try {
    await db.query(
      `INSERT INTO gyms (id, name, slug, plan, theme_id, payment_provider_id, description, status, created_by${extra.map(([k]) => `, ${k}`).join('')})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?${extra.map(() => ', ?').join('')})`,
      [id, name, slug, plan ?? 'free', theme_id ?? null, providerId, description?.trim() || null, 'active', actorName, ...extra.map(([, v]) => v)],
    );
  } catch (err: any) {
    if (isMobileAppIdConflict(err)) return refuseGym(409, MOBILE_APP_ID_TAKEN);
    if (err.code === 'ER_DUP_ENTRY') return refuseGym(409, { error: 'Slug already taken' });
    throw err;
  }
  // #4086: a gym is created with no Center — an Admin creates one when it is
  // needed (#59's auto-created Center and migration 046's backfill are history).
  // #4087: a gym is created with no Products — an Admin imports the Base
  // Products it wants (#1851) or creates its own. The tax rate stays: it is
  // the gym's default rate, which an imported Product is priced against.
  await db.query(
    `INSERT IGNORE INTO tax_rates (gym_id, name, rate_percent, is_system, is_default, status, created_at, created_by)
     VALUES (?, 'Standard VAT', 21.00, 1, 1, 'active', UTC_TIMESTAMP(), ?)`,
    [id, actorName],
  );
  await db.query(
    `INSERT IGNORE INTO gym_professional_services (gym_id, professional_service_id, status, created_at, created_by)
     SELECT ?, id, 'active', UTC_TIMESTAMP(), ? FROM professional_services WHERE is_system = 1`,
    [id, actorName],
  );
  // #4088: a new gym has no Personal Goals; they come only from the explicit
  // Import System Personal Goals action or are created by an Admin.
  const fiscalFields = TAX_PROFILE_FIELDS.filter((k) => fiscal[k] != null);
  if (fiscalFields.length > 0) {
    await db.transaction((tx) => recordComplianceEvent(tx, {
      gymId: id,
      eventType: 'tax_profile_updated',
      description: `Tax profile set at gym creation: ${fiscalFields.join(', ')}`,
      actor: actorName,
      metadata: { fields: fiscalFields },
    }));
  }
  const row = await loadPlatformGym(id);
  recordAudit(req, { action: 'create', entityType: 'gym', entityId: id, next: row });
  return { ok: true, id, row };
}

platformRouter.post('/gyms', requireSuperadmin, async (req, res) => {
  const result = await createGym(req, req.body ?? {}, { requireRegistration: true });
  if (!result.ok) return res.status(result.status).json(result.body);
  res.status(201).json(result.row);
});

/**
 * Writes a gym's own fields (name, description, status) and the two references
 * the editor sets (theme, payment provider). The slug is never written. The one
 * updater of a gym from a request: `PUT /platform/gyms/:id` and #2952's import.
 */
export async function updateGym(
  req: GymWriteRequest,
  gymId: string,
  input: Record<string, any>,
): Promise<GymWriteResult> {
  const body = input ?? {};
  const { name, theme_id, description, status, payment_provider_id, maintenance_until } = body;
  const hasContact = mentionsGymContact(body);
  const hasFiscal = mentionsTaxProfile(body);
  if (
    name === undefined && theme_id === undefined && description === undefined
    && status === undefined && payment_provider_id === undefined && maintenance_until === undefined
    && !hasContact && !hasFiscal && body.terms_conditions_url === undefined
    && body.modules === undefined
    && body.mobile_app_id === undefined && body.mobile_app_scheme === undefined
  ) {
    return refuseGym(400, { error: 'At least one field must be provided' });
  }
  // #636: mandatory and never nullable — an explicit null is a 400, not a clear.
  let providerId: number | undefined;
  if (payment_provider_id !== undefined) {
    const resolved = payment_provider_id === null ? null : await assertAssignablePaymentProvider(payment_provider_id);
    if (resolved === null) return refuseGym(400, { error: PAYMENT_PROVIDER_REQUIRED_ERROR });
    providerId = resolved;
  }
  if (theme_id !== undefined && theme_id !== null) {
    const { rows: themeRows } = await db.query(
      "SELECT id FROM themes WHERE id = ? AND status = 'active' AND deleted_at IS NULL",
      [theme_id],
    );
    if (themeRows.length === 0) return refuseGym(400, { error: 'theme_id must reference an active theme' });
  }

  const { rows: existing } = await db.query(
    'SELECT * FROM gyms WHERE id = ? AND deleted_at IS NULL',
    [gymId],
  );
  if (existing.length === 0) return refuseGym(404, { error: 'Gym not found' });

  // #3614: the status and the expected end of a Maintenance are judged together.
  const statusChange = parseGymStatusChange({ status, maintenance_until }, existing[0]);
  if (!statusChange.ok) return refuseGym(400, { error: statusChange.error });

  // #3931: Cordel's one Edit form also carries the Contact Person and the Tax
  // Profile. A body naming its contact must leave it complete, and one naming
  // any fiscal field is judged by the Tax Profile's own rule (complete, a tax
  // number valid for its country) — the same rule Settings → Tax & Compliance asks.
  const storedContact = Object.fromEntries(GYM_CONTACT_FIELDS.map((k) => [k, existing[0][k] ?? null])) as unknown as GymContact;
  const contact = parseGymContactInput(body, storedContact, { requireComplete: hasContact });
  if (!contact.ok) return refuseGym(400, { error: contact.error });
  const contactChanged = (Object.keys(contact.changes) as (keyof GymContact)[])
    .filter((k) => (contact.changes[k] ?? null) !== (storedContact[k] ?? null));
  // #4192: absent keeps the stored URL; a blank or malformed one is a 400.
  const terms = parseTermsConditionsUrlInput(body.terms_conditions_url, { required: false });
  if (!terms.ok) return refuseGym(400, { error: terms.error });
  const termsChanged = terms.value !== undefined && terms.value !== (existing[0].terms_conditions_url ?? null);
  // #4629: absent keeps, null or blank clears, a malformed value is a 400.
  const appId = parseMobileAppIdInput(body.mobile_app_id);
  if (!appId.ok) return refuseGym(400, { error: appId.error, code: appId.code });
  const appScheme = parseMobileAppSchemeInput(body.mobile_app_scheme);
  if (!appScheme.ok) return refuseGym(400, { error: appScheme.error, code: appScheme.code });
  const appIdChanged = appId.value !== undefined && appId.value !== (existing[0].mobile_app_id ?? null);
  const appSchemeChanged = appScheme.value !== undefined && appScheme.value !== (existing[0].mobile_app_scheme ?? null);
  // #4580: `modules` names the toggles it changes; an unnamed module keeps its state.
  let modulesColumn: string | null | undefined;
  if (body.modules !== undefined) {
    const parsed = applyGymModulesInput(existing[0].disabled_modules, body.modules);
    if (!parsed.ok) return refuseGym(400, { error: parsed.error });
    modulesColumn = disabledModulesColumn(parsed.disabled);
  }

  const themeIdValue = 'theme_id' in body ? (theme_id ?? null) : undefined;
  const actorName = resolvePlatformActor(req.superadminName ?? null);

  let fiscalOutcome: { ok: true } | { error: string };
  try {
  fiscalOutcome = await db.transaction(async (tx) => {
    let fiscalChanged: (keyof TaxProfile)[] = [];
    let fiscalChanges: Partial<TaxProfile> = {};
    if (hasFiscal) {
      const { rows: profileRows } = await tx.query<TaxProfile>(
        `SELECT ${TAX_PROFILE_FIELDS.map((f) => (f === 'tax_registration_date' ? `DATE_FORMAT(${f}, '%Y-%m-%d') AS ${f}` : f)).join(', ')}
         FROM gyms WHERE id = ? FOR UPDATE`,
        [gymId],
      );
      const before = profileRows[0];
      const parsed = parseTaxProfileInput(body, before);
      if (!parsed.ok) return { error: parsed.error } as const;
      fiscalChanges = parsed.changes;
      fiscalChanged = (Object.keys(parsed.changes) as (keyof TaxProfile)[])
        .filter((k) => (parsed.changes[k] ?? null) !== (before[k] ?? null));
    }
    const ownSets = [
      ...contactChanged.map((k) => [k, contact.changes[k] ?? null] as const),
      ...fiscalChanged.map((k) => [k, fiscalChanges[k] ?? null] as const),
      ...(termsChanged ? [['terms_conditions_url', terms.value as string] as const] : []),
      ...(modulesColumn !== undefined ? [['disabled_modules', modulesColumn] as const] : []),
      ...(appIdChanged ? [['mobile_app_id', appId.value ?? null] as const] : []),
      ...(appSchemeChanged ? [['mobile_app_scheme', appScheme.value ?? null] as const] : []),
    ];
    await tx.query(
    `UPDATE gyms SET
       name                = COALESCE(?, name),
       description         = IF(? IS NOT NULL, ?, description),
       status              = COALESCE(?, status),
       theme_id            = IF(?, ?, theme_id),
       payment_provider_id = COALESCE(?, payment_provider_id),
       maintenance_until   = IF(?, ?, maintenance_until),${ownSets.map(([k]) => `\n       ${k} = ?,`).join('')}
       modified_at         = UTC_TIMESTAMP(),
       modified_by         = ?
     WHERE id = ? AND deleted_at IS NULL`,
    [
      name ?? null,
      description !== undefined ? (description?.trim() || null) : null,
      description !== undefined ? (description?.trim() || null) : null,
      statusChange.status ?? null,
      themeIdValue !== undefined ? 1 : 0,
      themeIdValue ?? null,
      providerId ?? null,
      statusChange.maintenanceUntil !== undefined ? 1 : 0,
      statusChange.maintenanceUntil ?? null,
      ...ownSets.map(([, v]) => v),
      actorName,
      gymId,
    ],
  );
    if (fiscalChanged.length > 0) {
      await recordComplianceEvent(tx, {
        gymId,
        eventType: 'tax_profile_updated',
        description: `Tax profile updated: ${fiscalChanged.join(', ')}`,
        actor: actorName,
        metadata: { fields: fiscalChanged },
      });
    }
    return { ok: true } as const;
  });
  } catch (err: any) {
    if (isMobileAppIdConflict(err)) return refuseGym(409, MOBILE_APP_ID_TAKEN);
    throw err;
  }
  if ('error' in fiscalOutcome) return refuseGym(400, { error: fiscalOutcome.error as string });

  if (modulesColumn !== undefined) invalidateGymModulesCache(gymId);

  const row = await loadPlatformGym(gymId);
  recordAudit(req, { action: 'update', entityType: 'gym', entityId: gymId, previous: stripGymSecrets(existing[0]), next: row });
  return { ok: true, id: gymId, row };
}

platformRouter.put('/gyms/:id', requireSuperadmin, async (req, res) => {
  const result = await updateGym(req, String(req.params.id), req.body ?? {});
  if (!result.ok) return res.status(result.status).json(result.body);
  res.json(result.row);
});

/** Kept for backwards compatibility — delegates to PUT logic. */
platformRouter.patch('/gyms/:id', requireSuperadmin, async (req, res) => {
  const { name, theme_id } = req.body;
  if (name === undefined && theme_id === undefined) {
    return res.status(400).json({ error: 'At least one of name or theme_id must be provided' });
  }
  if (theme_id !== undefined && theme_id !== null) {
    const { rows: themeRows } = await db.query(
      "SELECT id FROM themes WHERE id = ? AND status = 'active' AND deleted_at IS NULL",
      [theme_id],
    );
    if (themeRows.length === 0) return res.status(400).json({ error: 'theme_id must reference an active theme' });
  }
  const { rows: existing } = await db.query('SELECT * FROM gyms WHERE id = ? AND deleted_at IS NULL', [req.params.id]);
  if (existing.length === 0) return res.status(404).json({ error: 'Gym not found' });
  const themeIdValue = 'theme_id' in req.body ? (theme_id ?? null) : undefined;
  const actorName = resolvePlatformActor(req.superadminName);
  await db.query(
    `UPDATE gyms SET
       name             = COALESCE(?, name),
       theme_id         = IF(?, ?, theme_id),
       modified_at      = UTC_TIMESTAMP(),
       modified_by      = ?
     WHERE id = ? AND deleted_at IS NULL`,
    [name ?? null, themeIdValue !== undefined ? 1 : 0, themeIdValue ?? null, actorName, req.params.id],
  );
  const { rows } = await db.query(
    `SELECT g.* ${PLATFORM_GYM_SELECT} FROM gyms g ${PLATFORM_GYM_JOIN} WHERE g.id = ?`,
    [req.params.id],
  );
  recordAudit(req, { action: 'update', entityType: 'gym', entityId: req.params.id, previous: stripGymSecrets(existing[0]), next: attachTheme(rows[0]) });
  res.json(attachTheme(rows[0]));
});

platformRouter.delete('/gyms/:id', requireSuperadmin, async (req, res) => {
  const { rows: existing } = await db.query(
    'SELECT * FROM gyms WHERE id = ? AND deleted_at IS NULL',
    [req.params.id],
  );
  if (existing.length === 0) return res.status(404).json({ error: 'Gym not found' });
  const actorName = resolvePlatformActor(req.superadminName);
  await db.query(
    `UPDATE gyms SET deleted_at = UTC_TIMESTAMP(), deleted_by = ?, status = 'deleted'
     WHERE id = ? AND deleted_at IS NULL`,
    [actorName, req.params.id],
  );
  recordAudit(req, { action: 'delete', entityType: 'gym', entityId: req.params.id, previous: stripGymSecrets(existing[0]) });
  res.status(204).send();
});

platformRouter.post('/gyms/:id/duplicate', requireSuperadmin, async (req, res) => {
  const { rows: source } = await db.query(
    'SELECT * FROM gyms WHERE id = ? AND deleted_at IS NULL',
    [req.params.id],
  );
  if (source.length === 0) return res.status(404).json({ error: 'Gym not found' });
  const src = source[0];
  const newName = `Copy of ${src.name}`;
  const newSlug = await allocateGlobalSlug('gyms', newName);
  const newId = randomUUID();
  const actorName = resolvePlatformActor(req.superadminName);
  // #636: the copy keeps the source gym's Payment Provider — the column is NOT
  // NULL, and a duplicate that silently switched providers would be a surprise.
  await db.query(
    `INSERT INTO gyms (id, name, slug, plan, theme_id, payment_provider_id, description, status, created_by, disabled_modules)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    // #4580: the copy keeps the source gym's Application Modules.
    [newId, newName, newSlug, src.plan, src.theme_id ?? null, src.payment_provider_id, src.description ?? null, 'active', actorName,
      disabledModulesColumn(normalizeDisabledModules(src.disabled_modules))],
  );
  // #4086: the copy has no Center either; none is created for it.
  // #4087: the copy gets the same tax rate and, like a new gym, no Products.
  await db.query(
    `INSERT IGNORE INTO tax_rates (gym_id, name, rate_percent, is_system, is_default, status, created_at, created_by)
     VALUES (?, 'Standard VAT', 21.00, 1, 1, 'active', UTC_TIMESTAMP(), ?)`,
    [newId, actorName],
  );
  await db.query(
    `INSERT IGNORE INTO gym_professional_services (gym_id, professional_service_id, status, created_at, created_by)
     SELECT ?, id, 'active', UTC_TIMESTAMP(), ? FROM professional_services WHERE is_system = 1`,
    [newId, actorName],
  );
  // #4088: like a new gym, the copy has no Personal Goals.
  const { rows } = await db.query(
    `SELECT g.* ${PLATFORM_GYM_SELECT} FROM gyms g ${PLATFORM_GYM_JOIN} WHERE g.id = ?`,
    [newId],
  );
  recordAudit(req, { action: 'create', entityType: 'gym', entityId: newId, next: attachTheme(rows[0]) });
  res.status(201).json(attachTheme(rows[0]));
});

// #417 stage 1: provisions the gym's folder structure inside the shared R2
// bucket. Idempotent — re-running reuses the prefix captured on first init
// rather than recomputing from the (possibly since-renamed) gym name.
platformRouter.post('/gyms/:id/storage/initialize', requireSuperadmin, async (req, res) => {
  const { rows: existing } = await db.query(
    'SELECT * FROM gyms WHERE id = ? AND deleted_at IS NULL',
    [req.params.id],
  );
  if (existing.length === 0) return res.status(404).json({ error: 'Gym not found' });
  const gym = existing[0];

  if (!isStorageConfigured()) {
    const missingConfig = getMissingStorageConfigKeys();
    return res.status(503).json({
      error: `Cloudflare storage has not been configured for this deployment (missing: ${missingConfig.join(', ')})`,
      missingConfig,
      // #542: even a 503 carries the snapshot, so an admin can see *which*
      // parts of the R2 config did arrive in the container.
      diagnostics: getStorageDiagnostics(),
    });
  }

  const folderPrefix: string = gym.storage_folder_prefix ?? buildGymFolderPrefix(gym.id, gym.name);

  try {
    await initializeGymBucket(folderPrefix);
  } catch (err: any) {
    // #542: a one-line toast was not enough to tell a wrong endpoint from a
    // wrong bucket from a bad key — return the structured detail as well, and
    // log the raw error server-side so the stack survives for support.
    const details = err instanceof StorageOperationError
      ? err.details
      : describeStorageError(err, { operation: 'initializeGymBucket' });
    const diagnostics = getStorageDiagnostics();
    logger.error({ err, details, diagnostics, gymId: req.params.id, folderPrefix }, 'Cloudflare R2 bucket initialization failed');
    return res.status(502).json({
      error: `Failed to initialize Cloudflare storage: ${details.message}`,
      details,
      diagnostics,
    });
  }

  const actorName = resolvePlatformActor(req.superadminName);
  await db.query(
    `UPDATE gyms SET
       storage_folder_prefix   = ?,
       storage_initialized_at  = UTC_TIMESTAMP(),
       modified_at             = UTC_TIMESTAMP(),
       modified_by             = ?
     WHERE id = ? AND deleted_at IS NULL`,
    [folderPrefix, actorName, req.params.id],
  );

  const { rows } = await db.query(
    `SELECT g.* ${PLATFORM_GYM_SELECT} FROM gyms g ${PLATFORM_GYM_JOIN} WHERE g.id = ?`,
    [req.params.id],
  );
  recordAudit(req, { action: 'update', entityType: 'gym', entityId: req.params.id, previous: stripGymSecrets(gym), next: attachTheme(rows[0]) });
  res.json(attachTheme(rows[0]));
});

platformRouter.post('/gyms/:gymId/admins', requireSuperadmin, async (req, res) => {
  const { user_id } = req.body;
  if (!user_id) return res.status(400).json({ error: 'user_id is required' });
  try {
    await db.query(
      `INSERT INTO gym_memberships (user_id, gym_id, role) VALUES (?, ?, 'admin') AS new
       ON DUPLICATE KEY UPDATE role = new.role`,
      [user_id, req.params.gymId],
    );
    const { rows } = await db.query(
      'SELECT * FROM gym_memberships WHERE user_id = ? AND gym_id = ?',
      [user_id, req.params.gymId],
    );
    res.status(201).json(rows[0]);
  } catch (err: any) {
    if (err.code === 'ER_NO_REFERENCED_ROW_2') return res.status(404).json({ error: 'Gym not found' });
    throw err;
  }
});
