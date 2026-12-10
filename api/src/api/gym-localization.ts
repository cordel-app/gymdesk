import { Router } from 'express';
import { db, Tx } from '../infra/db';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { recordAudit } from '../infra/audit';
import { resolveRequestActor } from '../domain/auditActor';
import { parseGymLocalizationInput, GymLocalization } from '../domain/gymLocalization';
import { normalizeLocale, SUPPORTED_LOCALES, SupportedLocale } from '../infra/locale';

/** #1246: GET/PUT /system/localization — the gym's Time & Localization settings. */
export const gymLocalizationRouter = Router();

const COLUMNS = 'time_zone, first_day_of_week, currency, date_format, time_format, number_format, default_member_locale';


/**
 * #4218: the gym's Default Language, the preferred language every member
 * creation path gives a new Member when it names none. A value the deployment
 * no longer configures reads as `null` (not configured), exactly as
 * `toMemberPreferredLocale()` narrows a member's stored choice.
 */
export async function gymDefaultMemberLocale(exec: Tx, gymId: string): Promise<SupportedLocale | null> {
  const { rows } = await exec.query<{ default_member_locale: string | null }>(
    'SELECT default_member_locale FROM gyms WHERE id = ?',
    [gymId],
  );
  return normalizeLocale(rows[0]?.default_member_locale);
}

async function load(gymId: string): Promise<GymLocalization & { supported_locales: string[] }> {
  const { rows } = await db.query<GymLocalization>(`SELECT ${COLUMNS} FROM gyms WHERE id = ?`, [gymId]);
  const row = rows[0];
  // #4218: the languages the selector offers are the API's allowlist, never a list in the page.
  return { ...row, default_member_locale: normalizeLocale(row.default_member_locale), supported_locales: [...SUPPORTED_LOCALES] };
}

gymLocalizationRouter.get('/', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  try {
    res.json(await load(gymId));
  } catch (err) {
    next(err);
  }
});

gymLocalizationRouter.put('/', requireModuleWrite('SYSTEM'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  try {
    const parsed = parseGymLocalizationInput(req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const keys = Object.keys(parsed.changes) as (keyof GymLocalization)[];
    const before = await load(gymId);
    if (keys.length > 0) {
      await db.query(
        // #3951: `timezone` (the schedule engine's column) follows the configured `time_zone`, so
        // materialized occurrences and typed event times are read in one zone.
        `UPDATE gyms SET ${keys.map((k) => `${k} = ?`).join(', ')}${keys.includes('time_zone') ? ', timezone = time_zone' : ''}, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ?`,
        [...keys.map((k) => parsed.changes[k]), resolveRequestActor(tenantCtx), gymId],
      );
    }
    const after = await load(gymId);
    if (keys.length > 0) {
      recordAudit(req, { action: 'update', entityType: 'gym', entityId: gymId, previous: before, next: after });
    }
    res.json(after);
  } catch (err) {
    next(err);
  }
});
