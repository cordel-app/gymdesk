// #2567 stage 2 — receipts live in the PRIVATE bucket and are served only
// through the authenticated receipt routes. The PDF is rendered once from the
// event, stored at a deterministic key (`receipt_documents` is the pointer,
// UNIQUE per event) and never overwritten; later reads stream the stored
// bytes. A deployment with no private storage keeps rendering on the fly.
import { db } from '../infra/db';
import { generateReceiptPdf } from '../lib/receipt-pdf';
import { buildBillingDocumentKey } from '../domain/billingDocumentKeys';
import { documentRefundState, pointersTo, readStoredDocument } from './billing-document-store';
import { loadInvoiceFigures } from './invoice-figures';
import { invoiceLanguage } from '../domain/billingInvoice';
import { receiptLabels, receiptPaymentMethod } from '../domain/receiptDocument';
import {
  isPrivateStorageConfigured, putPrivateDocument, getPrivateDocument,
} from '../infra/private-storage';

export interface ReceiptPdfInput {
  gymId: string;
  eventId: number;
  receiptNumber: string;
  issuedAt: Date;
  memberName: string | null;
  chargeTypeCode: string | null;
  amount: number;
}

async function render(input: ReceiptPdfInput): Promise<Buffer> {
  const { rows: gymRows } = await db.query<any>(
    'SELECT id, name, legal_name, cif, fiscal_address, fiscal_phone FROM gyms WHERE id = ?',
    [input.gymId],
  );
  const gym = gymRows[0];
  // #4151: the member's language, and the method of the completed Payment
  // Transaction that collected the money (never a default, never the member's
  // Default Payment Method). A waiver collects nothing and names no method.
  const { rows: ctxRows } = await db.query<any>(
    `SELECT m.preferred_locale,
            (SELECT pr.method FROM payment_requests pr
              WHERE pr.billing_event_id = be.id AND pr.gym_id = be.gym_id
                AND pr.status = 'completed' AND (pr.method IS NULL OR pr.method <> 'waive')
              ORDER BY pr.completed_at DESC, pr.id DESC LIMIT 1) AS paid_method,
            (SELECT pr.source FROM payment_requests pr
              WHERE pr.billing_event_id = be.id AND pr.gym_id = be.gym_id
                AND pr.status = 'completed' AND (pr.method IS NULL OR pr.method <> 'waive')
              ORDER BY pr.completed_at DESC, pr.id DESC LIMIT 1) AS paid_source
       FROM billing_events be LEFT JOIN members m ON m.id = be.member_id
      WHERE be.id = ? AND be.gym_id = ?`,
    [input.eventId, input.gymId],
  );
  const ctx = ctxRows[0] ?? {};
  const lang = invoiceLanguage(ctx.preferred_locale);
  const paymentMethod = receiptPaymentMethod(
    ctx.paid_method ? { method: ctx.paid_method ?? null, source: ctx.paid_source ?? null } : null);
  // #2884: the receipt states the event's own lines, each at its own rate — the
  // figures an invoice of the same event prints.
  const { lines, totals } = await loadInvoiceFigures(
    db, input.gymId, input.eventId, input.amount, input.chargeTypeCode ?? 'membership_fee', lang);
  return generateReceiptPdf({
    receiptNumber: input.receiptNumber,
    issuedAt: input.issuedAt,
    gym: {
      name: gym.name,
      legalName: gym.legal_name,
      cif: gym.cif,
      fiscalAddress: gym.fiscal_address,
      fiscalPhone: gym.fiscal_phone,
    },
    memberName: input.memberName ?? receiptLabels(lang).defaultCustomer,
    lines,
    totals,
    currency: 'EUR',
    lang,
    paymentMethod,
  });
}

/**
 * The receipt's PDF bytes: the stored document when there is one, otherwise
 * rendered (and, when private storage is configured, stored first).
 */
export async function receiptPdf(input: ReceiptPdfInput): Promise<Buffer> {
  if (!isPrivateStorageConfigured()) return render(input);

  const stored = await readStoredDocument(async () => {
    const { rows } = await db.query<any>(
      'SELECT pdf_key FROM receipt_documents WHERE billing_event_id = ? AND gym_id = ?',
      [input.eventId, input.gymId],
    );
    return rows[0]?.pdf_key ?? null;
  });
  if (stored) return stored;

  const { rows: gymRows } = await db.query<any>('SELECT name FROM gyms WHERE id = ?', [input.gymId]);
  const key = buildBillingDocumentKey(input.gymId, gymRows[0].name, {
    kind: 'receipt', number: input.receiptNumber, refund: await documentRefundState(input.gymId, input.eventId),
  });
  const pdf = await render(input);
  try {
    await putPrivateDocument(key, pdf);
  } catch (err: any) {
    // Never overwrite: a concurrent caller (or an earlier half-finished run)
    // already wrote it — serve what is stored.
    if (!/already exists/.test(String(err?.message))) throw err;
    // #4830: the key is the receipt's number. Never serve it if another event's receipt holds it.
    if ((await pointersTo(input.gymId, key)).length > 0) {
      const { rows: own } = await db.query<any>(
        'SELECT id FROM receipt_documents WHERE billing_event_id = ? AND gym_id = ? AND pdf_key = ?',
        [input.eventId, input.gymId, key]);
      if (!own[0]) throw new Error(`Receipt ${input.receiptNumber}: its document name belongs to another Billing Event`);
    }
    await db.query(
      `INSERT IGNORE INTO receipt_documents (gym_id, billing_event_id, pdf_key, issued_at, created_by)
       VALUES (?, ?, ?, ?, 'System')`,
      [input.gymId, input.eventId, key, input.issuedAt],
    );
    return (await getPrivateDocument(key)).body;
  }
  await db.query(
    `INSERT IGNORE INTO receipt_documents (gym_id, billing_event_id, pdf_key, issued_at, created_by)
     VALUES (?, ?, ?, ?, 'System')`,
    [input.gymId, input.eventId, key, input.issuedAt],
  );
  return pdf;
}
