/**
 * #4853 — a Billing Event Line keeps the notes the Initial Payment Summary showed beneath its item.
 *
 * `billing_event_lines.notes` holds the facts those notes are worded from (`LineNotes`,
 * `domain/lineNotes.ts`): the prorated stretch and prepaid periods, a future start, the prepayment and
 * its breakdown, a Session Benefit's renewals, the proration. Facts and not text, so the Admin words
 * them in the viewer's language and a receipt or invoice in the member's. Written once with the line
 * by `writeEventLines()`; NULL where the Summary showed none.
 *
 * No backfill: they were never stored, and a line written before this cannot be explained afterwards.
 */
const TABLE = 'billing_event_lines';

exports.up = async (knex) => {
  if (await knex.schema.hasColumn(TABLE, 'notes')) return;
  await knex.raw(`ALTER TABLE ${TABLE} ADD COLUMN notes JSON NULL, ALGORITHM=INSTANT`);
};

exports.down = async (knex) => {
  if (!(await knex.schema.hasColumn(TABLE, 'notes'))) return;
  await knex.raw(`ALTER TABLE ${TABLE} DROP COLUMN notes`);
};
