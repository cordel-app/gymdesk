// #2567 stage 1 — pure object-key builders for invoices and receipts in the
// PRIVATE bucket. The bucket name is never part of a key, and the folder is
// the same `gyms/<gym_id>-<sanitized name>` the public bucket uses.
import { buildGymFolderPrefix } from '../infra/storage';
import type { RefundState } from './billingEventRefund';

export const INVOICE_TYPES = ['simplified', 'full'] as const;
export type InvoiceType = (typeof INVOICE_TYPES)[number];
export type InvoicePaymentState = 'not-paid' | 'paid';

export const INVOICES_FOLDER = 'invoices';
export const RECEIPTS_FOLDER = 'receipts';
/** Before #4830 a Refund Receipt had a folder of its own. Read by the key migration only; nothing writes it. */
export const LEGACY_REFUND_RECEIPTS_FOLDER = 'refund_receipts';

/**
 * #4830 — one billing PDF, as its object key names it. The number is the one
 * printed on the document; the rest of the name is its type (and state), so two
 * types that share a number never share a key.
 */
export type BillingDocument =
  | { kind: 'invoice'; type: InvoiceType; number: string; state: InvoicePaymentState; refund: RefundState }
  | { kind: 'rectifying_invoice'; type: InvoiceType; number: string }
  | { kind: 'receipt'; number: string; refund: RefundState }
  | { kind: 'refund_receipt'; number: string };

/** Whether a number can be part of an object key as it is. Nothing is ever rewritten to fit. */
export function isKeyableDocumentNumber(number: string | null | undefined): number is string {
  return typeof number === 'string' && /^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$/.test(number);
}

const REFUND_SUFFIX: Record<Exclude<RefundState, 'none'>, string> = { partial: 'partial-refund', full: 'refunded' };

/** `invoices/<number>-<type>-<state>.pdf` or `receipts/<number>-<type>[-<state>].pdf`. */
function relativeKey(doc: BillingDocument): string {
  if (!isKeyableDocumentNumber(doc.number)) throw new Error(`Invalid document number for an object key: ${doc.number}`);
  switch (doc.kind) {
    case 'invoice': {
      if (!INVOICE_TYPES.includes(doc.type)) throw new Error(`Unknown invoice type: ${doc.type}`);
      // A refund returns money that was collected, so only the paid representation carries its state.
      const state = doc.state === 'paid' && doc.refund !== 'none' ? REFUND_SUFFIX[doc.refund] : doc.state;
      return `${INVOICES_FOLDER}/${doc.number}-${doc.type}-${state}.pdf`;
    }
    case 'rectifying_invoice':
      if (!INVOICE_TYPES.includes(doc.type)) throw new Error(`Unknown invoice type: ${doc.type}`);
      return `${INVOICES_FOLDER}/${doc.number}-rectifying-${doc.type}-invoice.pdf`;
    case 'receipt':
      return `${RECEIPTS_FOLDER}/${doc.number}-receipt${doc.refund === 'none' ? '' : `-${REFUND_SUFFIX[doc.refund]}`}.pdf`;
    case 'refund_receipt':
      return `${RECEIPTS_FOLDER}/${doc.number}-refund-receipt.pdf`;
  }
}

/** The one builder of a billing PDF's key: `gyms/<gym_id>-<name>/{invoices,receipts}/<file>`. */
export function buildBillingDocumentKey(gymId: string, gymName: string, doc: BillingDocument): string {
  return `${buildGymFolderPrefix(gymId, gymName)}/${relativeKey(doc)}`;
}

export interface BillingObjectKey { gymFolder: string; folder: string; file: string }

/** The parts of a billing PDF's key, old folders included; null for any other object. */
export function parseBillingObjectKey(key: string): BillingObjectKey | null {
  const m = /^(gyms\/[^/]+)\/(invoices|receipts|refund_receipts)\/([^/]+\.pdf)$/.exec(key);
  return m ? { gymFolder: m[1], folder: m[2], file: m[3] } : null;
}

/**
 * The key a stored document should have, in the gym folder it is already in: a
 * gym renamed since keeps its documents where they are. Null when `key` is not
 * a billing PDF's.
 */
export function canonicalKeyFor(key: string, doc: BillingDocument): string | null {
  const parts = parseBillingObjectKey(key);
  return parts ? `${parts.gymFolder}/${relativeKey(doc)}` : null;
}

/** What an object's name says it is: a row id (names before #4830) or a document number. */
export type ObjectIdentity =
  | { table: 'invoices'; by: 'id'; id: number; type: InvoiceType; state: InvoicePaymentState }
  | { table: 'invoices'; by: 'number'; number: string; type: InvoiceType; rectifying: boolean; state: InvoicePaymentState }
  | { table: 'receipt_documents' | 'refund_receipts'; by: 'id'; id: number }
  | { table: 'receipt_documents' | 'refund_receipts'; by: 'number'; number: string };

/** Reads an object's name; null when it follows neither convention, which is reported and never guessed. */
export function identifyBillingObject(key: string): ObjectIdentity | null {
  const parts = parseBillingObjectKey(key);
  if (!parts) return null;
  let m: RegExpExecArray | null;
  if (parts.folder === LEGACY_REFUND_RECEIPTS_FOLDER) {
    m = /^(\d+)\.pdf$/.exec(parts.file);
    return m ? { table: 'refund_receipts', by: 'id', id: Number(m[1]) } : null;
  }
  if (parts.folder === RECEIPTS_FOLDER) {
    m = /^(\d+)\.pdf$/.exec(parts.file);
    if (m) return { table: 'receipt_documents', by: 'id', id: Number(m[1]) };
    m = /^(.+)-refund-receipt\.pdf$/.exec(parts.file);
    if (m) return { table: 'refund_receipts', by: 'number', number: m[1] };
    m = /^(.+)-receipt(?:-partial-refund|-refunded)?\.pdf$/.exec(parts.file);
    return m ? { table: 'receipt_documents', by: 'number', number: m[1] } : null;
  }
  m = /^(\d+)-(simplified|full)-(not-paid|paid)\.pdf$/.exec(parts.file);
  if (m) return { table: 'invoices', by: 'id', id: Number(m[1]), type: m[2] as InvoiceType, state: m[3] as InvoicePaymentState };
  m = /^(.+)-rectifying-(simplified|full)-invoice\.pdf$/.exec(parts.file);
  if (m) return { table: 'invoices', by: 'number', number: m[1], type: m[2] as InvoiceType, rectifying: true, state: 'not-paid' };
  m = /^(.+)-(simplified|full)-(not-paid|paid|partial-refund|refunded)\.pdf$/.exec(parts.file);
  return m ? {
    table: 'invoices', by: 'number', number: m[1], type: m[2] as InvoiceType, rectifying: false,
    state: m[3] === 'not-paid' ? 'not-paid' : 'paid',
  } : null;
}

/** The invoices column that holds a given representation's key. */
export function invoiceKeyColumn(type: InvoiceType, state: InvoicePaymentState): string {
  return `${type}_${state === 'paid' ? 'paid' : 'not_paid'}_pdf_key`;
}

// #2647 stage 3 — a compliance credential's encrypted material lives in the same
// private bucket, under the gym's own folder. The object name is random (never the
// file the gym uploaded, never the certificate's subject): a replacement writes a
// new object, because the private client refuses to overwrite one.
export const COMPLIANCE_CREDENTIALS_FOLDER = 'compliance/credentials';

/** `gyms/<gym_id>-<name>/compliance/credentials/<uuid>.bin` */
export function buildComplianceCredentialKey(gymId: string, gymName: string, objectId: string): string {
  if (!/^[0-9a-f-]{36}$/.test(objectId)) throw new Error('Invalid credential object id');
  return `${buildGymFolderPrefix(gymId, gymName)}/${COMPLIANCE_CREDENTIALS_FOLDER}/${objectId}.bin`;
}

/** True only for a key this module builds for a credential — the one kind of private object that may be deleted. */
export function isComplianceCredentialKey(key: string): boolean {
  return /^gyms\/[^/]+\/compliance\/credentials\/[0-9a-f-]{36}\.bin$/.test(key);
}
