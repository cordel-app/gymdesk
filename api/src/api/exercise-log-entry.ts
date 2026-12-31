import { db, type Tx } from '../infra/db';
import { SET_METRICS } from '../domain/exerciseMetrics';
import { numberSets } from '../domain/exerciseSetCount';

/** #4898 — the SQL an exercise log's entry is written and read with, shared by every route that does. */

/** `'weight', s.weight, 'reps', s.reps, …` for a `JSON_OBJECT` over an `exercise_log_sets` alias. */
export const setMetricPairsSql = (alias: string): string =>
  SET_METRICS.map((m) => `'${m.field}', ${alias}.${m.field}`).join(', ');

/** A log's sets in order, as the `sets` JSON column every log route answers with. */
export const logSetsSql = (log: string): string => `(SELECT JSON_ARRAYAGG(item) FROM (
    SELECT JSON_OBJECT('id', s.id, 'set_number', s.set_number, 'set_count', s.set_count, ${setMetricPairsSql('s')}) AS item
    FROM exercise_log_sets s WHERE s.exercise_log_id = ${log}.id ORDER BY s.set_number
  ) t) AS sets`;

export async function insertLogSetsTx(tx: Tx, gymId: string, logId: number, sets: any[], priorSets = 0): Promise<void> {
  const numbered = numberSets(sets, priorSets);
  const columns = SET_METRICS.map((m) => m.field);
  for (let i = 0; i < sets.length; i++) {
    await tx.query(
      `INSERT INTO exercise_log_sets (gym_id, exercise_log_id, set_number, set_count, ${columns.join(', ')})
       VALUES (?, ?, ?, ?, ${columns.map(() => '?').join(', ')})`,
      [gymId, logId, numbered[i].set_number, numbered[i].set_count, ...columns.map((c) => sets[i][c] ?? null)],
    );
  }
}

/** The slugs an exercise (a gym's own or a System one) is configured to record. */
export async function configuredMetrics(exerciseId: number): Promise<string[]> {
  const { rows } = await db.query(
    `SELECT rt.slug FROM exercise_allowed_result_type_catalogue a JOIN result_types rt ON rt.id = a.result_type_id
      WHERE a.exercise_id = ? ORDER BY rt.id`,
    [exerciseId],
  );
  return rows.map((r: any) => r.slug as string);
}

/** The key a client sends once per entry; `undefined` when what it sent is not one. */
export function parseEntryKey(v: unknown): string | null | undefined {
  if (v === undefined || v === null) return null;
  return typeof v === 'string' && /^[\w-]{8,64}$/.test(v) ? v : undefined;
}

export function isDuplicateEntryKey(err: any): boolean {
  return err?.code === 'ER_DUP_ENTRY' && String(err.sqlMessage ?? err.message).includes('exercise_logs_member_entry_key');
}
