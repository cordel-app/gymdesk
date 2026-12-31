import { Router } from 'express';
import { db, type Tx } from '../infra/db';
import { getTenantContext, requireModuleWrite } from '../infra/tenantContext';
import { recordAuditIn } from '../infra/audit';
import { getRequestLocale } from '../infra/locale';
import { resolveRequestActor } from '../domain/auditActor';
import {
  catalogueCodeForOption,
  defaultPaymentMethodChanged,
  offeredDefaultPaymentMethods,
  parseDefaultPaymentMethodInput,
  resolveDefaultPaymentMethod,
} from '../domain/memberDefaultPaymentMethod';
import { hasPayerCredentials } from './billing-event-pay-now';
import { resolvePayerFor } from './payer-resolution';
import { DEFAULT_METHOD_CHANGE_CONTEXT, propagateDefaultPaymentMethod } from './member-default-method-propagation';

/**
 * #3497 — a Member's Default Payment Method. Mounted at
 * /members/:memberId/default-payment-method (mergeParams: true), beside the
 * member's centers. The one writer of `members.default_payment_method`. A change
 * also moves the unresolved Billing Events the member pays, dated today or later,
 * to the new method, in the same transaction (#4897,
 * `member-default-method-propagation.ts`). It writes no payment request and no
 * stored card, and starts, retries or captures no payment.
 */
export const memberDefaultPaymentMethodRouter = Router({ mergeParams: true });

export interface CatalogueEntry { code: string; status: string; name: string; description: string | null; image_url: string | null; image_thumbnail_url: string | null }

/** The payment-method catalogue in the request's locale (English, then the code, as the fallback). Shared with `GET /me/default-payment-method` (#3503). */
export async function loadCatalogue(locale: string): Promise<Map<string, CatalogueEntry>> {
  const { rows } = await db.query<CatalogueEntry>(
    `SELECT m.code, m.status, m.image_url, m.image_thumbnail_url,
            COALESCE((SELECT t.name FROM base_payment_method_translations t WHERE t.base_payment_method_id = m.id AND t.locale = ?),
                     (SELECT t.name FROM base_payment_method_translations t WHERE t.base_payment_method_id = m.id AND t.locale = 'en'),
                     m.code) AS name,
            COALESCE((SELECT t.description FROM base_payment_method_translations t WHERE t.base_payment_method_id = m.id AND t.locale = ?),
                     (SELECT t.description FROM base_payment_method_translations t WHERE t.base_payment_method_id = m.id AND t.locale = 'en')) AS description
       FROM base_payment_methods m
      WHERE m.deleted_at IS NULL`, [locale, locale]);
  return new Map(rows.map((r) => [String(r.code), r]));
}

async function loadStored(exec: Pick<Tx, 'query'>, gymId: string, memberId: string, lock = false): Promise<{ found: boolean; id: number; stored: string | null }> {
  const { rows } = await exec.query<{ id: number; default_payment_method: string | null }>(
    `SELECT id, default_payment_method FROM members WHERE id = ? AND gym_id = ? AND deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`,
    [memberId, gymId]);
  if (rows.length === 0) return { found: false, id: 0, stored: null };
  return { found: true, id: Number(rows[0].id), stored: rows[0].default_payment_method ?? null };
}

function view(stored: string | null, catalogue: Map<string, CatalogueEntry>) {
  const active = [...catalogue.values()].filter((c) => c.status === 'active').map((c) => c.code);
  const offered = offeredDefaultPaymentMethods(active, stored);
  return {
    default_payment_method: resolveDefaultPaymentMethod(stored),
    is_explicit: stored != null,
    options: offered.map((code) => {
      const entry = catalogue.get(catalogueCodeForOption(code));
      return {
        code,
        name: code === 'automated' ? null : (entry?.name ?? code),
        catalogue_code: catalogueCodeForOption(code),
        description: code === 'automated' ? null : (entry?.description ?? null),
        image_url: entry?.image_url ?? null,
        image_thumbnail_url: entry?.image_thumbnail_url ?? null,
      };
    }),
  };
}

memberDefaultPaymentMethodRouter.get('/', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const { memberId } = req.params as { memberId: string };
  try {
    const { found, id, stored } = await loadStored(db, gymId, memberId);
    if (!found) return res.status(404).json({ error: 'Member not found' });
    res.json({
      ...view(stored, await loadCatalogue(getRequestLocale(req))),
      // #4897, for the confirmation: whether somebody else pays this member's Billing Events (then a
      // change moves none), and whether Automated, saveable without a card, could charge one.
      pays_own_events: (await resolvePayerFor(db, gymId, id)).payerMemberId === id,
      has_stored_card: await hasPayerCredentials(gymId, id),
    });
  } catch (err) { next(err); }
});

memberDefaultPaymentMethodRouter.put('/', requireModuleWrite('MEMBERS'), async (req, res, next) => {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const { memberId } = req.params as { memberId: string };
  const body = (req.body ?? {}) as { default_payment_method?: unknown };
  if (!('default_payment_method' in body)) return res.status(400).json({ error: 'default_payment_method is required' });
  try {
    const catalogue = await loadCatalogue(getRequestLocale(req));
    const active = [...catalogue.values()].filter((c) => c.status === 'active').map((c) => c.code);
    const out = await db.transaction(async (tx) => {
      const { found, id, stored } = await loadStored(tx, gymId, memberId, true);
      if (!found) return { status: 404, error: 'Member not found' };
      const parsed = parseDefaultPaymentMethodInput(body.default_payment_method, offeredDefaultPaymentMethods(active, stored));
      if ('error' in parsed) return { status: 400, error: parsed.error };
      // Saving the value already stored writes nothing, so a repeated save is a no-op.
      if (parsed.value === stored) return { value: stored, updated: 0 };
      const actor = resolveRequestActor(ctx);
      await tx.query(
        `UPDATE members SET default_payment_method = ?, modified_at = UTC_TIMESTAMP(), modified_by = ?
          WHERE id = ? AND gym_id = ? AND deleted_at IS NULL`,
        [parsed.value, actor, memberId, gymId]);
      if (!defaultPaymentMethodChanged(stored, parsed.value)) return { value: parsed.value, updated: 0 };
      const updated = await propagateDefaultPaymentMethod(tx, req, {
        gymId, memberId: id, previous: stored, next: parsed.value, actor,
      });
      await recordAuditIn(tx, req, {
        action: 'update', entityType: 'member', entityId: memberId,
        previous: { default_payment_method: resolveDefaultPaymentMethod(stored) },
        next: {
          default_payment_method: resolveDefaultPaymentMethod(parsed.value),
          changed_by: DEFAULT_METHOD_CHANGE_CONTEXT, billing_events_updated: updated,
        },
      });
      return { value: parsed.value, updated };
    });
    if ('error' in out) return res.status(out.status!).json({ error: out.error });
    res.json({ ...view(out.value ?? null, catalogue), billing_events_updated: out.updated });
  } catch (err) { next(err); }
});
