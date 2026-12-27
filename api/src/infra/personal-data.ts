/**
 * #4784 — the one place the API reads or writes the document number and the notes of a Member
 * or Staff record (`members.nif_nie_passport` / `notes` / `health_notes`, `staff.national_id` / `notes`), and
 * the copies of them in `audit_logs`.
 *
 * They are encrypted while `PERSONAL_DATA_ENCRYPTION_KEY` is configured and plain otherwise. A
 * value that cannot be decrypted is an error in the log and `null` for the reader: never a
 * failed page, and never a reason to replace what is stored.
 */
import type { Tx } from './db';
import { maskDocumentId } from '../domain/documentId';
import {
  PERSONAL_DATA_KEY_ENV, PROTECTED_COLUMNS, PROTECTED_FIELDS, comparableDocument, decryptPersonalValue, documentHash, encryptPersonalValue,
  personalDataKey, protectedColumn, protectedMaxLength, type PersonRef, type ProtectedField, type UnreadableReason,
} from '../domain/personalDataEncryption';
import { ANONYMIZED, PERSON_TABLES, type PersonKind } from '../domain/personalDataRetention';
import { logger } from '../lib/logger';

const FIELD_NAMES: Record<ProtectedField, string> = { document: 'document number', notes: 'notes', health_notes: 'health notes' };

/** A new value was sent for a field whose stored one cannot be decrypted right now. */
export class PersonalDataUnreadable extends Error {
  readonly status = 409;
  constructor(field: ProtectedField) {
    super(`The stored ${FIELD_NAMES[field]} cannot be read right now, so nothing was saved. `
      + 'Leave the field empty to save the rest of the record.');
  }
}

export class PersonalDataTooLong extends Error {
  readonly status = 400;
  constructor(column: string, max: number) { super(`${column} must be at most ${max} characters`); }
}

// ── Reading ──────────────────────────────────────────────────────────────────

/** One log line per read, however many of its values failed. Neither form of a value is logged. */
class Unreadable {
  private readonly found: { ref: PersonRef; field: ProtectedField; reason: UnreadableReason }[] = [];
  open(ref: PersonRef, field: ProtectedField, stored: unknown): string | null {
    if (stored === null || stored === undefined) return null;
    const read = decryptPersonalValue(personalDataKey(), ref, field, String(stored));
    if (read.ok) return read.value;
    this.found.push({ ref, field, reason: read.reason });
    return null;
  }
  log(): void {
    if (this.found.length === 0) return;
    const { ref, field, reason } = this.found[0];
    logger.error({ gymId: ref.gymId, kind: ref.kind, id: ref.id, field, reason, count: this.found.length },
      'Stored personal data could not be decrypted');
  }
}

const refOf = (kind: PersonKind, row: Record<string, any>): PersonRef => ({ kind, gymId: row.gym_id, id: Number(row.id) });

/**
 * `members` / `staff` rows (with `id` and `gym_id`) as the API works with them: both fields
 * readable, and the hash column, which nobody needs, left out.
 */
export function readPeople<T extends Record<string, any>>(kind: PersonKind, rows: readonly T[]): T[] {
  const columns = PROTECTED_COLUMNS[kind];
  const unreadable = new Unreadable();
  const out = rows.map((row) => {
    const { [columns.hash]: _hash, ...rest } = row as Record<string, any>;
    for (const field of PROTECTED_FIELDS[kind]) {
      const column = protectedColumn(kind, field);
      if (column in rest) rest[column] = unreadable.open(refOf(kind, row), field, rest[column]);
    }
    return rest as T;
  });
  unreadable.log();
  return out;
}

export function readPerson<T extends Record<string, any>>(kind: PersonKind, row: T): T {
  return readPeople(kind, [row])[0];
}

/** Whether the stored row holds a value of that field which cannot be decrypted. */
export function isUnreadable(kind: PersonKind, storedRow: Record<string, any>, field: ProtectedField): boolean {
  const stored = storedRow[protectedColumn(kind, field)];
  return stored != null && !decryptPersonalValue(personalDataKey(), refOf(kind, storedRow), field, String(stored)).ok;
}

/** Rows of an assignment (`gym_id`, `member_id`) that carry their Member's document number. */
export function readAssignmentDocuments<T extends Record<string, any>>(rows: readonly T[]): T[] {
  const unreadable = new Unreadable();
  const out = rows.map((r) => ({
    ...r,
    member_nif_nie_passport: unreadable.open(
      { kind: 'member', gymId: r.gym_id, id: Number(r.member_id) }, 'document', r.member_nif_nie_passport),
  }));
  unreadable.log();
  return out;
}

/** One Member's document number, read by a query of its own. */
export function readMemberDocument(gymId: string, memberId: number, stored: string | null): string | null {
  const unreadable = new Unreadable();
  const value = unreadable.open({ kind: 'member', gymId, id: memberId }, 'document', stored);
  unreadable.log();
  return value;
}

// ── Searching ────────────────────────────────────────────────────────────────

/**
 * The complete-number comparison, ignoring case and spaces: by hash, and by value for a row
 * that is still plain. `alias` is the table's alias in the query.
 */
export function documentMatchSql(kind: PersonKind, alias: string, gymId: string, searched: string): { sql: string; params: string[] } {
  const { document, hash } = PROTECTED_COLUMNS[kind];
  const value = comparableDocument(searched);
  const plain = `REPLACE(${alias}.${document}, ' ', '') = ?`;
  const key = personalDataKey();
  if (!key) return { sql: plain, params: [value] };
  return {
    sql: `(${alias}.${hash} = ? OR (${alias}.${hash} IS NULL AND ${plain}))`,
    params: [documentHash(key, gymId, searched), value],
  };
}

// ── Writing ──────────────────────────────────────────────────────────────────

export interface ProtectedValues { document?: unknown; notes?: unknown; health_notes?: unknown }

const isEmpty = (v: unknown) => v === null || v === undefined || v === '';

/**
 * The columns to store for the given fields. `stored` is the row being updated: a field it holds
 * but nobody can read keeps its stored value when the new one is empty (the form showed it
 * empty), and refuses a new one with `PersonalDataUnreadable`, or keeps it too with `keepUnreadable`.
 */
export function protectedColumns(
  ref: PersonRef, values: ProtectedValues,
  { stored, keepUnreadable = false }: { stored?: Record<string, any>; keepUnreadable?: boolean } = {},
): Record<string, string | null> {
  const columns = PROTECTED_COLUMNS[ref.kind];
  const key = personalDataKey();
  const out: Record<string, string | null> = {};
  for (const field of PROTECTED_FIELDS[ref.kind]) {
    if (!(field in values)) continue;
    const column = protectedColumn(ref.kind, field);
    const maxLength = protectedMaxLength(ref.kind, field);
    const raw = values[field];
    if (stored && isUnreadable(ref.kind, { ...stored, gym_id: ref.gymId, id: ref.id }, field)) {
      if (!isEmpty(raw) && !keepUnreadable) throw new PersonalDataUnreadable(field);
      continue;
    }
    const value = raw === null || raw === undefined ? null : String(raw);
    if (value && [...value].length > maxLength) throw new PersonalDataTooLong(column, maxLength);
    out[column] = value && key ? encryptPersonalValue(key, ref, field, value) : value;
    if (field === 'document') out[columns.hash] = value && key ? documentHash(key, ref.gymId, value) : null;
  }
  return out;
}

/** Writes the protected fields of a record just inserted: its id is part of what they are sealed with. */
export async function storeNewPersonFields(tx: Pick<Tx, 'query'>, ref: PersonRef, values: ProtectedValues): Promise<void> {
  const columns = Object.entries(protectedColumns(ref, values)).filter(([, v]) => v !== null);
  if (columns.length === 0) return;
  await tx.query(
    `UPDATE ${PERSON_TABLES[ref.kind]} SET ${columns.map(([c]) => `${c} = ?`).join(', ')} WHERE id = ? AND gym_id = ?`,
    [...columns.map(([, v]) => v), ref.id, ref.gymId]);
}

/**
 * The `SET` part that writes `columns` in an `UPDATE` of the record, with its leading comma, or
 * an empty string when there is nothing to write.
 */
export function setProtectedSql(columns: Record<string, string | null>): { sql: string; params: (string | null)[] } {
  const entries = Object.entries(columns);
  return { sql: entries.map(([c]) => `, ${c} = ?`).join(''), params: entries.map(([, v]) => v) };
}

// ── The audit log's copies ───────────────────────────────────────────────────

/** Keys of an audit entry that hold a document number, whatever the entity. */
export const AUDIT_DOCUMENT_KEYS = ['nif_nie_passport', 'national_id', 'member_nif_nie_passport'] as const;

function auditPersonRef(entityType: string, entityId: unknown, gymId: string | null): PersonRef | null {
  const id = Number(entityId);
  if ((entityType !== 'member' && entityType !== 'staff') || !gymId || !Number.isInteger(id) || id <= 0) return null;
  return { kind: entityType, gymId, id };
}

/** An entry's values as they are stored: document numbers masked, a person's notes sealed like the record's. */
export function auditValuesToStore<T>(entityType: string, entityId: unknown, gymId: string | null, values: T): T {
  if (!values || typeof values !== 'object' || Array.isArray(values)) return values;
  const out: Record<string, any> = { ...values };
  for (const key of AUDIT_DOCUMENT_KEYS) {
    if (typeof out[key] === 'string' && out[key] !== ANONYMIZED) out[key] = maskDocumentId(out[key]);
  }
  const ref = auditPersonRef(entityType, entityId, gymId);
  const key = personalDataKey();
  if (ref && key && typeof out.notes === 'string' && out.notes !== '' && out.notes !== ANONYMIZED
      && !decryptsAsSealed(key, ref, out.notes)) {
    out.notes = encryptPersonalValue(key, ref, 'notes', out.notes);
  }
  return out as T;
}

/** The value is already sealed for this record, or sealed under a key we no longer have. */
function decryptsAsSealed(key: Buffer, ref: PersonRef, value: string): boolean {
  const read = decryptPersonalValue(key, ref, 'notes', value);
  return !read.ok || read.value !== value;
}

/** Entries of `audit_logs` as the reader receives them. */
export function readAuditEntries<T extends Record<string, any>>(rows: readonly T[]): T[] {
  const unreadable = new Unreadable();
  const out = rows.map((row) => {
    const ref = auditPersonRef(row.entity_type, row.entity_id, row.gym_id);
    if (!ref) return row;
    const read = (values: any) => (values && typeof values === 'object' && typeof values.notes === 'string'
      ? { ...values, notes: unreadable.open(ref, 'notes', values.notes) } : values);
    return { ...row, previous_values: read(row.previous_values), new_values: read(row.new_values) };
  });
  unreadable.log();
  return out;
}

/** Called once, when the API starts. */
export function warnWithoutPersonalDataKey(log: { warn: (obj: object, msg: string) => void } = logger): void {
  if (personalDataKey()) return;
  const set = !!process.env[PERSONAL_DATA_KEY_ENV]?.trim();
  log.warn({ variable: PERSONAL_DATA_KEY_ENV },
    set
      ? 'The personal data key is not 32 bytes of base64: it is ignored and new document numbers and notes are stored in plain text'
      : 'No personal data key is configured: new document numbers and notes are stored in plain text');
}
