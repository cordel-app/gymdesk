// #4830 — the stored billing PDFs and their object keys. A key names the document's
// number, type and (for a paid invoice and a receipt) how much of the payment has been
// refunded, so a refund renames the PDF. A rename copies the bytes: the document and its
// number never change, and it can be read at every step.
//
// `moveStoredDocument()` is the one way a stored PDF changes key, for a refund
// and for the one-off migration (`billing-document-key-migration.ts`) alike.
import { db } from '../infra/db';
import {
  canonicalKeyFor, invoiceKeyColumn, isKeyableDocumentNumber, INVOICE_TYPES,
  type BillingDocument, type InvoicePaymentState, type InvoiceType,
} from '../domain/billingDocumentKeys';
import type { RefundState } from '../domain/billingEventRefund';
import { loadRefundSummaries } from './billing-event-refund-state';
import {
  deleteSupersededPrivateDocument, getPrivateDocument, isPrivateStorageConfigured, privateObjectExists,
  putPrivateDocument, sameDocument,
} from '../infra/private-storage';

const INVOICE_KEY_COLUMNS = INVOICE_TYPES.flatMap((type) =>
  (['not-paid', 'paid'] as const).map((state) => ({ type, state, column: invoiceKeyColumn(type, state) })));

/** Where a stored PDF's key lives: one column of one row. */
export interface DocumentPointer {
  table: 'invoices' | 'receipt_documents' | 'refund_receipts';
  id: number;
  column: string;
}

export interface StoredDocument extends DocumentPointer {
  gymId: string;
  billingEventId: number;
  key: string;
  /** The key it should have; null when its record cannot tell (`problem` says why). */
  canonicalKey: string | null;
  problem: string | null;
}

/** How much of the event's payment has been refunded, as its documents' names state it. */
export async function documentRefundState(gymId: string, billingEventId: number): Promise<RefundState> {
  return (await loadRefundSummaries(gymId, [billingEventId])).get(billingEventId)?.refund_state ?? 'none';
}

async function refundStates(gymId: string, eventIds: number[]): Promise<Map<number, RefundState>> {
  const out = new Map<number, RefundState>();
  const unique = [...new Set(eventIds)];
  for (let i = 0; i < unique.length; i += 500) {
    for (const [id, s] of await loadRefundSummaries(gymId, unique.slice(i, i + 500))) out.set(id, s.refund_state);
  }
  return out;
}

/** What an `invoices` row's representation is, as a document. */
export function invoiceDocument(
  inv: { invoice_type: string; fiscal_number: string; related_invoice_id: number | null },
  state: InvoicePaymentState, refund: RefundState,
): BillingDocument {
  const type = inv.invoice_type as InvoiceType;
  return inv.related_invoice_id
    ? { kind: 'rectifying_invoice', type, number: inv.fiscal_number }
    : { kind: 'invoice', type, number: inv.fiscal_number, state, refund };
}

/** Every stored billing PDF of a gym (or of one of its Billing Events) with the key it should have. */
export async function loadStoredDocuments(gymId: string, billingEventId?: number): Promise<StoredDocument[]> {
  const only = (column: string) => (billingEventId == null ? '' : ` AND ${column} = ?`);
  const params = billingEventId == null ? [gymId] : [gymId, billingEventId];
  const { rows: invoices } = await db.query<any>(
    `SELECT id, billing_event_id, invoice_type, fiscal_number, related_invoice_id,
            ${INVOICE_KEY_COLUMNS.map((c) => c.column).join(', ')}
       FROM invoices WHERE gym_id = ?${only('billing_event_id')} ORDER BY id`, params);
  const { rows: receipts } = await db.query<any>(
    `SELECT rd.id, rd.billing_event_id, rd.pdf_key, be.receipt_number
       FROM receipt_documents rd JOIN billing_events be ON be.id = rd.billing_event_id AND be.gym_id = rd.gym_id
      WHERE rd.gym_id = ?${only('rd.billing_event_id')} ORDER BY rd.id`, params);
  const { rows: refunds } = await db.query<any>(
    `SELECT id, billing_event_id, pdf_key, receipt_number FROM refund_receipts
      WHERE gym_id = ? AND pdf_key IS NOT NULL${only('billing_event_id')} ORDER BY id`, params);
  const states = await refundStates(gymId, [...invoices, ...receipts].map((r: any) => Number(r.billing_event_id)));

  const out: StoredDocument[] = [];
  const add = (
    table: DocumentPointer['table'], column: string, row: any, key: string, number: string | null,
    document: () => BillingDocument,
  ) => {
    const canonicalKey = isKeyableDocumentNumber(number) ? canonicalKeyFor(key, document()) : null;
    out.push({
      gymId, table, column, id: Number(row.id), billingEventId: Number(row.billing_event_id), key, canonicalKey,
      problem: canonicalKey ? null
        : !number ? 'its record has no document number'
        : !isKeyableDocumentNumber(number) ? `its number "${number}" cannot be part of a file name`
        : 'its stored key is not a billing document of this bucket',
    });
  };
  const stateOf = (row: any): RefundState => states.get(Number(row.billing_event_id)) ?? 'none';
  for (const inv of invoices) {
    for (const c of INVOICE_KEY_COLUMNS) {
      if (!inv[c.column]) continue;
      add('invoices', c.column, inv, inv[c.column], inv.fiscal_number, () => invoiceDocument(inv, c.state, stateOf(inv)));
    }
  }
  for (const r of receipts) {
    add('receipt_documents', 'pdf_key', r, r.pdf_key, r.receipt_number,
      () => ({ kind: 'receipt', number: r.receipt_number, refund: stateOf(r) }));
  }
  for (const r of refunds) {
    add('refund_receipts', 'pdf_key', r, r.pdf_key, r.receipt_number,
      () => ({ kind: 'refund_receipt', number: r.receipt_number }));
  }
  return out;
}

/** The records of a gym that point at `key`. */
export async function pointersTo(gymId: string, key: string): Promise<DocumentPointer[]> {
  const out: DocumentPointer[] = [];
  const { rows: inv } = await db.query<any>(
    `SELECT id, ${INVOICE_KEY_COLUMNS.map((c) => c.column).join(', ')} FROM invoices
      WHERE gym_id = ? AND ? IN (${INVOICE_KEY_COLUMNS.map((c) => c.column).join(', ')})`, [gymId, key]);
  for (const r of inv) {
    for (const c of INVOICE_KEY_COLUMNS) if (r[c.column] === key) out.push({ table: 'invoices', id: Number(r.id), column: c.column });
  }
  for (const table of ['receipt_documents', 'refund_receipts'] as const) {
    const { rows } = await db.query<any>(`SELECT id FROM ${table} WHERE gym_id = ? AND pdf_key = ?`, [gymId, key]);
    for (const r of rows) out.push({ table, id: Number(r.id), column: 'pdf_key' });
  }
  return out;
}

async function currentKey(gymId: string, p: DocumentPointer): Promise<string | null> {
  const { rows } = await db.query<any>(`SELECT ${p.column} AS k FROM ${p.table} WHERE id = ? AND gym_id = ?`, [p.id, gymId]);
  return rows[0]?.k ?? null;
}

/** Points the record at `to`, only while it still points at `from`. */
async function repoint(gymId: string, p: DocumentPointer, from: string, to: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE ${p.table} SET ${p.column} = ? WHERE id = ? AND gym_id = ? AND ${p.column} = ?`, [to, p.id, gymId, from]);
  return rowCount === 1;
}

export type MoveOutcome =
  | { moved: true; leftover: string | null }
  /** The record changed meanwhile; it was left alone. */
  | { moved: false };

/**
 * Gives a stored PDF its new key, in an order that never loses the document and
 * can stop anywhere and be run again:
 *   1. copy it to the new key (an identical copy already there is a run that stopped);
 *   2. read the copy back and compare it with the source;
 *   3. point the record at it, only while it still points at the source;
 *   4. read it again through the record; if it cannot be read, point the record back;
 *   5. delete the old object (`leftover` says why when that fails).
 * Throws when a step before 5 fails: the record then still names a readable document.
 */
export async function moveStoredDocument(doc: StoredDocument, newKey: string): Promise<MoveOutcome> {
  const held = (await pointersTo(doc.gymId, newKey))
    .filter((p) => !(p.table === doc.table && p.id === doc.id && p.column === doc.column));
  if (held[0]) throw new Error(`${newKey} already belongs to ${held[0].table} ${held[0].id}`);

  const source = await getPrivateDocument(doc.key);
  if (!(await privateObjectExists(newKey))) {
    await putPrivateDocument(newKey, source.body, source.contentType ?? undefined);
  }
  if (!sameDocument(source.body, (await getPrivateDocument(newKey)).body)) {
    throw new Error(`the object at ${newKey} is not the document at ${doc.key}`);
  }
  if (!(await repoint(doc.gymId, doc, doc.key, newKey))) return { moved: false };
  try {
    const key = await currentKey(doc.gymId, doc);
    if (!key || !sameDocument(source.body, (await getPrivateDocument(key)).body)) {
      throw new Error('the document read through its record is not the original');
    }
  } catch (err) {
    await repoint(doc.gymId, doc, newKey, doc.key);
    throw err;
  }
  try {
    await deleteSupersededPrivateDocument(doc.key, newKey);
    return { moved: true, leftover: null };
  } catch (err) {
    return { moved: true, leftover: String((err as Error)?.message ?? err) };
  }
}

/**
 * Reads a stored PDF through its record. A rename may delete the old object
 * between the two reads, so a read that fails looks the key up again once.
 */
export async function readStoredDocument(loadKey: () => Promise<string | null>): Promise<Buffer | null> {
  const key = await loadKey();
  if (!key) return null;
  try {
    return (await getPrivateDocument(key)).body;
  } catch (err) {
    const again = await loadKey();
    if (!again || again === key) throw err;
    return (await getPrivateDocument(again)).body;
  }
}

/** The stored PDF of an `invoices` row: the wanted representation, else the paid one, else the not-paid one. */
export async function readInvoiceDocument(
  gymId: string, invoiceId: number, wanted: InvoicePaymentState | null = null,
): Promise<Buffer | null> {
  return readStoredDocument(async () => {
    const { rows } = await db.query<any>('SELECT * FROM invoices WHERE id = ? AND gym_id = ?', [invoiceId, gymId]);
    const inv = rows[0];
    if (!inv) return null;
    const type = inv.invoice_type as InvoiceType;
    return wanted ? inv[invoiceKeyColumn(type, wanted)]
      : inv[invoiceKeyColumn(type, 'paid')] ?? inv[invoiceKeyColumn(type, 'not-paid')];
  });
}

const defaultLog = (msg: string, err: unknown) => console.error(msg, err);

/**
 * After a refund completes, the event's paid invoice and receipt are renamed to
 * say so (`partial-refund`, then `refunded`). Best effort, as every document
 * step after a refund: the money has moved and the PDF stays readable under its
 * old name; the next refund or the key migration script renames it.
 */
export async function renameRefundedDocumentsSafely(
  gymId: string, billingEventId: number, log: (msg: string, err: unknown) => void = defaultLog,
): Promise<void> {
  try {
    if (!isPrivateStorageConfigured()) return;
    // Again when another refund renamed one meanwhile: the name follows the latest state.
    for (let pass = 0, changed = true; changed && pass < 3; pass++) {
      changed = false;
      for (const doc of await loadStoredDocuments(gymId, billingEventId)) {
        if (!doc.canonicalKey || doc.canonicalKey === doc.key) continue;
        try {
          const outcome = await moveStoredDocument(doc, doc.canonicalKey);
          if (!outcome.moved) changed = true;
          else if (outcome.leftover) {
            log(`Billing event #${billingEventId}: old copy ${doc.key} could not be deleted:`, outcome.leftover);
          }
        } catch (err) {
          log(`Billing event #${billingEventId}: ${doc.table} ${doc.id} could not be renamed after a refund:`, err);
        }
      }
    }
  } catch (err) {
    log(`Billing event #${billingEventId}: its documents could not be renamed after a refund:`, err);
  }
}
