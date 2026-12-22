/**
 * #3284 stage 2 — the SQL half of the staff Initial Payment waive: the one reader and the one writer
 * of `initial_payment_waivers` and, since #4696, of `initial_payment_prepayments` (the future lines
 * staff chose to pre-pay, `domain/futureStart.ts`), which has the same shape. What a line's identity is and whether it may be waived is
 * `domain/initialPaymentWaiver.ts`; this only stores and reads the waived line keys of a Product
 * Set's cart (`product_sets.purchase_id`, #3251).
 */
import type { Tx } from '../infra/db';

type Exec = { query: Tx['query'] };

/** What staff may choose for one line of an Initial Payment, and the table that stores each choice. */
export type InitialPaymentChoice = 'waive' | 'prepay';
const CHOICE_TABLE: Record<InitialPaymentChoice, string> = {
  waive: 'initial_payment_waivers', prepay: 'initial_payment_prepayments',
};

/** The line keys of the set's cart the choice applies to; empty for a set no cart holds. */
export async function loadInitialPaymentChoices(
  exec: Exec, gymId: string, productSetId: number, choice: InitialPaymentChoice,
): Promise<Set<string>> {
  const { rows } = await exec.query<{ line_key: string }>(
    `SELECT w.line_key FROM ${CHOICE_TABLE[choice]} w
       JOIN product_sets ps ON ps.purchase_id = w.purchase_id AND ps.gym_id = w.gym_id
      WHERE ps.id = ? AND ps.gym_id = ?`,
    [productSetId, gymId]);
  return new Set(rows.map((r) => String(r.line_key)));
}

export async function insertInitialPaymentChoice(
  tx: Tx, gymId: string, purchaseId: number, lineKey: string, choice: InitialPaymentChoice,
): Promise<void> {
  await tx.query(
    `INSERT IGNORE INTO ${CHOICE_TABLE[choice]} (gym_id, purchase_id, line_key) VALUES (?, ?, ?)`,
    [gymId, purchaseId, lineKey]);
}

/** Removes a choice; `false` when the line did not have it. */
export async function deleteInitialPaymentChoice(
  tx: Tx, gymId: string, purchaseId: number, lineKey: string, choice: InitialPaymentChoice,
): Promise<boolean> {
  const { rowCount } = await tx.query(
    `DELETE FROM ${CHOICE_TABLE[choice]} WHERE gym_id = ? AND purchase_id = ? AND line_key = ?`,
    [gymId, purchaseId, lineKey]);
  return rowCount > 0;
}

/** A cart merged into another (`syncPurchase()`) brings its choices; a key both carts hold stays once. */
export async function moveInitialPaymentChoices(tx: Tx, gymId: string, fromPurchaseId: number, toPurchaseId: number): Promise<void> {
  for (const table of Object.values(CHOICE_TABLE)) {
    await tx.query(`UPDATE IGNORE ${table} SET purchase_id = ? WHERE gym_id = ? AND purchase_id = ?`,
      [toPurchaseId, gymId, fromPurchaseId]);
  }
}
