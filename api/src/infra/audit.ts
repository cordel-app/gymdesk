import { Request } from 'express';
import { db, type Tx } from './db';
import { resolveEntityName, enrichPayload } from './audit-registry';
import { auditValuesToStore } from './personal-data';

/**
 * P6.1: fire-and-forget audit writer. Never fails the calling request —
 * a rejected INSERT logs to console.error and the business write goes on.
 *
 * Actor name is pulled from req.tenantCtx.actorName (resolved once per
 * request in tenantContext middleware from the Clerk user object).
 * Entity name is resolved from the registry unless the caller passes one.
 * FK references inside previous/next payloads are enriched to { id, name }.
 */
export interface AuditPayload {
  action: string;
  entityType: string;
  entityId?: unknown;
  /** Pre-resolved entity display name. If omitted, resolved from the registry. */
  entityName?: string | null;
  previous?: unknown;
  next?: unknown;
}

function firstIp(req: Request): string | null {
  const fwd = (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim();
  return fwd || req.ip || null;
}

export function sourceForRole(role: string | undefined): string {
  if (role === 'admin') return 'admin';
  if (role === 'member') return 'customer';
  return 'employee';
}

export function recordAudit(req: Request, payload: AuditPayload): void {
  writeAudit(db, req, payload).catch((err) => {
    console.error('audit_logs insert failed', err.message ?? err);
  });
}

/**
 * The same row, written inside the caller's transaction (#4828 stage 4): for an action that must
 * not happen without its record. A failed insert rolls the action back.
 */
export function recordAuditIn(tx: Tx, req: Request, payload: AuditPayload): Promise<void> {
  return writeAudit(tx, req, payload);
}

async function writeAudit(on: Pick<Tx, 'query'>, req: Request, payload: AuditPayload): Promise<void> {
  const ctx = req.tenantCtx;
  if (!ctx) return;

  const actor = ctx.userId ?? null;
  const actorName = ctx.impersonatedUserId
    ? `${ctx.actorName ?? ctx.userId} (impersonating ${ctx.impersonatedActorName ?? ctx.impersonatedUserId})`
    : (ctx.actorName ?? null);
  const source = sourceForRole(ctx.role);
  const ip = firstIp(req);
  const ua = (req.headers['user-agent'] as string | undefined)?.slice(0, 500) ?? null;
  const entityIdStr = payload.entityId != null ? String(payload.entityId) : null;

  const [entityName, prevEnriched, nextEnriched] = await Promise.all([
    payload.entityName !== undefined
      ? Promise.resolve(payload.entityName)
      : resolveEntityName(payload.entityType, entityIdStr, ctx.gymId),
    payload.previous != null && typeof payload.previous === 'object'
      ? enrichPayload(payload.previous as Record<string, unknown>)
      : Promise.resolve(payload.previous),
    payload.next != null && typeof payload.next === 'object'
      ? enrichPayload(payload.next as Record<string, unknown>)
      : Promise.resolve(payload.next),
  ]);

  // #4784: a document number is stored masked and a person's notes as sealed as in their record.
  const stored = (values: unknown) =>
    (values != null ? JSON.stringify(auditValuesToStore(payload.entityType, entityIdStr, ctx.gymId, values)) : null);
  const prev = stored(prevEnriched);
  const next = stored(nextEnriched);

  await on.query(
    `INSERT INTO audit_logs
     (gym_id, actor_user_id, actor_name, action, entity_type, entity_id, entity_name,
      previous_values, new_values, source, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      ctx.gymId, actor, actorName, payload.action,
      payload.entityType, entityIdStr, entityName ?? null,
      prev, next, source, ip, ua,
    ],
  );
}

/**
 * #709: audit row for a platform-level action that belongs to no gym
 * (gym_id NULL), e.g. a superadmin deleting a Clerk account or a Clerk webhook.
 * Same fire-and-forget contract as recordAudit. Pass `req: null` for a
 * system actor (webhooks): actor fields come from `actor` instead.
 */
export function recordPlatformAudit(req: Request | null, payload: PlatformAuditPayload): void {
  writePlatformAudit(db, req, null, payload)
    .catch((err: any) => console.error('platform audit_logs insert failed', err.message ?? err));
}

/**
 * #4828 stage 5: a superadmin's action on one gym, from a platform route (which has no tenant
 * context). The row belongs to that gym. It is awaited, and a failed insert reaches the caller:
 * inside a transaction it rolls the action back. With no request, `payload.actor` says who acted.
 */
export function recordGymPlatformAuditIn(
  on: Pick<Tx, 'query'>, req: Request | null, gymId: string, payload: PlatformAuditPayload,
): Promise<void> {
  return writePlatformAudit(on, req, gymId, payload);
}

type PlatformAuditPayload = AuditPayload & { actor?: { userId: string | null; name: string | null }; source?: string };

async function writePlatformAudit(
  on: Pick<Tx, 'query'>, req: Request | null, gymId: string | null, payload: PlatformAuditPayload,
): Promise<void> {
  const actorUserId = payload.actor?.userId ?? (req as any)?.auth?.userId ?? null;
  const actorName = payload.actor?.name ?? (req as any)?.superadminName ?? null;
  const ip = req ? firstIp(req) : null;
  const ua = req ? (req.headers['user-agent'] as string | undefined)?.slice(0, 500) ?? null : null;
  await on.query(
    `INSERT INTO audit_logs
     (gym_id, actor_user_id, actor_name, action, entity_type, entity_id, entity_name,
      previous_values, new_values, source, ip, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      gymId, actorUserId, actorName, payload.action, payload.entityType,
      payload.entityId != null ? String(payload.entityId) : null, payload.entityName ?? null,
      payload.previous != null ? JSON.stringify(payload.previous) : null,
      payload.next != null ? JSON.stringify(payload.next) : null,
      payload.source ?? 'admin', ip, ua,
    ],
  );
}
