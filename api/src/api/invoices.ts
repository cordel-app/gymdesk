// #4828 stage 2 — Finance → Income → Invoices: the gym's issued invoices, each with the
// documents and payments it is linked to. Read-only: issuing, rectifying and VERI*FACTU
// cancellation stay on the Billing Event (`billing-invoices.ts`).
import { Router } from 'express';
import { db } from '../infra/db';
import { getTenantContext } from '../infra/tenantContext';
import { parseQuery, z } from '../infra/validate';
import { BILLING_EVENT_STATUSES } from '../domain/billingEventStatus';
import { shownBillingEventStatus } from '../domain/billingEventPersistedStatus';
import {
  EVENT_PAID_AT_SQL, EVENT_PAYMENT_METHOD_SQL, INVOICE_LIST_TYPES, INVOICE_SORT, INVOICE_TOTAL_SQL,
  invoiceListFilterSql, invoiceListType,
} from '../domain/invoiceList';
import { parseListSort } from '../domain/listSort';
import { loadRefundSummaries } from './billing-event-refund-state';
import { loadEventInvoices, sendInvoicePdf } from './billing-invoices';
import { loadGymTimeZone } from './event-times';

export const invoicesRouter = Router();

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
/** How many ids one `IN (…)` list carries. */
const ID_CHUNK = 5000;

/** A real calendar day: `2026-02-31` is a 400, never a rolled-over date. */
const dayParam = z.preprocess((v) => (v === '' ? undefined : v), z.string().date().optional());

/** An amount; an empty parameter is no filter, never 0. */
const amountParam = z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().finite().optional());

/** `?x=a,b` and `?x=a&x=b` alike. */
const listParam = <T extends [string, ...string[]]>(values: T) => z.preprocess((v) => {
  if (v === undefined) return undefined;
  return (Array.isArray(v) ? v : [v]).flatMap((s) => String(s).split(',').map((x) => x.trim())).filter(Boolean);
}, z.array(z.enum(values)).optional());

const invoiceListQuery = z.object({
  invoice: z.string().trim().max(30).optional(),
  member_id: z.coerce.number().int().positive().optional(),
  from: dayParam,
  to: dayParam,
  status: listParam([...BILLING_EVENT_STATUSES]),
  type: listParam([...INVOICE_LIST_TYPES]),
  amount_min: amountParam,
  amount_max: amountParam,
  limit: z.coerce.number().int().min(1).max(MAX_LIMIT).default(DEFAULT_LIMIT),
  offset: z.coerce.number().int().min(0).default(0),
});

/** Only a paid event can be refunded, so only those are asked about. */
async function loadRefundStates(gymId: string, rows: { billing_event_id: number; event_status: string | null }[]) {
  const ids = [...new Set(rows.filter((r) => r.event_status === 'paid').map((r) => Number(r.billing_event_id)))];
  const states = new Map<number, string>();
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    for (const [id, s] of await loadRefundSummaries(gymId, ids.slice(i, i + ID_CHUNK))) states.set(id, s.refund_state);
  }
  return states;
}

const iso = (d: Date | string | null | undefined) => (d == null ? null : new Date(d).toISOString());

const FROM_SQL = `FROM invoices i
  JOIN billing_events be ON be.id = i.billing_event_id AND be.gym_id = i.gym_id
  LEFT JOIN members m ON m.id = be.member_id AND m.gym_id = i.gym_id`;

// GET /invoices — the list, filtered, sorted and paged.
invoicesRouter.get('/', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const q = parseQuery(req, res, invoiceListQuery);
  if (!q) return;
  try {
    const filter = invoiceListFilterSql({
      invoice: q.invoice, member_id: q.member_id, date_from: q.from, date_to: q.to,
      amount_min: q.amount_min, amount_max: q.amount_max, type: q.type,
    }, await loadGymTimeZone(gymId));
    const whereSql = ['i.gym_id = ?', "i.status = 'issued'", ...filter.clauses].join(' AND ');
    const params = [gymId, ...filter.params];
    const { orderBy } = parseListSort(req.query as Record<string, unknown>, INVOICE_SORT);

    // The shown status is derived per event (refund states), so a status filter picks the page's
    // ids here; without one the database pages.
    let pageIds: number[];
    let total: number;
    if (q.status?.length) {
      const { rows } = await db.query<{ id: number; billing_event_id: number; event_status: string | null }>(
        `SELECT i.id, i.billing_event_id, be.status AS event_status ${FROM_SQL} WHERE ${whereSql} ORDER BY ${orderBy}`, params);
      const refunds = await loadRefundStates(gymId, rows);
      const wanted: readonly string[] = q.status;
      const matching = rows.filter((r) => {
        const status = shownBillingEventStatus(r.event_status, refunds.get(Number(r.billing_event_id)));
        return status != null && wanted.includes(status);
      });
      total = matching.length;
      pageIds = matching.slice(q.offset, q.offset + q.limit).map((r) => Number(r.id));
    } else {
      const { rows: count } = await db.query<{ n: number | string }>(`SELECT COUNT(*) AS n ${FROM_SQL} WHERE ${whereSql}`, params);
      total = Number(count[0].n);
      // `limit` and `offset` are integers the schema validated.
      const { rows } = await db.query<{ id: number }>(
        `SELECT i.id ${FROM_SQL} WHERE ${whereSql} ORDER BY ${orderBy} LIMIT ${q.limit} OFFSET ${q.offset}`, params);
      pageIds = rows.map((r) => Number(r.id));
    }

    const byId = new Map<number, any>();
    if (pageIds.length > 0) {
      const { rows } = await db.query<any>(
        `SELECT i.id, i.fiscal_number, i.invoice_type, i.related_invoice_id, i.issued_at, i.billing_event_id,
                be.member_id, m.name AS member_name, be.status AS event_status,
                ${INVOICE_TOTAL_SQL} AS total, ${EVENT_PAYMENT_METHOD_SQL} AS payment_method_name, ${EVENT_PAID_AT_SQL} AS paid_at
           ${FROM_SQL} WHERE i.gym_id = ? AND i.id IN (${pageIds.map(() => '?').join(',')})`, [gymId, ...pageIds]);
      const refunds = await loadRefundStates(gymId, rows);
      for (const r of rows) {
        byId.set(Number(r.id), {
          id: r.id,
          fiscal_number: r.fiscal_number,
          type: invoiceListType(r),
          issued_at: iso(r.issued_at),
          total: r.total,
          member_id: r.member_id,
          member_name: r.member_name,
          billing_event_id: r.billing_event_id,
          payment_status: shownBillingEventStatus(r.event_status, refunds.get(Number(r.billing_event_id))),
          payment_method_name: r.payment_method_name,
          paid_at: iso(r.paid_at),
        });
      }
    }
    res.json({ items: pageIds.map((id) => byId.get(id)).filter(Boolean), total, limit: q.limit, offset: q.offset });
  } catch (err) { next(err); }
});

// GET /invoices/:id — the invoice's traceability: every invoice of its Billing Event (originals,
// replacements, rectifications), the receipt, and every payment and refund with its Refund Receipt.
invoicesRouter.get('/:id', async (req, res, next) => {
  const { gymId } = getTenantContext(req);
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid id' });
  try {
    const { rows } = await db.query<any>(
      `SELECT i.id, i.billing_event_id, be.name AS event_name, be.amount AS event_amount,
              be.receipt_number, be.receipt_issued_at, m.name AS member_name
         ${FROM_SQL} WHERE i.id = ? AND i.gym_id = ? AND i.status = 'issued'`, [id, gymId]);
    const inv = rows[0];
    if (!inv) return res.status(404).json({ error: 'Invoice not found' });
    const eventId = Number(inv.billing_event_id);
    const [invoices, { rows: details }, { rows: transactions }] = await Promise.all([
      loadEventInvoices(gymId, eventId),
      db.query<any>(
        `SELECT i.id, ${INVOICE_TOTAL_SQL} AS total, i.customer_name, i.customer_tax_id
           ${FROM_SQL} WHERE i.gym_id = ? AND i.billing_event_id = ?`, [gymId, eventId]),
      // A refund carries no billing_event_id: it is reached through the payment it returns (#2480).
      db.query<any>(
        `SELECT pr.id, COALESCE(pr.transaction_type, 'payment') AS transaction_type, pr.status, pr.amount,
                pr.payment_method_name, pr.refund_of_payment_request_id, pr.created_at, pr.completed_at,
                rr.id AS refund_receipt_id, rr.receipt_number AS refund_receipt_number, rr.issued_at AS refund_receipt_issued_at
           FROM payment_requests pr
           LEFT JOIN payment_requests o ON o.id = pr.refund_of_payment_request_id AND o.gym_id = pr.gym_id
           LEFT JOIN refund_receipts rr ON rr.payment_request_id = pr.id AND rr.gym_id = pr.gym_id
          WHERE pr.gym_id = ? AND (pr.billing_event_id = ? OR o.billing_event_id = ?)
          ORDER BY pr.created_at, pr.id`, [gymId, eventId, eventId]),
    ]);
    const detailById = new Map<number, any>(details.map((d: any) => [Number(d.id), d]));
    res.json({
      id: inv.id,
      billing_event: { id: eventId, name: inv.event_name, amount: inv.event_amount, member_name: inv.member_name },
      receipt: { number: inv.receipt_number, issued_at: iso(inv.receipt_issued_at) },
      invoices: invoices.filter((i) => i.status === 'issued').map((i) => {
        const d = detailById.get(Number(i.id));
        return {
          ...i,
          total: d?.total ?? null,
          customer_name: d?.customer_name ?? null,
          customer_tax_id: d?.customer_tax_id ?? null,
          has_document: [i.has_simplified_not_paid, i.has_simplified_paid, i.has_full_not_paid, i.has_full_paid].some((v) => Number(v) === 1),
        };
      }),
      transactions: transactions.map((t: any) => ({
        id: t.id, transaction_type: t.transaction_type, status: t.status, amount: t.amount,
        payment_method_name: t.payment_method_name, refund_of_payment_request_id: t.refund_of_payment_request_id,
        created_at: iso(t.created_at), completed_at: iso(t.completed_at),
        refund_receipt: t.refund_receipt_id == null ? null
          : { id: t.refund_receipt_id, receipt_number: t.refund_receipt_number, issued_at: iso(t.refund_receipt_issued_at) },
      })),
    });
  } catch (err) { next(err); }
});

// GET /invoices/:id/pdf — the stored document, under this section's own flag: the Billing Events
// route (`/payments/invoices/:id/pdf`) is refused when Purchases is switched off.
invoicesRouter.get('/:id/pdf', async (req, res, next) => {
  try {
    await sendInvoicePdf(req, res);
  } catch (err) { next(err); }
});
