/**
 * #4828 stage 5, #4858 — Cordel → Gyms → [Gym] → Financial Data Security, under
 * `/platform/gyms/:gymId/financial-data-key`: the key that encrypts a gym's supplier IBANs.
 *
 * Superadmin only. No answer, log line or audit row holds a key or an IBAN: the operator sees
 * which version is in use, since when, and how many accounts it protects.
 */
import { Router, type Request } from 'express';
import { resolvePlatformActor } from '../domain/auditActor';
import { recordGymPlatformAuditIn } from '../infra/audit';
import { db, type Tx } from '../infra/db';
import { canEncryptFinancialData, createGymKey, readGymKeyInfo, rotateGymKey } from '../infra/gym-encryption-keys';
import { requireSuperadmin } from '../infra/tenantContext';
import { parseBody, z } from '../infra/validate';
import { logger } from '../lib/logger';

export const platformFinancialDataKeyRouter = Router({ mergeParams: true });

const rotateBody = z.object({
  version: z.number({ message: 'version is required' }).int('version must be a whole number').positive('version must be positive'),
});

interface GymRow { id: string; name: string }

async function findGym(req: Request): Promise<GymRow | null> {
  const { rows } = await db.query<GymRow>('SELECT id, name FROM gyms WHERE id = ? AND deleted_at IS NULL', [req.params.gymId]);
  return rows[0] ?? null;
}

const present = async (gymId: string) => ({ configured: canEncryptFinancialData(), ...(await readGymKeyInfo(db, gymId)) });

platformFinancialDataKeyRouter.get('/', requireSuperadmin, async (req, res, next) => {
  try {
    const gym = await findGym(req);
    if (!gym) return res.status(404).json({ error: 'Gym not found' });
    res.json(await present(gym.id));
  } catch (err) { next(err); }
});

/** #4858: the first key of a gym that has none. A gym that has one keeps it (409). */
platformFinancialDataKeyRouter.post('/generate', requireSuperadmin, async (req, res, next) => {
  try {
    const gym = await findGym(req);
    if (!gym) return res.status(404).json({ error: 'Gym not found' });
    await db.transaction(async (tx) => {
      const next = await createGymKey(tx, gym.id, resolvePlatformActor(req.superadminName));
      await recordGymPlatformAuditIn(tx, req, gym.id, {
        action: 'key_generated', entityType: 'gym_encryption_key', entityId: gym.id, entityName: gym.name, next,
      });
    });
    res.status(201).json(await present(gym.id));
  } catch (err) { next(err); }
});

/**
 * Three audit actions: `started` is committed before anything else, `completed` with the rotation
 * itself, and `failed` after the rollback. A `started` with neither of the others is a rotation
 * the process did not survive, which changed nothing.
 */
platformFinancialDataKeyRouter.post('/rotate', requireSuperadmin, async (req, res, next) => {
  const body = parseBody(req, res, rotateBody);
  if (!body) return;
  try {
    const gym = await findGym(req);
    if (!gym) return res.status(404).json({ error: 'Gym not found' });
    const audit = (on: Pick<Tx, 'query'>, action: string, next?: object) => recordGymPlatformAuditIn(on, req, gym.id, {
      action, entityType: 'gym_encryption_key', entityId: gym.id, entityName: gym.name, previous: { version: body.version }, next,
    });
    await audit(db, 'key_rotation_started');
    try {
      await db.transaction(async (tx) => {
        const done = await rotateGymKey(tx, gym.id, body.version, resolvePlatformActor(req.superadminName));
        await audit(tx, 'key_rotation_completed', done);
      });
    } catch (err) {
      // The rotation's own error is the one to answer, also when this row cannot be written.
      await audit(db, 'key_rotation_failed').catch((auditErr) =>
        logger.error({ err: auditErr, gymId: gym.id }, 'The failed key rotation could not be audited'));
      throw err;
    }
    res.json(await present(gym.id));
  } catch (err) { next(err); }
});
