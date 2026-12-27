/**
 * #3562: Send Mass Communication from Home — #1390's `staff_message`, addressed to
 * every Member a set of scopes resolves to (`domain/massCommunication.ts`).
 *
 *  - `POST /mass-communications/audience` answers how many Members a selection
 *    reaches, from the very resolution the send uses, so the live count and the
 *    send cannot disagree;
 *  - `POST /mass-communications` re-resolves the audience at send time, refuses
 *    (`409 audience_changed`, carrying the current count) when it no longer matches
 *    the count the administrator confirmed, and writes one alert per Member through
 *    the awaited `recordNotifications()` — one multi-row INSERT, so a failure writes
 *    nothing. The client's `send_key` is claimed first in `mass_communications`
 *    (UNIQUE per gym): a retry of a delivered send answers its result again and
 *    writes nothing, and a retry of one still in flight is `409 send_in_progress`;
 *    a claim left undelivered for 5 minutes is resolved from the alerts it wrote.
 *
 * Gated exactly as the one-Member send: the `membership.staff_communications` flag
 * and that feature's write level on MEMBERS. No Member id is ever read from a body.
 */
import { Router } from 'express';
import { db } from '../infra/db';
import { getTenantContext, requireFeatureWrite } from '../infra/tenantContext';
import { everyMember, memberScope, type MemberScope } from '../infra/memberScope';
import { requireFeatureEnabled } from '../infra/featureFlags';
import { recordNotifications } from '../infra/notifications';
import { recordAudit } from '../infra/audit';
import { resolveRequestActor } from '../domain/auditActor';
import { deriveAccessRights } from '../domain/memberAccessRights';
import { memberPaymentStatusSql } from '../domain/memberPaymentStatus';
import { resolveCenterAccess } from '../domain/planCenterAccess';
import {
  communicationPayloadFields, parseCommunicationInput, MEMBER_COMMUNICATIONS_FEATURE,
} from '../domain/staffCommunication';
import { loadCommunicationSender } from './communication-sender';
import {
  memberInScopes, parseMassCommunicationScopes, parseSendKey, scopesNeedCenterAccess,
  type MassCommunicationScopes,
} from '../domain/massCommunication';
import { loadMemberCenterAccessInputs } from './plan-center-access';

export const massCommunicationsRouter = Router();

class ScopeError extends Error {}

/** A claim with no `delivered_at` older than this is a send that crashed, not one in flight. */
const STALE_CLAIM_MINUTES = 5;

/** The unique Members the scopes reach, in id order. Throws `ScopeError` for a center not of this gym. */
export async function resolveMassAudience(
  gymId: string, scopes: MassCommunicationScopes, inScope: MemberScope = everyMember,
): Promise<number[]> {
  const { rows: centers } = await db.query<{ id: number }>(
    "SELECT id FROM centers WHERE gym_id = ? AND deleted_at IS NULL AND status = 'active'",
    [gymId],
  );
  const activeCenterIds = centers.map((c) => Number(c.id));
  const unknown = scopes.center_ids.filter((id) => !activeCenterIds.includes(id));
  if (unknown.length > 0) throw new ScopeError(`unknown center: ${unknown.join(', ')}`);

  const { rows } = await db.query<{ id: number; access_rights: string; payment_status: string | null }>(
    `SELECT m.id, m.access_rights, ${memberPaymentStatusSql('m')} AS payment_status
       FROM members m
      WHERE m.gym_id = ? AND m.deleted_at IS NULL AND m.access_rights = 'granted' AND ${inScope('m.id')}
      ORDER BY m.id`,
    [gymId],
  );
  const granted = rows.filter((r) => deriveAccessRights(r.access_rights, r.payment_status) === 'granted');
  if (!scopesNeedCenterAccess(scopes)) return granted.map((r) => Number(r.id));

  const out: number[] = [];
  for (const m of granted) {
    const { plans, defaultCenterId } = await loadMemberCenterAccessInputs(db, gymId, m.id);
    const access = plans.length === 0 ? null : resolveCenterAccess(plans, defaultCenterId);
    if (memberInScopes(scopes, access, activeCenterIds)) out.push(Number(m.id));
  }
  return out;
}

const gates = [
  requireFeatureEnabled(MEMBER_COMMUNICATIONS_FEATURE),
  requireFeatureWrite(MEMBER_COMMUNICATIONS_FEATURE, 'MEMBERS'),
];

massCommunicationsRouter.post('/audience', ...gates, async (req, res, next) => {
  try {
    const ctx = getTenantContext(req);
    const parsed = parseMassCommunicationScopes(req.body?.scopes);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const audience = await resolveMassAudience(ctx.gymId, parsed.scopes, memberScope(ctx));
    res.json({ count: audience.length });
  } catch (e) {
    if (e instanceof ScopeError) return res.status(400).json({ error: e.message });
    next(e);
  }
});

massCommunicationsRouter.post('/', ...gates, async (req, res, next) => {
  try {
    const ctx = getTenantContext(req);
    const { gymId } = ctx;
    const body = req.body ?? {};
    const parsedScopes = parseMassCommunicationScopes(body.scopes);
    if (!parsedScopes.ok) return res.status(400).json({ error: parsedScopes.error });
    const parsed = parseCommunicationInput(body);
    if (!parsed.ok) return res.status(400).json({ error: parsed.error });
    const sendKey = parseSendKey(body.send_key);
    if (!sendKey) return res.status(400).json({ error: 'send_key is required' });
    const expected = body.expected_recipients;
    if (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 0) {
      return res.status(400).json({ error: 'expected_recipients is required' });
    }

    // A send already claimed under this key is never written twice.
    const { rows: prior } = await db.query<{ id: number; recipients: number; delivered_at: Date | null; stale: number }>(
      `SELECT id, recipients, delivered_at,
              created_at < DATE_SUB(UTC_TIMESTAMP(), INTERVAL ${STALE_CLAIM_MINUTES} MINUTE) AS stale
         FROM mass_communications WHERE gym_id = ? AND send_key = ?`,
      [gymId, sendKey],
    );
    if (prior.length > 0) {
      const p = prior[0];
      if (p.delivered_at != null) return res.json({ recipients: Number(p.recipients), already_sent: true });
      if (!Number(p.stale)) return res.status(409).json({ error: 'send_in_progress', code: 'send_in_progress' });
      // A claim a crashed send left behind: its alerts carry the claim's id, so the
      // outcome is read back rather than guessed — delivered, or released and resent.
      const { rows: written } = await db.query<{ n: number }>(
        `SELECT COUNT(*) AS n FROM member_notifications
          WHERE gym_id = ? AND type = 'staff_message'
            AND JSON_EXTRACT(payload, '$.mass_communication_id') = ?`,
        [gymId, p.id],
      );
      if (Number(written[0].n) > 0) {
        await db.query('UPDATE mass_communications SET delivered_at = UTC_TIMESTAMP() WHERE id = ? AND gym_id = ?', [p.id, gymId]);
        return res.json({ recipients: Number(written[0].n), already_sent: true });
      }
      await db.query('DELETE FROM mass_communications WHERE id = ? AND gym_id = ? AND delivered_at IS NULL', [p.id, gymId]);
    }

    const audience = await resolveMassAudience(gymId, parsedScopes.scopes, memberScope(ctx));
    if (audience.length !== expected) {
      return res.status(409).json({ error: 'audience_changed', code: 'audience_changed', count: audience.length });
    }
    if (audience.length === 0) return res.status(409).json({ error: 'no_recipients', code: 'no_recipients', count: 0 });

    let claimId: number;
    try {
      const { insertId } = await db.query(
        `INSERT INTO mass_communications (gym_id, send_key, title, message, scopes, recipients, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [gymId, sendKey, parsed.title, parsed.message, JSON.stringify(parsedScopes.scopes), audience.length,
          resolveRequestActor(ctx)],
      );
      claimId = insertId;
    } catch (e: any) {
      // A concurrent request claimed the key first (a double-click).
      if (e?.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'send_in_progress', code: 'send_in_progress' });
      throw e;
    }

    // #3563 stage 2: title, message and the optional icon, as every sender writes them.
    const payload = {
      ...communicationPayloadFields(parsed), ...(await loadCommunicationSender(ctx)),
      mass_communication_id: claimId,
    };
    let recipients: number;
    try {
      recipients = await recordNotifications(gymId, audience.map((memberId) => ({
        memberId, type: 'staff_message' as const, entityType: null, entityId: null, payload,
      })));
    } catch (e) {
      // Nothing was written (one INSERT); release the key so a retry may send.
      await db.query('DELETE FROM mass_communications WHERE id = ? AND gym_id = ?', [claimId, gymId]);
      throw e;
    }
    await db.query(
      'UPDATE mass_communications SET delivered_at = UTC_TIMESTAMP() WHERE id = ? AND gym_id = ?',
      [claimId, gymId],
    );

    recordAudit(req, {
      action: 'send_communication',
      entityType: 'mass_communication',
      entityId: claimId,
      next: { title: parsed.title, icon: parsed.icon, scopes: parsedScopes.scopes, recipients },
    });
    res.json({ recipients, already_sent: false });
  } catch (e) {
    if (e instanceof ScopeError) return res.status(400).json({ error: e.message });
    next(e);
  }
});
