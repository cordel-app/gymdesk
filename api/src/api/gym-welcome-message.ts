import { Router } from 'express';
import { db } from '../infra/db';
import { getTenantContext, requireFeatureWrite, requireModuleWrite } from '../infra/tenantContext';
import { STAFF_MEMBER_ACCESS, type StaffMemberAccess } from '../infra/memberScope';
import { requireFeatureEnabled } from '../infra/featureFlags';
import { recordAudit } from '../infra/audit';
import { getRequestLocale } from '../infra/locale';
import { resolveRequestActor } from '../domain/auditActor';
import { MEMBER_COMMUNICATIONS_FEATURE } from '../domain/staffCommunication';
import {
  normalizeWelcomeMessageTranslations, parseGymWelcomeMessageInput, replaceWelcomeMessageTranslations,
  storedWelcomeIcon, welcomeMessageDisplaySql, welcomeMessageTranslationsSql,
} from '../domain/gymWelcomeMessage';
import { applyMembersAppFeaturesInput, normalizeMembersAppFeatures } from '../domain/membersAppFeatures';
import { parseTermsConditionsUrlInput, storedTermsConditionsUrl } from '../domain/gymTermsConditionsUrl';

/**
 * #3801: Settings → Gym Settings → Default Welcome Message.
 *
 * `gymSettingsRouter` (mounted at `/system/gym-settings`, SYSTEM module) reads
 * and writes the gym's default: the icon, the base-locale title and body and
 * their translations. `welcomeMessageRouter` (mounted at `/welcome-message`,
 * MEMBERS module) is the read Home's Welcome Member modal pre-fills from: the
 * same row resolved in the request locale, behind the very gates the send route
 * (`POST /members/:id/communications`) takes, so whoever may send a welcome may
 * read its default and nobody else needs to.
 *
 * #4053: the same page holds the gym's Members App feature toggles
 * (`gyms.members_app_features`, `domain/membersAppFeatures.ts`), read with the
 * rest by `GET /` and written by `PUT /members-app-features`.
 *
 * #4192: and the gym's Terms & Conditions URL (`gyms.terms_conditions_url`,
 * `domain/gymTermsConditionsUrl.ts`), written by `PUT /terms-conditions-url` —
 * which is how a gym created before #4192 gets one on file.
 */
export const gymSettingsRouter = Router();
export const welcomeMessageRouter = Router();

async function loadSettings(gymId: string) {
  const { rows } = await db.query<any>(
    `SELECT g.welcome_message_icon, g.welcome_message_title, g.welcome_message_body,
            g.members_app_features, g.terms_conditions_url, g.staff_member_access,
            ${welcomeMessageTranslationsSql('g')}
       FROM gyms g WHERE g.id = ?`,
    [gymId],
  );
  const r = rows[0];
  return {
    welcome_message: {
      icon: storedWelcomeIcon(r?.welcome_message_icon),
      title: r?.welcome_message_title ?? null,
      body: r?.welcome_message_body ?? null,
      translations: normalizeWelcomeMessageTranslations(r?.welcome_message_translations),
    },
    // #4053: only the toggles that differ from their default; an absent key is the default.
    members_app_features: normalizeMembersAppFeatures(r?.members_app_features),
    terms_conditions_url: storedTermsConditionsUrl(r?.terms_conditions_url),
    // #4787: which Members a Personal Trainer or Nutritionist sees.
    staff_member_access: (r?.staff_member_access ?? 'all') as StaffMemberAccess,
  };
}

gymSettingsRouter.get('/', async (req, res, next) => {
  try {
    res.json(await loadSettings(getTenantContext(req).gymId));
  } catch (err) {
    next(err);
  }
});

gymSettingsRouter.put('/welcome-message', requireModuleWrite('SYSTEM'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const parsed = parseGymWelcomeMessageInput(req.body);
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  const input = parsed.value;
  try {
    const before = await loadSettings(gymId);
    await db.transaction(async (tx) => {
      await tx.query(
        `UPDATE gyms SET
           welcome_message_icon  = IF(?, ?, welcome_message_icon),
           welcome_message_title = IF(?, ?, welcome_message_title),
           welcome_message_body  = IF(?, ?, welcome_message_body),
           modified_at = UTC_TIMESTAMP(),
           modified_by = ?
         WHERE id = ?`,
        [
          'icon' in input ? 1 : 0, input.icon ?? null,
          'title' in input ? 1 : 0, input.title ?? null,
          'body' in input ? 1 : 0, input.body ?? null,
          resolveRequestActor(tenantCtx),
          gymId,
        ],
      );
      if (input.translations) await replaceWelcomeMessageTranslations(tx, gymId, input.translations);
    });
    const after = await loadSettings(gymId);
    recordAudit(req, {
      action: 'update', entityType: 'gym', entityId: gymId,
      previous: before.welcome_message, next: after.welcome_message,
    });
    res.json(after);
  } catch (err) {
    next(err);
  }
});

// #4053: the gym's Members App feature toggles. A key the body does not mention
// keeps what is stored; `null` (or the default) returns it to its default.
gymSettingsRouter.put('/members-app-features', requireModuleWrite('SYSTEM'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  try {
    const before = await loadSettings(gymId);
    const parsed = applyMembersAppFeaturesInput(before.members_app_features, req.body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    await db.query(
      `UPDATE gyms SET members_app_features = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE id = ?`,
      [Object.keys(parsed.value).length > 0 ? JSON.stringify(parsed.value) : null, resolveRequestActor(tenantCtx), gymId],
    );
    const after = await loadSettings(gymId);
    recordAudit(req, {
      action: 'update', entityType: 'gym', entityId: gymId,
      previous: { members_app_features: before.members_app_features },
      next: { members_app_features: after.members_app_features },
    });
    res.json(after);
  } catch (err) {
    next(err);
  }
});

// #4192: the gym's Terms & Conditions URL. Required in the body: a blank,
// malformed or non-HTTP(S) value is a 400, and once on file it is replaced,
// never cleared.
gymSettingsRouter.put('/terms-conditions-url', requireModuleWrite('SYSTEM'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const parsed = parseTermsConditionsUrlInput(req.body?.terms_conditions_url, { required: true });
  if (!parsed.ok) return res.status(400).json({ error: parsed.error });
  try {
    const before = await loadSettings(gymId);
    await db.query(
      `UPDATE gyms SET terms_conditions_url = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
        WHERE id = ?`,
      [parsed.value, resolveRequestActor(tenantCtx), gymId],
    );
    const after = await loadSettings(gymId);
    recordAudit(req, {
      action: 'update', entityType: 'gym', entityId: gymId,
      previous: { terms_conditions_url: before.terms_conditions_url },
      next: { terms_conditions_url: after.terms_conditions_url },
    });
    res.json(after);
  } catch (err) {
    next(err);
  }
});

// #4787: `{ staff_member_access: 'all' | 'assigned' }`.
gymSettingsRouter.put('/staff-member-access', requireModuleWrite('SYSTEM'), async (req, res, next) => {
  const tenantCtx = getTenantContext(req);
  const { gymId } = tenantCtx;
  const value = req.body?.staff_member_access;
  if (!STAFF_MEMBER_ACCESS.includes(value)) {
    return res.status(400).json({ error: `staff_member_access must be one of: ${STAFF_MEMBER_ACCESS.join(', ')}` });
  }
  try {
    const before = await loadSettings(gymId);
    await db.query(
      'UPDATE gyms SET staff_member_access = ?, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ?',
      [value, resolveRequestActor(tenantCtx), gymId],
    );
    const after = await loadSettings(gymId);
    recordAudit(req, {
      action: 'update', entityType: 'gym', entityId: gymId,
      previous: { staff_member_access: before.staff_member_access },
      next: { staff_member_access: after.staff_member_access },
    });
    res.json(after);
  } catch (err) {
    next(err);
  }
});

welcomeMessageRouter.get(
  '/',
  requireFeatureEnabled(MEMBER_COMMUNICATIONS_FEATURE),
  requireFeatureWrite(MEMBER_COMMUNICATIONS_FEATURE, 'MEMBERS'),
  async (req, res, next) => {
    try {
      const { gymId } = getTenantContext(req);
      const { rows } = await db.query<any>(
        `SELECT g.welcome_message_icon, ${welcomeMessageDisplaySql('g', getRequestLocale(req))}
           FROM gyms g WHERE g.id = ?`,
        [gymId],
      );
      const r = rows[0];
      res.json({
        icon: storedWelcomeIcon(r?.welcome_message_icon),
        title: r?.display_title ?? null,
        body: r?.display_body ?? null,
      });
    } catch (err) {
      next(err);
    }
  },
);
