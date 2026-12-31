/**
 * #4896 — **Change payment method** on a scheduled Billing Event: the one place
 * that decides `billing_events.payment_method` for one event, over the pure
 * `domain/billingEventPaymentMethod.ts`. (`billing-event-method-carry.ts` copies it to a replacement
 * event; `member-default-method-propagation.ts` writes a changed default to the member's unresolved ones.)
 *
 * The change is decided under the event's row lock (status and availability are checked again
 * there) and commits with its audit entry. It writes nothing else: no amount, date or status, no
 * payment request, no provider call. The nightly run (`executeDueScheduledEvents()`) and Pay now
 * read the event's method; it is written with the event by `billing-event-method-default.ts` (#4904).
 */
import type { Request } from 'express';
import { db, type Tx } from '../infra/db';
import { recordAuditIn } from '../infra/audit';
import { getRequestLocale } from '../infra/locale';
import { getTenantContext } from '../infra/tenantContext';
import { resolveRequestActor } from '../domain/auditActor';
import { persistedStatusOf } from '../domain/billingEventPersistedStatus';
import { catalogueCodeForOption, resolveDefaultPaymentMethod } from '../domain/memberDefaultPaymentMethod';
import {
  canChangeEventPaymentMethod, eventPaymentMethodOptions, eventPaymentMethodPreference, judgeMethodChange,
} from '../domain/billingEventPaymentMethod';
import { syncBillingEventStatuses } from './billing-event-persisted-status';
import { hasPayerCredentials } from './billing-event-pay-now';
import { loadCatalogue, type CatalogueEntry } from './member-default-payment-method';
import { resolveEventPayerFor } from './payer-resolution';

type Exec = Pick<Tx, 'query'>;

export interface MethodFailure { status: number; error: string; reason?: string | null }

interface EventRow {
  id: number; member_id: number; payer_member_id: number | null; name: string | null; amount: string | null;
  billing_date: Date | string | null; status: string | null; payment_method: string | null;
}

const NOT_FOUND: MethodFailure = { status: 404, error: 'Billing event not found' };
const NOT_SCHEDULED: MethodFailure = { status: 409, error: 'billing_event_not_scheduled' };

async function loadEvent(exec: Exec, gymId: string, id: number): Promise<EventRow | null> {
  const { rows } = await exec.query<EventRow>(
    `SELECT id, member_id, payer_member_id, name, amount, billing_date, status, payment_method
       FROM billing_events WHERE id = ? AND gym_id = ?`, [id, gymId]);
  return rows[0] ?? null;
}

/** The method the event would be collected with now, and what it may be moved to. */
async function methodState(exec: Exec, gymId: string, ev: EventRow, catalogue: Map<string, CatalogueEntry>) {
  const { payerMemberId } = await resolveEventPayerFor(exec, gymId, ev);
  const { rows } = await exec.query<{ default_payment_method: string | null }>(
    'SELECT default_payment_method FROM members WHERE id = ? AND gym_id = ?', [payerMemberId, gymId]);
  const active = [...catalogue.values()].filter((c) => c.status === 'active').map((c) => c.code);
  return {
    current: resolveDefaultPaymentMethod(eventPaymentMethodPreference(ev.payment_method, rows[0]?.default_payment_method)),
    options: eventPaymentMethodOptions(active, { hasMoneiToken: await hasPayerCredentials(gymId, payerMemberId, exec) }),
  };
}

function drawn(code: string, catalogue: Map<string, CatalogueEntry>) {
  const entry = catalogue.get(catalogueCodeForOption(code));
  return {
    code,
    // Automated is worded by the Admin, as on the Member's Profile.
    name: code === 'automated' ? null : (entry?.name ?? code),
    catalogue_code: catalogueCodeForOption(code),
    description: code === 'automated' ? null : (entry?.description ?? null),
    image_url: entry?.image_url ?? null,
    image_thumbnail_url: entry?.image_thumbnail_url ?? null,
  };
}

/** What the modal shows. Reads only. */
export async function readEventPaymentMethod(req: Request, billingEventId: number) {
  const { gymId } = getTenantContext(req);
  const ev = await loadEvent(db, gymId, billingEventId);
  if (!ev) return { failure: NOT_FOUND };
  if (!canChangeEventPaymentMethod(persistedStatusOf(ev.status))) return { failure: NOT_SCHEDULED };
  const catalogue = await loadCatalogue(getRequestLocale(req));
  const state = await methodState(db, gymId, ev, catalogue);
  return {
    view: {
      billing_event_id: Number(ev.id),
      name: ev.name,
      amount: ev.amount,
      billing_date: ev.billing_date instanceof Date ? ev.billing_date.toISOString().slice(0, 10) : ev.billing_date,
      current: drawn(state.current, catalogue),
      options: state.options.map((o) => ({ ...drawn(o.code, catalogue), available: o.available, reason: o.reason })),
    },
  };
}

/** Moves a scheduled event to `raw`. Asking for the method it already has writes nothing. */
export async function changeEventPaymentMethod(req: Request, billingEventId: number, raw: unknown):
  Promise<{ failure: MethodFailure } | { result: { billing_event_id: number; payment_method: string; previous_payment_method: string; changed: boolean } }> {
  const ctx = getTenantContext(req);
  const { gymId } = ctx;
  const catalogue = await loadCatalogue(getRequestLocale(req));
  return db.transaction(async (tx) => {
    const { rows } = await tx.query('SELECT id FROM billing_events WHERE id = ? AND gym_id = ? FOR UPDATE', [billingEventId, gymId]);
    if (rows.length === 0) return { failure: NOT_FOUND };
    // Decided on the status as it stands under the lock, as the nightly run does.
    await syncBillingEventStatuses(tx, [billingEventId]);
    const ev = (await loadEvent(tx, gymId, billingEventId))!;
    if (!canChangeEventPaymentMethod(persistedStatusOf(ev.status))) return { failure: NOT_SCHEDULED };
    const { current, options } = await methodState(tx, gymId, ev, catalogue);
    const change = judgeMethodChange(raw, current, options);
    if (change.kind === 'refused') return { failure: { status: change.status, error: change.error, reason: change.reason ?? null } };
    if (change.kind === 'unchanged') {
      return { result: { billing_event_id: billingEventId, payment_method: current, previous_payment_method: current, changed: false } };
    }
    await tx.query(
      'UPDATE billing_events SET payment_method = ?, modified_at = UTC_TIMESTAMP(), modified_by = ? WHERE id = ? AND gym_id = ?',
      [change.next, resolveRequestActor(ctx), billingEventId, gymId]);
    await recordAuditIn(tx, req, {
      action: 'change_payment_method', entityType: 'billing_event', entityId: billingEventId,
      previous: { payment_method: change.previous }, next: { payment_method: change.next },
    });
    return {
      result: { billing_event_id: billingEventId, payment_method: change.next, previous_payment_method: change.previous, changed: true },
    };
  });
}
