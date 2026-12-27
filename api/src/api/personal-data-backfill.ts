/**
 * #4784 — encrypts the document numbers and notes stored before the key existed: the `members`
 * and `staff` rows (deleted ones included) and their copies in `audit_logs`, where a document
 * number of an old entry is masked. The operator script is `scripts/encrypt-personal-data.ts`.
 *
 * Rows are read in id order, a batch per transaction, under a row lock, so a save in between is
 * never overwritten with the older value. What is already encrypted is counted and left alone,
 * which makes a second run find nothing. `modified_at` is not touched. Counts only: no value,
 * plain or encrypted, is reported.
 */
import { db } from '../infra/db';
import { AUDIT_DOCUMENT_KEYS, auditValuesToStore, isUnreadable, protectedColumns } from '../infra/personal-data';
import { PROTECTED_FIELDS, protectedColumn, type ProtectedField, isEncryptedPersonalValue, personalDataKey, PERSONAL_DATA_KEY_ENV } from '../domain/personalDataEncryption';
import { PERSON_TABLES, type PersonKind } from '../domain/personalDataRetention';

export interface PersonalDataBackfill {
  /** Values (a document number or a note) held plain: encrypted, or to be encrypted in a dry run. */
  plain: number;
  alreadyEncrypted: number;
  /** Of `alreadyEncrypted`, those this key cannot decrypt. Left as they are. */
  unreadable: number;
  /** Audit entries holding a plain copy: rewritten, or to be rewritten in a dry run. */
  auditEntries: number;
}

interface Options { execute: boolean; batchSize?: number }

async function encryptPeople(kind: PersonKind, { execute }: Options, batch: number, out: PersonalDataBackfill): Promise<void> {
  const columns = PROTECTED_FIELDS[kind].map((f) => protectedColumn(kind, f));
  let lastId = 0;
  for (;;) {
    const read = await db.transaction(async (tx) => {
      const { rows } = await tx.query<Record<string, any>>(
        `SELECT id, gym_id, ${columns.join(', ')} FROM ${PERSON_TABLES[kind]}
          WHERE id > ? AND (${columns.map((c) => `${c} <> ''`).join(' OR ')})
          ORDER BY id LIMIT ${batch}${execute ? ' FOR UPDATE' : ''}`, [lastId]);
      for (const row of rows) {
        lastId = Number(row.id);
        const values: Partial<Record<ProtectedField, string>> = {};
        for (const field of PROTECTED_FIELDS[kind]) {
          const stored = row[protectedColumn(kind, field)];
          if (!stored) continue;
          if (isEncryptedPersonalValue(stored)) {
            out.alreadyEncrypted += 1;
            if (isUnreadable(kind, row, field)) out.unreadable += 1;
          } else {
            out.plain += 1;
            values[field] = stored;
          }
        }
        const set = Object.entries(protectedColumns({ kind, gymId: row.gym_id, id: lastId }, values));
        if (!execute || set.length === 0) continue;
        await tx.query(
          `UPDATE ${PERSON_TABLES[kind]} SET ${set.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ? AND gym_id = ?`,
          [...set.map(([, v]) => v), row.id, row.gym_id]);
      }
      return rows.length;
    });
    if (read < batch) return;
  }
}

async function protectAuditEntries({ execute }: Options, batch: number, out: PersonalDataBackfill): Promise<void> {
  const holds = (column: string) =>
    `COALESCE(JSON_CONTAINS_PATH(${column}, 'one', ${['notes', ...AUDIT_DOCUMENT_KEYS].map((k) => `'$.${k}'`).join(', ')}), 0) = 1`;
  let lastId = 0;
  for (;;) {
    const read = await db.transaction(async (tx) => {
      const { rows } = await tx.query<Record<string, any>>(
        `SELECT id, gym_id, entity_type, entity_id, previous_values, new_values FROM audit_logs
          WHERE id > ? AND (${holds('previous_values')} OR ${holds('new_values')})
          ORDER BY id LIMIT ${batch}${execute ? ' FOR UPDATE' : ''}`, [lastId]);
      for (const row of rows) {
        lastId = Number(row.id);
        const store = (values: unknown) => (values == null ? null
          : JSON.stringify(auditValuesToStore(row.entity_type, row.entity_id, row.gym_id, values)));
        const [previous, next] = [store(row.previous_values), store(row.new_values)];
        const same = (value: string | null, stored: unknown) => value === (stored == null ? null : JSON.stringify(stored));
        if (same(previous, row.previous_values) && same(next, row.new_values)) continue;
        out.auditEntries += 1;
        if (execute) await tx.query('UPDATE audit_logs SET previous_values = ?, new_values = ? WHERE id = ?', [previous, next, row.id]);
      }
      return rows.length;
    });
    if (read < batch) return;
  }
}

export async function encryptStoredPersonalData(opts: Options): Promise<PersonalDataBackfill> {
  const batch = opts.batchSize ?? 200;
  if (!Number.isInteger(batch) || batch < 1) throw new Error('batchSize must be a positive integer');
  if (!personalDataKey()) throw new Error(`${PERSONAL_DATA_KEY_ENV} is not set to 32 bytes of base64; nothing was changed.`);
  const out: PersonalDataBackfill = { plain: 0, alreadyEncrypted: 0, unreadable: 0, auditEntries: 0 };
  await encryptPeople('member', opts, batch, out);
  await encryptPeople('staff', opts, batch, out);
  await protectAuditEntries(opts, batch, out);
  return out;
}
