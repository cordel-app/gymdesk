// #4833 stage 3 — an expense document's file, in the private bucket. The file is stored before its
// row is written, so a row never names an object that is not there; a file whose row was refused is
// removed again. Deleting a document is logical: its row and its file both stay.
import { randomUUID } from 'node:crypto';
import express from 'express';
import {
  EXPENSE_DOCUMENT_MAX_BYTES, buildExpenseDocumentKey, detectExpenseDocumentType, type ExpenseDocumentContentType,
} from '../domain/expenseDocuments';
import { db } from '../infra/db';
import { deleteUnrecordedExpenseDocumentObject, putPrivateDocument } from '../infra/private-storage';

/** The file as it is, whatever type the browser names it: its bytes decide. */
export const expenseDocumentBodyParser = express.raw({ type: () => true, limit: EXPENSE_DOCUMENT_MAX_BYTES });

export interface StoredExpenseFile { key: string; contentType: ExpenseDocumentContentType; size: number }

/** Stores the file under a new key; null when it is not an accepted one. */
export async function storeExpenseFile(gymId: string, file: Buffer): Promise<StoredExpenseFile | null> {
  const contentType = detectExpenseDocumentType(file);
  if (!contentType) return null;
  const { rows } = await db.query<{ name: string }>('SELECT name FROM gyms WHERE id = ?', [gymId]);
  const key = buildExpenseDocumentKey(gymId, rows[0].name, randomUUID(), contentType);
  await putPrivateDocument(key, file, contentType);
  return { key, contentType, size: file.byteLength };
}

/** Removes a file no row names. One that is recorded after all, or cannot be checked, stays. */
export async function dropUnrecordedExpenseFile(gymId: string, key: string): Promise<void> {
  try {
    const { rows } = await db.query('SELECT 1 FROM expense_documents WHERE gym_id = ? AND storage_key = ?', [gymId, key]);
    if (rows.length === 0) await deleteUnrecordedExpenseDocumentObject(key);
  } catch (err) {
    console.error('[expense-documents] could not remove an unrecorded file', err instanceof Error ? err.message : err);
  }
}
