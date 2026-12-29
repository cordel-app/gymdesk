/**
 * #4833 stage 3 — the documents attached to an expense: which files are accepted, what their object
 * is called in the private bucket and how one is offered back.
 *
 * What a file is comes from its own first bytes, never from its name or the type the browser
 * claims: the stored type is what it is served as. The object's name is random, so neither the
 * uploaded name nor two uploads of one file can collide or reach the key.
 */
import { buildGymFolderPrefix } from '../infra/storage';

/** Mirrored by `chk_expense_documents_document_type` (migration 605). */
export const EXPENSE_DOCUMENT_TYPES = ['invoice', 'receipt', 'payment_proof', 'other'] as const;

/** Mirrored by `chk_expense_documents_content_type` (migration 605). */
const EXTENSIONS = {
  'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp',
} as const;
export type ExpenseDocumentContentType = keyof typeof EXTENSIONS;

export const EXPENSE_DOCUMENT_MAX_MB = 10;
export const EXPENSE_DOCUMENT_MAX_BYTES = EXPENSE_DOCUMENT_MAX_MB * 1024 * 1024;
export const EXPENSE_MAX_DOCUMENTS = 50;

/** The type of a file by its signature; null for one that is not accepted. */
export function detectExpenseDocumentType(file: Buffer): ExpenseDocumentContentType | null {
  if (file.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (file.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (file.toString('latin1', 0, 4) === 'RIFF' && file.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  // Last, because a PDF may carry a few bytes before its header.
  return file.subarray(0, 1024).includes('%PDF-') ? 'application/pdf' : null;
}

/** `gyms/<gym_id>-<name>/expenses/<uuid>.<ext>` */
export function buildExpenseDocumentKey(gymId: string, gymName: string, objectId: string, type: ExpenseDocumentContentType): string {
  if (!/^[0-9a-f-]{36}$/.test(objectId)) throw new Error('Invalid expense document object id');
  return `${buildGymFolderPrefix(gymId, gymName)}/expenses/${objectId}.${EXTENSIONS[type]}`;
}

/** True only for a key built above. */
export function isExpenseDocumentKey(key: string): boolean {
  return /^gyms\/[^/]+\/expenses\/[0-9a-f-]{36}\.(pdf|jpg|png|webp)$/.test(key);
}

/** The name a person gave the file, without a path or control characters. */
export function cleanDocumentFileName(name: string): string {
  return name.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '').split(/[\\/]/).pop()!.trim();
}

/** `Content-Disposition` for a name in any script (RFC 6266 / 8187). */
export function inlineDisposition(fileName: string): string {
  const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `inline; filename*=UTF-8''${encoded}`;
}
