// #4830: gives every stored billing PDF the key of the current convention
// (`domain/billingDocumentKeys.ts`) and empties `refund_receipts/`. Run by
// `npm run billing-documents:migrate-keys`; one gym after another:
//   1. every record that names a PDF: `moveStoredDocument()` (copy, compare,
//      re-point, read back through the record, delete the old object);
//   2. every object in the three folders that no record names. Its own name says
//      which record it belongs to: a PDF whose record names none is adopted and
//      moved; an old copy left by a run that stopped before its delete is
//      compared with the document its record names and deleted;
//   3. everything else is reported and left where it is, never guessed.
// Safe to run again after any failure, and with the API running.
import { db } from '../infra/db';
import {
  LEGACY_REFUND_RECEIPTS_FOLDER, identifyBillingObject, invoiceKeyColumn, type ObjectIdentity,
} from '../domain/billingDocumentKeys';
import {
  deleteSupersededPrivateDocument, getPrivateDocument, listPrivateObjects, sameDocument,
} from '../infra/private-storage';
import { loadStoredDocuments, moveStoredDocument, pointersTo, type StoredDocument } from './billing-document-store';

export interface BillingDocumentKeyMigrationReport {
  /** Stored PDFs named by a record. */
  documents: number;
  unchanged: number;
  /** PDFs to give a new key (moved, with `execute`). */
  planned: number;
  moved: number;
  /** Objects no record named, given back to the one record they belong to. */
  adopted: number;
  /** Old copies of an already moved PDF, deleted with `execute`. */
  oldCopies: number;
  /** The record changed while its PDF was being copied; the next run takes it. */
  changed: number;
  failed: { key: string; error: string }[];
  /** Not decidable from the records: left as they are, for a person. */
  ambiguous: { key: string; reason: string }[];
  /** Objects still under `refund_receipts/` when the run ended. */
  remainingInRefundReceipts: string[];
}

interface Options {
  execute: boolean;
  /** Only this gym; every gym otherwise. */
  gymId?: string;
  log?: (line: string) => void;
}

const message = (err: unknown) => String((err as Error)?.message ?? err);
const isBillingFolder = (key: string) => /^gyms\/[^/]+\/(invoices|receipts|refund_receipts)\//.test(key);

interface Owner {
  table: StoredDocument['table'];
  /** The `billing_events.id` for a receipt, which may have no `receipt_documents` row; the row's own id otherwise. */
  id: number;
  column: string;
  /** The key its record names now; null when it names none. */
  key: string | null;
}

/** The one record an unnamed object belongs to, from the object's own name. */
async function ownerOf(gymId: string, who: ObjectIdentity): Promise<Owner | null> {
  if (who.table === 'invoices') {
    // Column names from `invoiceKeyColumn()`, never from the object's name.
    const column = invoiceKeyColumn(who.type, who.state);
    const { rows } = who.by === 'id'
      ? await db.query<any>(
        `SELECT id, ${column} AS k FROM invoices WHERE gym_id = ? AND id = ? AND invoice_type = ?`, [gymId, who.id, who.type])
      : await db.query<any>(
        `SELECT id, ${column} AS k FROM invoices
          WHERE gym_id = ? AND fiscal_number = ? AND invoice_type = ? AND (related_invoice_id IS NOT NULL) = ?`,
        [gymId, who.number, who.type, who.rectifying ? 1 : 0]);
    return rows.length === 1 ? { table: 'invoices', id: Number(rows[0].id), column, key: rows[0].k ?? null } : null;
  }
  if (who.table === 'refund_receipts') {
    const { rows } = await db.query<any>(
      `SELECT id, pdf_key AS k FROM refund_receipts WHERE gym_id = ? AND ${who.by === 'id' ? 'id' : 'receipt_number'} = ?`,
      [gymId, who.by === 'id' ? who.id : who.number]);
    return rows.length === 1 ? { table: 'refund_receipts', id: Number(rows[0].id), column: 'pdf_key', key: rows[0].k ?? null } : null;
  }
  const { rows } = await db.query<any>(
    `SELECT be.id, rd.pdf_key AS k FROM billing_events be
       LEFT JOIN receipt_documents rd ON rd.billing_event_id = be.id AND rd.gym_id = be.gym_id
      WHERE be.gym_id = ? AND be.receipt_number IS NOT NULL AND ${who.by === 'id' ? 'be.id' : 'be.receipt_number'} = ?`,
    [gymId, who.by === 'id' ? who.id : who.number]);
  return rows.length === 1 ? { table: 'receipt_documents', id: Number(rows[0].id), column: 'pdf_key', key: rows[0].k ?? null } : null;
}

/** Points a record that names no PDF at the object that is its own. */
async function adopt(gymId: string, owner: Owner, key: string): Promise<void> {
  if (owner.table === 'receipt_documents') {
    await db.query(
      `INSERT IGNORE INTO receipt_documents (gym_id, billing_event_id, pdf_key, issued_at, created_by)
       SELECT gym_id, id, ?, receipt_issued_at, 'System' FROM billing_events
        WHERE id = ? AND gym_id = ? AND receipt_issued_at IS NOT NULL`, [key, owner.id, gymId]);
    return;
  }
  await db.query(
    `UPDATE ${owner.table} SET ${owner.column} = ? WHERE id = ? AND gym_id = ? AND ${owner.column} IS NULL`,
    [key, owner.id, gymId]);
}

/** What the record behind `owner` stores now, with the key it should have. */
async function storedOf(gymId: string, owner: Owner): Promise<StoredDocument | null> {
  const all = await loadStoredDocuments(gymId, owner.table === 'receipt_documents' ? owner.id : undefined);
  return all.find((d) => d.table === owner.table && d.column === owner.column
    && (owner.table === 'receipt_documents' ? d.billingEventId : d.id) === owner.id) ?? null;
}

async function migrateGym(gymId: string, options: Options, report: BillingDocumentKeyMigrationReport): Promise<void> {
  const log = options.log ?? (() => {});

  const move = async (doc: StoredDocument): Promise<void> => {
    if (!doc.canonicalKey) {
      report.ambiguous.push({ key: doc.key, reason: `${doc.table} ${doc.id}: ${doc.problem}` });
      return;
    }
    if (doc.canonicalKey === doc.key) { report.unchanged += 1; return; }
    report.planned += 1;
    if (!options.execute) { log(`would move ${doc.key} -> ${doc.canonicalKey}`); return; }
    try {
      const outcome = await moveStoredDocument(doc, doc.canonicalKey);
      if (!outcome.moved) { report.changed += 1; return; }
      report.moved += 1;
      log(`moved ${doc.key} -> ${doc.canonicalKey}`);
      if (outcome.leftover) report.failed.push({ key: doc.key, error: `moved, but the old copy was not deleted: ${outcome.leftover}` });
    } catch (err) {
      report.failed.push({ key: doc.key, error: message(err) });
    }
  };

  const named = await loadStoredDocuments(gymId);
  report.documents += named.length;
  for (const doc of named) await move(doc);

  // A gym id has one length, so the prefix covers every folder this gym was ever named by and no other gym's.
  const objects = (await listPrivateObjects(`gyms/${gymId}-`)).filter(isBillingFolder);
  const namedKeys = new Set([...named, ...await loadStoredDocuments(gymId)].map((d) => d.key));
  for (const key of objects) {
    if (namedKeys.has(key) && (!options.execute || (await pointersTo(gymId, key)).length > 0)) continue;
    // Just moved in step 1 and reported there if its old copy could not be deleted.
    if (report.failed.some((f) => f.key === key)) continue;
    try {
      const who = identifyBillingObject(key);
      const owner = who && await ownerOf(gymId, who);
      if (!owner) {
        report.ambiguous.push({ key, reason: who ? 'no single record of this gym matches its name' : 'its name follows no known convention' });
        continue;
      }
      if (!owner.key) {
        report.adopted += 1;
        if (!options.execute) { report.planned += 1; log(`would adopt ${key} for ${owner.table} ${owner.id}`); continue; }
        await adopt(gymId, owner, key);
        const doc = await storedOf(gymId, owner);
        if (doc?.key === key) await move(doc);
        else report.changed += 1;
        continue;
      }
      if (!sameDocument((await getPrivateDocument(key)).body, (await getPrivateDocument(owner.key)).body)) {
        report.ambiguous.push({ key, reason: `${owner.table} ${owner.id} already has another document at ${owner.key}` });
        continue;
      }
      report.oldCopies += 1;
      if (!options.execute) { log(`would delete ${key}, a copy of ${owner.key}`); continue; }
      // Read again: the key a refund is moving the document to right now is never deleted.
      const current = await storedOf(gymId, owner);
      if (!current?.canonicalKey || current.key !== current.canonicalKey || current.key === key) { report.changed += 1; continue; }
      await deleteSupersededPrivateDocument(key, current.key);
      log(`deleted ${key}, a copy of ${current.key}`);
    } catch (err) {
      report.failed.push({ key, error: message(err) });
    }
  }
}

export async function migrateBillingDocumentKeys(options: Options): Promise<BillingDocumentKeyMigrationReport> {
  const report: BillingDocumentKeyMigrationReport = {
    documents: 0, unchanged: 0, planned: 0, moved: 0, adopted: 0, oldCopies: 0, changed: 0,
    failed: [], ambiguous: [], remainingInRefundReceipts: [],
  };
  const { rows: gyms } = await db.query<{ id: string }>(
    `SELECT id FROM gyms${options.gymId ? ' WHERE id = ?' : ''} ORDER BY id`, options.gymId ? [options.gymId] : []);
  if (options.gymId && !gyms[0]) throw new Error(`Gym ${options.gymId} not found`);
  for (const { id } of gyms) {
    try {
      await migrateGym(id, options, report);
      report.remainingInRefundReceipts.push(...(await listPrivateObjects(`gyms/${id}-`))
        .filter((key) => key.split('/')[2] === LEGACY_REFUND_RECEIPTS_FOLDER));
    } catch (err) {
      report.failed.push({ key: `gym ${id}`, error: message(err) });
    }
  }
  return report;
}
