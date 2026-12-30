/**
 * #4860 — Cordel → Gyms → [Gym] → Financial Data Security → MONEI tokens, under
 * `/platform/gyms/:gymId/payment-token-key`: the key that encrypts the MONEI token and sequence id
 * of a gym's saved cards. The supplier IBANs have a key of their own (`platform-financial-data-key.ts`).
 *
 * Superadmin only. No answer, log line or audit row holds a key or a credential: the operator sees
 * which version is in use, since when, and how many cards it protects.
 */
import { Router, type Request } from 'express';
import { resolvePlatformActor } from '../domain/auditActor';
import { recordGymPlatformAuditIn } from '../infra/audit';
import { db, type Tx } from '../infra/db';
import { canEncryptPaymentTokens, generatePaymentKey, readPaymentKeyInfo, rotatePaymentKey } from '../infra/gym-payment-token-keys';
import { requireSuperadmin } from '../infra/tenantContext';
import { parseBody, z } from '../infra/validate';
import { logger } from '../lib/logger';

export const platformPaymentTokenKeyRouter = Router({ mergeParams: true });

const rotateBody = z.object({
  version: z.number({ message: 'version is required' }).int('version must be a whole number').positive('version must be positive'),
});

interface GymRow { id: string; name: string }

async function findGym(req: Request): Promise<GymRow | null> {
  const { rows } = await db.query<GymRow>('SELECT id, name FROM gyms WHERE id = ? AND deleted_at IS NULL', [req.params.gymId]);
  return rows[0] ?? null;
}

const present = async (gymId: string) => ({ configured: canEncryptPaymentTokens(), ...(await readPaymentKeyInfo(db, gymId)) });

const audit = (on: Pick<Tx, 'query'>, req: Request, gym: GymRow, action: string, values: { previous?: object; next?: object }) =>
  recordGymPlatformAuditIn(on, req, gym.id, {
    action, entityType: 'gym_payment_token_key', entityId: gym.id, entityName: gym.name, ...values,
  });

platformPaymentTokenKeyRouter.get('/', requireSuperadmin, async (req, res, next) => {
  try {
    const gym = await findGym(req);
    if (!gym) return res.status(404).json({ error: 'Gym not found' });
    res.json(await present(gym.id));
  } catch (err) { next(err); }
});

/** The first key of a gym that has none; the cards it already has are encrypted with it. 409 when it has one. */
platformPaymentTokenKeyRouter.post('/generate', requireSuperadmin, async (req, res, next) => {
  try {
    const gym = await findGym(req);
    if (!gym) return res.status(404).json({ error: 'Gym not found' });
    await db.transaction(async (tx) => {
      const done = await generatePaymentKey(tx, gym.id, resolvePlatformActor(req.superadminName));
      await audit(tx, req, gym, 'key_generated', { next: done });
    });
    res.status(201).json(await present(gym.id));
  } catch (err) { next(err); }
});

/**
 * Three audit actions, as for the supplier IBAN key: `started` is committed before anything else,
 * `completed` with the rotation itself, and `failed` after the rollback. A `started` with neither
 * of the others is a rotation the process did not survive, which changed nothing.
 */
platformPaymentTokenKeyRouter.post('/rotate', requireSuperadmin, async (req, res, next) => {
  const body = parseBody(req, res, rotateBody);
  if (!body) return;
  try {
    const gym = await findGym(req);
    if (!gym) return res.status(404).json({ error: 'Gym not found' });
    const previous = { version: body.version };
    await audit(db, req, gym, 'key_rotation_started', { previous });
    try {
      await db.transaction(async (tx) => {
        const done = await rotatePaymentKey(tx, gym.id, body.version, resolvePlatformActor(req.superadminName));
        await audit(tx, req, gym, 'key_rotation_completed', { previous, next: done });
      });
    } catch (err) {
      // The rotation's own error is the one to answer, also when this row cannot be written.
      await audit(db, req, gym, 'key_rotation_failed', { previous }).catch((auditErr) =>
        logger.error({ err: auditErr, gymId: gym.id }, 'The failed key rotation could not be audited'));
      throw err;
    }
    res.json(await present(gym.id));
  } catch (err) { next(err); }
});
